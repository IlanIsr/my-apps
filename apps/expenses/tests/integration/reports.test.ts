/**
 * Phase 10 — reports, job queue and email delivery on real services
 * (PGlite): generation from the frozen snapshot only, immutability,
 * idempotent jobs, automatic / revised / retry / manual deliveries,
 * blocked attempts, a provider that accepted a send before the local update
 * failed (no second email thanks to the idempotency key), failures that
 * never undo a closing, owner isolation. Fake PDF renderer and mail
 * provider; synthetic data only.
 */
import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { emailDeliveries, jobs, monthClosings, reportVersions } from "@/db/fin";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { createAccount } from "@/server/accounts";
import { declareBalance } from "@/server/balances";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { beginRevalidation, closingView, confirmClosing, markReviewed, startClosing } from "@/server/closing";
import type { Ctx, FinDb } from "@/server/core";
import { MailError, type MailProvider, type OutgoingMail, PROVIDER_IDEMPOTENCY_MS, requestDelivery, requestDeliveryAction, resendProvider, setRecipient, verifyRecipient } from "@/server/email";
import { createEntry } from "@/server/entry";
import { confirmRequirementStart } from "@/server/imports";
import { runJobs } from "@/server/jobs";
import { PdfError, type PdfRenderer } from "@/server/pdf";
import { updatePreferences } from "@/server/preferences";
import { reportHtml, reportLinkTarget, reportPdf, requestReportLocale, retryReport } from "@/server/reports";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-11-18";
const draft = (over: Partial<EntryDraft>): EntryDraft => ({ ...emptyDraft("expense", today, "cash"), ...over });

const fakePdf: PdfRenderer & { calls: number } = {
  calls: 0,
  async render(html) {
    this.calls++;
    return { pdf: new TextEncoder().encode(`%PDF-1.7 fake ${html.length}`), pages: 6 };
  },
};

/** A provider that, like Resend, honours idempotency keys: the same key never sends twice. */
function fakeMailer(behaviour: (m: OutgoingMail, n: number) => "ok" | "crash-after-accept" | MailError = () => "ok") {
  const sent = new Map<string, OutgoingMail>();
  let n = 0;
  const provider: MailProvider & { sent: Map<string, OutgoingMail>; tokens: string[] } = {
    sent,
    tokens: [],
    async send(m) {
      const token = /token=([A-Za-z0-9_-]+)/.exec(m.text)?.[1];
      if (token) {
        provider.tokens.push(token);
        return { id: "verify" };
      }
      if (sent.has(m.idempotencyKey)) return { id: `id:${m.idempotencyKey}` };
      const b = behaviour(m, ++n);
      if (b instanceof MailError) throw b;
      sent.set(m.idempotencyKey, m);
      if (b === "crash-after-accept") throw new Error("process crashed after the provider accepted");
      return { id: `id:${m.idempotencyKey}` };
    },
  };
  return provider;
}

async function closedMonth() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const groceries = cats.find((c) => c.defaultKey === "groceries")!.id;
  const bank = await createAccount(db, ctx, { name: "Leumi", type: "bank" }, today);
  await confirmRequirementStart(db, ctx, `acc:${bank.id}`);
  for (const d of ["2026-10-01", "2026-10-12"]) await createEntry(db, ctx, { draft: draft({ amount: "120", date: d, categoryId: groceries }), merchantName: "Super" }, today);
  await declareBalance(db, ctx, { accountId: bank.id, date: "2026-10-31", amount: 480000 }, today);
  const close = async () => {
    await startClosing(db, ctx, "2026-10", today);
    for (const step of ["savings", "summary"] as const) await markReviewed(db, ctx, { month: "2026-10", step, reviewed: true }, today);
    const v = await closingView(db, ctx, "2026-10", today);
    return confirmClosing(db, ctx, { month: "2026-10", dataRev: v.row!.dataRev }, today);
  };
  const r = await close();
  return { ctx, groceries, close, reportId: r.reportIds[0]! };
}

async function verify(ctx: Ctx, mailer: ReturnType<typeof fakeMailer>) {
  await setRecipient(db, ctx, { address: "Owner@Example.test" }, { mailer, appUrl: "https://app.test", locale: "fr" });
  await verifyRecipient(db, ctx, mailer.tokens.at(-1)!);
}

const deliveries = (ctx: Ctx) => db.select().from(emailDeliveries).where(eq(emailDeliveries.ownerId, ctx.ownerId)).orderBy(emailDeliveries.createdAt);
const dueNow = () => db.execute(sql`UPDATE fin.jobs SET run_after = now() - interval '1 second', locked_until = NULL WHERE status IN ('failed','running')`);

