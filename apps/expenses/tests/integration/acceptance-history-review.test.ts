/**
 * Phase 12.7 — D-048: active tracking begins with a chosen month. Earlier months are history: never closable, reviewable
 * explicitly as « Reviewed — incomplete history » — an immutable record of what was acknowledged as missing, outdated
 * when the month's situation changes. The first active month closes like any other, with nothing carried in. Invented data.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { closingVersions, emailDeliveries, envelopeClosings, jobs, monthClosings, monthReviews, reportVersions, statementLines } from "@/db/fin";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import type { Decision } from "@/domain/imports/impact";
import { createAccount } from "@/server/accounts";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { closingView, startClosing } from "@/server/closing";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { createEnvelope, envelopeMonthView } from "@/server/envelopes";
import { applyImport, createDraft, declarePastRequirement, draftView, previewImport, updateDraft } from "@/server/imports";
import { monthReviewView, reviewMonth } from "@/server/month-review";
import { updatePreferences } from "@/server/preferences";
import { statsFrame } from "@/server/stats";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
let pg: { query: (q: string, p?: unknown[]) => Promise<unknown> };
beforeAll(async () => {
  const t = await createTestDb();
  db = t.db as unknown as FinDb;
  pg = t.client;
});

const today = "2031-07-15";
const BANK_HEAD = "תאריך,תאריך ערך,תיאור,אסמכתא,חובה,זכות";

/** A bank account whose statements are required, April's statement with one line left waiting, an envelope since March. */
async function world(activeFrom: string | null) {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const groceries = (await activeCategories(db, ctx)).find((c) => c.defaultKey === "groceries")!.id;
  const bank = await createAccount(db, ctx, { name: "Compte", type: "bank" }, today);
  await declarePastRequirement(db, ctx, `acc:${bank.id}`, "2031-03-01", "2031-07-14");
  await createEnvelope(db, ctx, { name: "Marché", allocation: 50_000, surplus: "carry_over", deficit: "carry_deficit", categoryIds: [groceries], effectiveFrom: { mode: "custom", month: "2031-03" } }, today);
  const spend = (date: string, amount: string) =>
    createEntry(db, ctx, { draft: { ...emptyDraft("expense", date, `bank:${bank.id}`), categoryId: groceries, amount } as EntryDraft, merchantName: "Halle aux Grains" }, today);
  await spend("2031-03-05", "120");
  const id = await createDraft(db, ctx, { source: { kind: "bank", accountId: bank.id }, fileName: "avril.csv", bytes: new TextEncoder().encode(`${BANK_HEAD}\n12/04/2031,12/04/2031,VIREMENT INCONNU,7700,90.00,\n`) }, today);
  const v = await draftView(db, ctx, id);
  const b = await updateDraft(db, ctx, id, v.batch.revision, { period: { from: "2031-04-01", to: "2031-04-30" } });
  const p = await previewImport(db, ctx, id, today);
  await applyImport(db, ctx, id, { token: p.token, expectedRevision: b.revision, decisions: [{ row: p.lines[0]!.line.row, decision: { action: "later" } as Decision }] }, today);
  if (activeFrom) await updatePreferences(db, ctx, { tracking: { activeFrom } });
  return { ctx, bank, groceries, spend };
}

const count = async (table: typeof monthClosings | typeof closingVersions | typeof reportVersions | typeof emailDeliveries | typeof envelopeClosings | typeof jobs, ownerId: string) =>
  (await db.select().from(table).where(eq(table.ownerId, ownerId))).length;

describe("D-048 — the start of active tracking", () => {
  it("months before it are history: not closable, whatever their data; without a start every month stays closable as before", async () => {
    const s = await world("2031-05");
    const april = await closingView(db, s.ctx, "2031-04", today);
    expect(april.facts.closable).toEqual({ ok: false, reason: "historical" });
    await expect(startClosing(db, s.ctx, "2031-04", today)).rejects.toMatchObject({ code: "forbidden-state", detail: "historical" });
    expect((await closingView(db, s.ctx, "2031-05", today)).facts.closable).toEqual({ ok: true });
    const none = await world(null);
    expect((await closingView(db, none.ctx, "2031-04", today)).facts.closable).toEqual({ ok: true });
  });

  it("the first active month carries nothing in and waits for no earlier closing; no opening balance is invented", async () => {
    const s = await world("2031-05");
    const may = await envelopeMonthView(db, s.ctx, "2031-05", today);
    expect(may.trackingStart).toBe(true);
    expect(may.previousClosed).toBe(true);
    expect(may.envelopes.map((e) => [e.carriedIn, e.carryPending])).toEqual([[0, false]]);
    expect(may.unclosedBefore).toEqual([]);
    // the month after still depends on May's closing, as any month does
    const june = await envelopeMonthView(db, s.ctx, "2031-06", today);
    expect(june.envelopes[0]!.carryPending).toBe(true);
    // without a start, May waits for April as before
    const none = await world(null);
    expect((await envelopeMonthView(db, none.ctx, "2031-05", today)).envelopes[0]!.carryPending).toBe(true);
  });

  it("the active months keep every closing requirement: a statement line still waiting in the first active month blocks it", async () => {
    const s = await world("2031-04");
    const april = await closingView(db, s.ctx, "2031-04", today);
    expect(april.facts.closable).toEqual({ ok: true });
    expect(april.confirm.ok).toBe(false);
    expect(april.steps.flatMap((x) => x.blocks)).toContain("unresolved-lines");
  });
});