describe("report generation", () => {
  it("prints once from the frozen snapshot; later data changes never alter it; the PDF is immutable", async () => {
    const s = await closedMonth();
    const deps = { renderer: fakePdf, mailer: fakeMailer(), appUrl: "https://app.test" };
    const before = fakePdf.calls;
    expect(await runJobs(db, deps, { ownerId: s.ctx.ownerId })).toMatchObject({ done: 1 });
    expect(await runJobs(db, deps, { ownerId: s.ctx.ownerId })).toMatchObject({ done: 0 });
    expect(fakePdf.calls).toBe(before + 1);
    const pdf = await reportPdf(db, s.ctx, s.reportId);
    expect(pdf!.fileName).toBe("expenses-2026-10-v1-fr.pdf");
    const [r] = await db.select().from(reportVersions).where(eq(reportVersions.id, s.reportId));
    expect(r).toMatchObject({ status: "ready", pages: 6, locale: "fr" });
    // the month changes afterwards: the archived report's document is the same
    const html1 = await reportHtml(db, s.ctx, s.reportId, { fonts: false });
    await createEntry(db, s.ctx, { draft: draft({ amount: "500", date: "2026-10-20", categoryId: s.groceries }), merchantName: null }, today);
    expect(await reportHtml(db, s.ctx, s.reportId, { fonts: false })).toBe(html1);
    expect((await db.select().from(monthClosings).where(eq(monthClosings.ownerId, s.ctx.ownerId)))[0]!.status).toBe("revalidate");
    const cause = (p: Promise<unknown>) => p.then(() => "", (e: { cause?: { message?: string } }) => String(e.cause?.message));
    expect(await cause(db.execute(sql`UPDATE fin.report_versions SET pdf = '\\x00' WHERE id = ${s.reportId}`))).toMatch(/report-immutable/);
    expect(await cause(db.execute(sql`DELETE FROM fin.report_versions WHERE id = ${s.reportId}`))).toMatch(/report-immutable/);
    // another owner cannot read it
    await expect(reportPdf(db, { ownerId: newOwner(), origin: "user" }, s.reportId)).rejects.toMatchObject({ code: "not-found" });
  });

  it("the same revision in another language, on request, once; a failing printer gives up without touching the closing", async () => {
    const s = await closedMonth();
    const failing: PdfRenderer = { render: async () => Promise.reject(new PdfError("render-failed")) };
    const deps = { renderer: failing, mailer: fakeMailer(), appUrl: "https://app.test" };
    for (let i = 0; i < 5; i++) {
      await runJobs(db, deps, { ownerId: s.ctx.ownerId });
      await dueNow();
    }
    const [r] = await db.select().from(reportVersions).where(eq(reportVersions.id, s.reportId));
    expect(r).toMatchObject({ status: "failed", errorCode: "pdf-render-failed" });
    expect((await db.select().from(jobs).where(eq(jobs.ownerId, s.ctx.ownerId)))[0]!.status).toBe("dead");
    expect((await db.select().from(monthClosings).where(eq(monthClosings.ownerId, s.ctx.ownerId)))[0]!.status).toBe("closed");
    // generated again later, then also in Hebrew
    await retryReport(db, s.ctx, s.reportId);
    await runJobs(db, { ...deps, renderer: fakePdf }, { ownerId: s.ctx.ownerId });
    expect((await db.select().from(reportVersions).where(eq(reportVersions.id, s.reportId)))[0]!.status).toBe("ready");
    const v = (await closingView(db, s.ctx, "2026-10", today)).current!;
    const he = await requestReportLocale(db, s.ctx, { closingVersionId: v.id, locale: "he" });
    expect((await requestReportLocale(db, s.ctx, { closingVersionId: v.id, locale: "he" })).created).toBe(false);
    await runJobs(db, { ...deps, renderer: fakePdf }, { ownerId: s.ctx.ownerId });
    const html = await reportHtml(db, s.ctx, he.id, { fonts: false });
    expect(html).toContain('dir="rtl"');
    expect(html).toContain("דוח כספי חודשי");
  });
});

describe("recovery after an interrupted worker (Phase 10 acceptance)", () => {
  it("a job claimed by a worker that died is taken again once its lease expires — never while it is held; the closing never moves", async () => {
    const s = await closedMonth();
    const deps = { renderer: fakePdf, mailer: fakeMailer(), appUrl: "https://app.test" };
    // a worker claimed the report job, then its function was killed (timeout, deploy): running, lease still valid
    await db.execute(sql`UPDATE fin.jobs SET status = 'running', attempts = 1, locked_until = now() + interval '5 minutes' WHERE owner_id = ${s.ctx.ownerId}`);
    expect(await runJobs(db, deps, { ownerId: s.ctx.ownerId })).toMatchObject({ done: 0 });
    expect((await db.select().from(reportVersions).where(eq(reportVersions.id, s.reportId)))[0]!.status).toBe("queued");
    // the lease expires: the next run (browser, cron or CLI) takes it again and finishes it, once
    await db.execute(sql`UPDATE fin.jobs SET locked_until = now() - interval '1 second' WHERE owner_id = ${s.ctx.ownerId}`);
    expect(await runJobs(db, deps, { ownerId: s.ctx.ownerId })).toMatchObject({ done: 1 });
    expect((await db.select().from(jobs).where(eq(jobs.ownerId, s.ctx.ownerId)))[0]).toMatchObject({ status: "done", attempts: 2 });
    expect((await db.select().from(reportVersions).where(eq(reportVersions.id, s.reportId)))[0]).toMatchObject({ status: "ready", pages: 6 });
    expect((await db.select().from(monthClosings).where(eq(monthClosings.ownerId, s.ctx.ownerId)))[0]!.status).toBe("closed");
  });
});