describe("D-048 — « Reviewed — incomplete history »", () => {
  it("an explicit review records what was missing, as it stood — and changes nothing else", async () => {
    const s = await world("2031-05");
    const before = await monthReviewView(db, s.ctx, "2031-04", today);
    expect(before).toMatchObject({ reviewable: true, state: "not-reviewed", history: [] });
    expect(before.facts.pendingLines).toEqual({ count: 1, amount: -9_000, groups: [{ source: "bank", kind: expect.any(String), count: 1, amount: -9_000 }] });
    const r = await reviewMonth(db, s.ctx, "2031-04", { fingerprint: before.fingerprint, note: "Relevés de la carte repas introuvables" }, today);
    expect(r).toEqual({ revision: 1 });
    const after = await monthReviewView(db, s.ctx, "2031-04", today);
    expect(after.state).toBe("reviewed");
    expect(after.history).toEqual([{ revision: 1, reviewedAt: expect.any(String), note: "Relevés de la carte repas introuvables", facts: before.facts }]);
    // the line is still waiting; no closing, snapshot, report, email, job or envelope movement came from it
    const [line] = await db.select().from(statementLines).where(and(eq(statementLines.ownerId, s.ctx.ownerId), eq(statementLines.outcome, "later")));
    expect(line).toMatchObject({ state: "applied", transactionId: null });
    for (const t of [monthClosings, closingVersions, reportVersions, emailDeliveries, envelopeClosings, jobs] as const) expect(await count(t, s.ctx.ownerId)).toBe(0);
  });

  it("a later change makes the review outdated; the old record stays as it was; reviewing again adds a revision", async () => {
    const s = await world("2031-05");
    const first = await monthReviewView(db, s.ctx, "2031-04", today);
    await reviewMonth(db, s.ctx, "2031-04", { fingerprint: first.fingerprint, note: null }, today);
    // an operation paid from the account, with no statement line, added to April afterwards
    await s.spend("2031-04-20", "35");
    const changed = await monthReviewView(db, s.ctx, "2031-04", today);
    expect(changed.state).toBe("outdated");
    expect(changed.facts.unreconciled.count).toBe(first.facts.unreconciled.count + 1);
    // a review of what the user no longer sees is refused
    await expect(reviewMonth(db, s.ctx, "2031-04", { fingerprint: first.fingerprint, note: null }, today)).rejects.toMatchObject({ code: "conflict", detail: "stale-review" });
    await reviewMonth(db, s.ctx, "2031-04", { fingerprint: changed.fingerprint, note: null }, today);
    const again = await monthReviewView(db, s.ctx, "2031-04", today);
    expect(again.state).toBe("reviewed");
    expect(again.history.map((h) => h.revision)).toEqual([2, 1]);
    expect(again.history[1]!.facts).toEqual(first.facts);
  });

  it("a review is never edited nor deleted", async () => {
    const s = await world("2031-05");
    const v = await monthReviewView(db, s.ctx, "2031-04", today);
    await reviewMonth(db, s.ctx, "2031-04", { fingerprint: v.fingerprint, note: null }, today);
    await expect(pg.query("update fin.month_reviews set note = 'x' where owner_id = $1", [s.ctx.ownerId])).rejects.toThrow(/month-review-immutable/);
    await expect(pg.query("delete from fin.month_reviews where owner_id = $1", [s.ctx.ownerId])).rejects.toThrow(/month-review-immutable/);
    expect(await db.select().from(monthReviews).where(eq(monthReviews.ownerId, s.ctx.ownerId))).toHaveLength(1);
  });

  it("only a month of history that is over can be reviewed — never an actively tracked one", async () => {
    const s = await world("2031-05");
    const may = await monthReviewView(db, s.ctx, "2031-05", today);
    expect(may.reviewable).toBe(false);
    await expect(reviewMonth(db, s.ctx, "2031-05", { fingerprint: may.fingerprint, note: null }, today)).rejects.toMatchObject({ code: "forbidden-state", detail: "actively-tracked" });
    const late = await world("2031-09");
    const july = await monthReviewView(db, late.ctx, "2031-07", today);
    expect(july.reviewable).toBe(false);
    await expect(reviewMonth(db, late.ctx, "2031-07", { fingerprint: july.fingerprint, note: null }, today)).rejects.toMatchObject({ code: "forbidden-state", detail: "not-over" });
  });
});

describe("P-4 — covered statements are not « final »", () => {
  const month = (m: string) => ({ period: { key: "pick" as const, month: m, from: null, to: null }, compare: "none" as const, perspective: "purchase" as const });
  it("a month states its own status and the lines still waiting beside its coverage; only a closing settles it", async () => {
    const s = await world("2031-05");
    const april = await statsFrame(db, s.ctx, month("2031-04"), today);
    expect(april.month).toEqual({ status: "historical", reviewedAt: null });
    expect(april.pendingLines).toBe(1);
    const v = await monthReviewView(db, s.ctx, "2031-04", today);
    await reviewMonth(db, s.ctx, "2031-04", { fingerprint: v.fingerprint, note: null }, today);
    expect((await statsFrame(db, s.ctx, month("2031-04"), today)).month).toEqual({ status: "historical", reviewedAt: expect.any(String) });
    const june = await statsFrame(db, s.ctx, month("2031-06"), today);
    expect(june.month).toEqual({ status: "not-closed", reviewedAt: null });
    expect(june.pendingLines).toBe(0);
    // a period that is not one calendar month has no month status
    expect((await statsFrame(db, s.ctx, { ...month("2031-06"), period: { key: "last3", month: null, from: null, to: null } }, today)).month).toBeNull();
  });
});