describe("email delivery", () => {
  it("automatic send: once per version, no amount in the subject, link mode by default; the revised version is sent once too", async () => {
    const mailer = fakeMailer();
    const s = await closedMonth();
    await updatePreferences(db, s.ctx, { reports: { autoSend: true } });
    await verify(s.ctx, mailer);
    const deps = { renderer: fakePdf, mailer, appUrl: "https://app.test" };
    await runJobs(db, deps, { ownerId: s.ctx.ownerId });
    await runJobs(db, deps, { ownerId: s.ctx.ownerId });
    const ds = await deliveries(s.ctx);
    expect(ds.map((d) => [d.kind, d.status, d.mode, d.idempotencyKey])).toEqual([["auto", "sent", "link", `auto:${s.reportId}`]]);
    expect(mailer.sent.size).toBe(1);
    const mail = [...mailer.sent.values()][0]!;
    expect(mail.to).toBe("owner@example.test");
    expect(mail.subject).toBe("Votre rapport mensuel Expenses — octobre 2026 est disponible");
    expect(mail.subject + mail.text).not.toMatch(/₪|240|120/);
    expect(mail.text).toContain(`https://app.test/r/${ds[0]!.id}`);
    expect(mail.attachments).toBeUndefined();
    // requesting the automatic send again (concurrent or repeated): the same row, no new email
    const again = await requestDelivery(db, s.ctx, s.reportId, "auto");
    expect(again.id).toBe(ds[0]!.id);
    // a revalidation with a real change: version 2, « revised » once
    await createEntry(db, s.ctx, { draft: draft({ amount: "30", date: "2026-10-15", categoryId: s.groceries }), merchantName: null }, today);
    await beginRevalidation(db, s.ctx, { month: "2026-10", reason: "achat oublié" }, today);
    await s.close();
    await runJobs(db, deps, { ownerId: s.ctx.ownerId });
    expect((await deliveries(s.ctx)).map((d) => [d.kind, d.status])).toEqual([
      ["auto", "sent"],
      ["revised", "sent"],
    ]);
    expect([...mailer.sent.values()][1]!.subject).toBe("Rapport révisé — octobre 2026 (version 2)");
  });

  it("Neon concurrency finding: asking again for the automatic send while it is still queued returns it — never a spurious blocked row", async () => {
    const mailer = fakeMailer();
    const s = await closedMonth();
    await updatePreferences(db, s.ctx, { reports: { autoSend: true } });
    await verify(s.ctx, mailer);
    const first = await requestDelivery(db, s.ctx, s.reportId, "auto");
    expect(first.status).toBe("queued");
    // the order the real-database test hit by chance: a second request reading after the first committed
    const second = await requestDelivery(db, s.ctx, s.reportId, "auto");
    const third = await requestDelivery(db, s.ctx, s.reportId, "auto");
    expect([second.id, third.id]).toEqual([first.id, first.id]);
    expect((await deliveries(s.ctx)).map((d) => [d.kind, d.status])).toEqual([["auto", "queued"]]);
    // a manual resend while one is pending is still recorded as blocked (that rule is unchanged)
    const manual = await requestDeliveryAction(db, s.ctx, { reportId: s.reportId, kind: "manual" });
    expect(manual).toMatchObject({ status: "blocked", errorCode: "pending" });
  });

  it("the provider accepted, then the process failed before recording it: run again with the same key, no second email", async () => {
    const mailer = fakeMailer((_, n) => (n === 1 ? "crash-after-accept" : "ok"));
    const s = await closedMonth();
    await updatePreferences(db, s.ctx, { reports: { autoSend: true, mode: "attachment", attachOptIn: true } });
    await verify(s.ctx, mailer);
    const deps = { renderer: fakePdf, mailer, appUrl: "https://app.test" };
    await runJobs(db, deps, { ownerId: s.ctx.ownerId });
    expect((await deliveries(s.ctx))[0]!.status).toBe("queued");
    await dueNow();
    await runJobs(db, deps, { ownerId: s.ctx.ownerId });
    const [d] = await deliveries(s.ctx);
    expect(d).toMatchObject({ status: "sent", mode: "attachment", attempt: 1 });
    expect(mailer.sent.size).toBe(1);
    expect([...mailer.sent.values()][0]!.attachments?.[0]?.filename).toBe("expenses-2026-10-v1.pdf");
  });

  it("a rejected send fails without undoing the closing; retry reuses the key with the next attempt; pending sends and unverified addresses are blocked", async () => {
    const mailer = fakeMailer((_, n) => (n === 1 ? new MailError("rejected", false) : "ok"));
    const s = await closedMonth();
    await updatePreferences(db, s.ctx, { reports: { autoSend: true } });
    // not verified yet: the automatic send is recorded as blocked
    const deps = { renderer: fakePdf, mailer, appUrl: "https://app.test" };
    await runJobs(db, deps, { ownerId: s.ctx.ownerId });
    expect((await deliveries(s.ctx)).map((d) => [d.kind, d.status, d.errorCode])).toEqual([["auto", "blocked", "unverified"]]);
    await verify(s.ctx, mailer);
    const manual = await requestDeliveryAction(db, s.ctx, { reportId: s.reportId, kind: "manual" });
    // a second explicit resend while the first is pending: blocked, kept in the history
    const dup = await requestDeliveryAction(db, s.ctx, { reportId: s.reportId, kind: "manual" });
    expect(dup).toMatchObject({ status: "blocked", errorCode: "pending" });
    await runJobs(db, deps, { ownerId: s.ctx.ownerId });
    const failed = (await deliveries(s.ctx)).find((d) => d.id === manual.id)!;
    expect(failed).toMatchObject({ status: "failed", errorCode: "rejected" });
    expect((await db.select().from(monthClosings).where(eq(monthClosings.ownerId, s.ctx.ownerId)))[0]!.status).toBe("closed");
    await expect(requestDeliveryAction(db, s.ctx, { reportId: s.reportId, kind: "retry", retryOf: dup.id })).rejects.toMatchObject({ detail: "retry-after-failure" });
    const retry = await requestDeliveryAction(db, s.ctx, { reportId: s.reportId, kind: "retry", retryOf: failed.id });
    expect(retry).toMatchObject({ kind: "retry", attempt: 2, idempotencyKey: `${failed.idempotencyKey}#2` });
    await runJobs(db, deps, { ownerId: s.ctx.ownerId });
    expect((await db.select().from(emailDeliveries).where(and(eq(emailDeliveries.ownerId, s.ctx.ownerId), eq(emailDeliveries.id, retry.id))))[0]!.status).toBe("sent");
    expect(mailer.sent.size).toBe(1);
  });

  it("the provider says the key was already used with another payload: unknown, never resent automatically; past the 23 h window an attempt is never resent", async () => {
    const mailer = fakeMailer(() => new MailError("conflict", false));
    const s = await closedMonth();
    await verify(s.ctx, mailer);
    const deps = { renderer: fakePdf, mailer, appUrl: "https://app.test" };
    const d1 = await requestDeliveryAction(db, s.ctx, { reportId: s.reportId, kind: "manual" });
    await runJobs(db, deps, { ownerId: s.ctx.ownerId });
    expect((await deliveries(s.ctx)).find((d) => d.id === d1.id)).toMatchObject({ status: "unknown", errorCode: "idempotency-conflict" });
    // a timeout left an attempt queued again; its first call was 23 h ago: it is not sent again
    const ok = fakeMailer();
    await verify(s.ctx, ok);
    const d2 = await requestDeliveryAction(db, s.ctx, { reportId: s.reportId, kind: "manual" });
    await db.update(emailDeliveries).set({ status: "queued", sendingAt: new Date(Date.now() - PROVIDER_IDEMPOTENCY_MS - 60_000), errorCode: "timeout" }).where(eq(emailDeliveries.id, d2.id));
    await runJobs(db, { ...deps, mailer: ok }, { ownerId: s.ctx.ownerId });
    expect((await deliveries(s.ctx)).find((d) => d.id === d2.id)).toMatchObject({ status: "unknown", errorCode: "unconfirmed" });
    expect(ok.sent.size).toBe(0);
    expect(PROVIDER_IDEMPOTENCY_MS).toBeLessThan(24 * 3600 * 1000);
  });

  it("Resend call: the idempotency key header and an identical body on every run of an attempt; 409 mapped by its error name; no key → not configured", async () => {
    const calls: { headers: Record<string, string>; body: string }[] = [];
    let reply: Response = new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
    const realFetch = globalThis.fetch;
    const realKey = process.env.RESEND_API_KEY;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      calls.push({ headers: init.headers as Record<string, string>, body: String(init.body) });
      return reply.clone();
    }) as typeof fetch;
    try {
      delete process.env.RESEND_API_KEY;
      const mail = { to: "o@example.test", subject: "Rapport", text: "t", html: "<p>t</p>", idempotencyKey: "report:x:manual:1" };
      await expect(resendProvider.send(mail)).rejects.toMatchObject({ code: "not-configured", retryable: false });
      process.env.RESEND_API_KEY = "re_test_fake";
      await resendProvider.send(mail);
      await resendProvider.send(mail);
      expect(calls[0]!.headers["Idempotency-Key"]).toBe("report:x:manual:1");
      expect(calls[0]!.body).toBe(calls[1]!.body);
      reply = new Response(JSON.stringify({ name: "concurrent_idempotent_requests" }), { status: 409 });
      await expect(resendProvider.send(mail)).rejects.toMatchObject({ code: "rate-limited", retryable: true });
      reply = new Response(JSON.stringify({ name: "invalid_idempotent_request" }), { status: 409 });
      await expect(resendProvider.send(mail)).rejects.toMatchObject({ code: "conflict", retryable: false });
      reply = new Response("{}", { status: 503 });
      await expect(resendProvider.send(mail)).rejects.toMatchObject({ code: "unavailable", retryable: true });
    } finally {
      globalThis.fetch = realFetch;
      if (realKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = realKey;
    }
  });

  it("the secure link of an email opens the report only for its owner; after 7 days it points to the archive", async () => {
    const mailer = fakeMailer();
    const s = await closedMonth();
    await verify(s.ctx, mailer);
    const d = await requestDeliveryAction(db, s.ctx, { reportId: s.reportId, kind: "manual" });
    await runJobs(db, { renderer: fakePdf, mailer, appUrl: "https://app.test" }, { ownerId: s.ctx.ownerId });
    expect(await reportLinkTarget(db, s.ctx, d.id)).toEqual({ reportId: s.reportId, expired: false });
    // possessing the link is not enough: another signed-in owner gets nothing (the page answers 404), a signed-out visitor is sent to sign in by the proxy
    await expect(reportLinkTarget(db, { ownerId: newOwner(), origin: "user" }, d.id)).rejects.toMatchObject({ code: "not-found" });
    expect(await reportLinkTarget(db, s.ctx, d.id, new Date(Date.now() + 8 * 86_400_000))).toEqual({ reportId: s.reportId, expired: true });
  });

  it("a verification link only works for its owner, once, before it expires; three emails an hour at most", async () => {
    const mailer = fakeMailer();
    const s = await closedMonth();
    await setRecipient(db, s.ctx, { address: "a@example.test" }, { mailer, appUrl: "https://app.test", locale: "en" });
    const token = mailer.tokens.at(-1)!;
    await expect(verifyRecipient(db, { ownerId: newOwner(), origin: "user" }, token)).rejects.toMatchObject({ code: "invalid" });
    await verifyRecipient(db, s.ctx, token);
    await expect(verifyRecipient(db, s.ctx, token)).rejects.toMatchObject({ code: "invalid" });
    await setRecipient(db, s.ctx, { address: "b@example.test" }, { mailer, appUrl: "https://app.test", locale: "en" });
    await setRecipient(db, s.ctx, { address: "b@example.test" }, { mailer, appUrl: "https://app.test", locale: "en" });
    await expect(setRecipient(db, s.ctx, { address: "b@example.test" }, { mailer, appUrl: "https://app.test", locale: "en" })).rejects.toMatchObject({ detail: "rate-limited" });
  });
});
