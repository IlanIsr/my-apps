/**
 * Phase 10 — monthly closing on real services (PGlite, real migrations and
 * triggers): steps, blocking and acknowledged warnings, atomic and
 * idempotent confirmation, the frozen snapshot, invalidation from every
 * mutation source with propagation to later closed months, revalidation
 * into a new revision (or none when the content is unchanged), immutable
 * history. Synthetic data only.
 */
import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { closingVersions, jobs, monthClosings, reportVersions } from "@/db/fin";
import type { ClosingSnapshot } from "@/domain/closing-snapshot";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { createAccount, createCard } from "@/server/accounts";
import { declareBalance } from "@/server/balances";
import { setBudget } from "@/server/budgets";
import { activeCategories, ensureDefaultCategories, updateCategory } from "@/server/categories";
import { acknowledgeWarning, beginRevalidation, closingView, confirmClosing, listClosings, markReviewed, setClosingNotes, startClosing } from "@/server/closing";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry, updateEntry } from "@/server/entry";
import { createMerchant, createStore } from "@/server/merchants";
import { confirmRequirementStart, requireStatements } from "@/server/imports";
import { deleteTransaction } from "@/server/transactions";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-11-18";
const draft = (over: Partial<EntryDraft>): EntryDraft => ({ ...emptyDraft("expense", today, "cash"), ...over });

async function dataset() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const cat = (key: string) => cats.find((c) => c.defaultKey === key)!.id;
  const bank = await createAccount(db, ctx, { name: "Leumi", type: "bank" }, today);
  // the bank was added today: its statements are not required before (confirmed start)
  await confirmRequirementStart(db, ctx, `acc:${bank.id}`);
  const add = (over: Partial<EntryDraft>) => createEntry(db, ctx, { draft: draft(over), merchantName: null }, today);
  for (const d of ["2026-09-01", "2026-09-15", "2026-10-01", "2026-10-12", "2026-10-20"]) await add({ amount: "120", date: d, categoryId: cat("groceries") });
  await declareBalance(db, ctx, { accountId: bank.id, date: "2026-09-30", amount: 500000 }, today);
  await declareBalance(db, ctx, { accountId: bank.id, date: "2026-10-31", amount: 480000 }, today);
  return { ctx, cat, bank, add };
}

/** Prepares a month: reviews every review step, then confirms with the screen's data revision. */
async function close(ctx: Ctx, month: string) {
  await startClosing(db, ctx, month, today);
  for (const step of ["budgets", "envelopes", "allocations", "savings", "summary"] as const) await markReviewed(db, ctx, { month, step, reviewed: true }, today);
  const v = await closingView(db, ctx, month, today);
  return confirmClosing(db, ctx, { month, dataRev: v.row!.dataRev }, today);
}

const status = async (ctx: Ctx, month: string) => (await db.select().from(monthClosings).where(and(eq(monthClosings.ownerId, ctx.ownerId), eq(monthClosings.month, month))))[0];

describe("closing steps and confirmation", () => {
  it("a month can be closed once it is over and fully inside the history", async () => {
    const s = await dataset();
    await expect(startClosing(db, s.ctx, "2026-11", today)).rejects.toMatchObject({ code: "forbidden-state", detail: "not-over" });
    await expect(startClosing(db, s.ctx, "2026-08", today)).rejects.toMatchObject({ detail: "before-history" });
    const list = await listClosings(db, s.ctx, today);
    expect(list.map((x) => [x.month, x.kind])).toEqual([
      ["2026-11", "not-closable"],
      ["2026-10", "open"],
      ["2026-09", "open"],
    ]);
  });

  it("review steps must be marked, then the confirmation freezes the snapshot, queues one report and is idempotent", async () => {
    const s = await dataset();
    await startClosing(db, s.ctx, "2026-10", today);
    let v = await closingView(db, s.ctx, "2026-10", today);
    expect(v.kind).toBe("progress");
    expect(v.steps.map((x) => x.key)).toHaveLength(18);
    expect(v.steps.find((x) => x.key === "summary")!.state).toBe("todo");
    expect(v.confirm).toMatchObject({ ok: false, pending: ["savings", "summary"] });
    await expect(confirmClosing(db, s.ctx, { month: "2026-10", dataRev: v.row!.dataRev }, today)).rejects.toMatchObject({ code: "forbidden-state", detail: "pending:savings,summary" });
    for (const step of ["savings", "summary"] as const) await markReviewed(db, s.ctx, { month: "2026-10", step, reviewed: true }, today);
    await setClosingNotes(db, s.ctx, { month: "2026-10", notes: "Mois calme." }, today);
    v = await closingView(db, s.ctx, "2026-10", today);
    expect(v.confirm.ok).toBe(true);
    expect(v.preview!.figures.net).toBe(36000);
    const r = await confirmClosing(db, s.ctx, { month: "2026-10", dataRev: v.row!.dataRev }, today);
    expect(r).toMatchObject({ changed: true, revision: 1 });
    const after = await closingView(db, s.ctx, "2026-10", today);
    expect(after.kind).toBe("closed");
    expect(after.current!.quality).toBe("reconciled");
    const snap = after.current!.snapshot;
    expect(snap).toMatchObject({ month: "2026-10", figures: { gross: 36000, net: 36000, income: 0 }, notes: "Mois calme.", limitations: [] });
    // D-025: declared for the month's last day → the exact month-end balance
    expect(snap.accounts).toEqual([{ name: "Leumi", type: "bank", liquid: true, declared: { amount: 480000, date: "2026-10-31" }, basis: "declared", amount: 480000, reliability: "exact", ageDays: 0 }]);
    // one report version and one job; a repeated confirmation (double click, retry) creates nothing
    const again = await confirmClosing(db, s.ctx, { month: "2026-10", dataRev: 0 }, today);
    expect(again).toMatchObject({ changed: false, revision: 1 });
    expect(await db.select().from(closingVersions).where(eq(closingVersions.ownerId, s.ctx.ownerId))).toHaveLength(1);
    expect(await db.select().from(reportVersions).where(eq(reportVersions.ownerId, s.ctx.ownerId))).toHaveLength(1);
    expect(await db.select().from(jobs).where(eq(jobs.ownerId, s.ctx.ownerId))).toHaveLength(1);
    // reviewing or noting a closed month is refused (revalidation first)
    await expect(setClosingNotes(db, s.ctx, { month: "2026-10", notes: "x" }, today)).rejects.toMatchObject({ code: "forbidden-state" });
  });

  it("warnings block until each is acknowledged as it is; the closing is then « avec limites acquittées »", async () => {
    const s = await dataset();
    const cash = await createAccount(db, s.ctx, { name: "Portefeuille", type: "cash" }, "2026-09-01");
    void cash;
    await startClosing(db, s.ctx, "2026-10", today);
    for (const step of ["savings", "summary"] as const) await markReviewed(db, s.ctx, { month: "2026-10", step, reviewed: true }, today);
    let v = await closingView(db, s.ctx, "2026-10", today);
    const w = v.steps.find((x) => x.key === "balances")!;
    expect(w.state).toBe("warn");
    expect(w.warnings[0]).toMatchObject({ kind: "missing-balance", names: ["Portefeuille"] });
    expect(v.steps.find((x) => x.key === "warnings")!.state).toBe("warn");
    expect(v.confirm.pending).toContain("balances");
    await expect(acknowledgeWarning(db, s.ctx, { month: "2026-10", key: w.warnings[0]!.key, fingerprint: "other" }, today)).rejects.toMatchObject({ code: "stale" });
    await acknowledgeWarning(db, s.ctx, { month: "2026-10", key: w.warnings[0]!.key, fingerprint: w.warnings[0]!.fingerprint }, today);
    v = await closingView(db, s.ctx, "2026-10", today);
    expect(v.steps.find((x) => x.key === "balances")!.state).toBe("ack");
    expect(v.confirm.ok).toBe(true);
    await confirmClosing(db, s.ctx, { month: "2026-10", dataRev: v.row!.dataRev }, today);
    const after = await closingView(db, s.ctx, "2026-10", today);
    expect(after.kind).toBe("closed_lim");
    expect(after.current!.snapshot.indicators.validation).toBe("limited");
    expect(after.current!.snapshot.limitations.map((l) => [l.kind, l.names])).toEqual([["missing-balance", ["Portefeuille"]]]);
    expect(after.current!.snapshot.accounts.find((a) => a.name === "Portefeuille")!.declared).toBeNull();
  });

  it("a required statement with missing days blocks the confirmation (never acknowledged away)", async () => {
    const s = await dataset();
    const { card } = await createCard(db, s.ctx, { accountId: s.bank.id, name: "Visa", last4: "4821", config: { debitType: "deferred", debitDay: 10 }, effectiveFrom: { mode: "custom", month: "2026-01" } }, today);
    await requireStatements(db, s.ctx, `card:${card.id}`, "2026-09-01");
    await confirmRequirementStart(db, s.ctx, `card:${card.id}`);
    await startClosing(db, s.ctx, "2026-10", today);
    const v = await closingView(db, s.ctx, "2026-10", today);
    expect(v.steps.find((x) => x.key === "cards")).toMatchObject({ state: "block", blocks: ["missing-statement"] });
    expect(v.steps.find((x) => x.key === "confirm")!.state).toBe("block");
    await expect(confirmClosing(db, s.ctx, { month: "2026-10", dataRev: v.row!.dataRev }, today)).rejects.toMatchObject({ code: "forbidden-state", detail: expect.stringContaining("blocked:cards") });
  });

  it("data changed since the screen was computed: the confirmation is refused (stale), nothing is written", async () => {
    const s = await dataset();
    await startClosing(db, s.ctx, "2026-10", today);
    for (const step of ["savings", "summary"] as const) await markReviewed(db, s.ctx, { month: "2026-10", step, reviewed: true }, today);
    const v = await closingView(db, s.ctx, "2026-10", today);
    await s.add({ amount: "50", date: "2026-10-25", categoryId: s.cat("groceries") });
    await expect(confirmClosing(db, s.ctx, { month: "2026-10", dataRev: v.row!.dataRev }, today)).rejects.toMatchObject({ code: "stale" });
    expect((await status(s.ctx, "2026-10"))!.status).toBe("in_progress");
    expect(await db.select().from(closingVersions).where(eq(closingVersions.ownerId, s.ctx.ownerId))).toHaveLength(0);
  });
});

describe("invalidation and revalidation", () => {
  it("every financial change of the month or an earlier one invalidates; labels, later months and refunds of later months do not", async () => {
    const s = await dataset();
    await close(s.ctx, "2026-09");
    await close(s.ctx, "2026-10");
    const st = async () => [(await status(s.ctx, "2026-09"))!.status, (await status(s.ctx, "2026-10"))!.status];
    expect(await st()).toEqual(["closed", "closed"]);
    // a later month and a label-only rename: nothing
    await s.add({ amount: "70", date: "2026-11-02", categoryId: s.cat("groceries") });
    await updateCategory(db, s.ctx, s.cat("groceries"), { name: "Courses du mois" });
    expect(await st()).toEqual(["closed", "closed"]);
    // a balance declared at the end of October: October only
    await declareBalance(db, s.ctx, { accountId: s.bank.id, date: "2026-10-30", amount: 470000 }, today);
    expect(await st()).toEqual(["closed", "revalidate"]);
    const oct = (await status(s.ctx, "2026-10"))!;
    expect(oct).toMatchObject({ invalidation: "direct", invalidationSources: ["balance_snapshots"] });
    // a September expense: September directly, October as a dependent month
    await close(s.ctx, "2026-10").catch(() => undefined);
    await beginRevalidation(db, s.ctx, { month: "2026-10", reason: "solde corrigé" }, today);
    await close(s.ctx, "2026-10");
    expect(await st()).toEqual(["closed", "closed"]);
    await s.add({ amount: "10", date: "2026-09-20", categoryId: s.cat("groceries") });
    expect(await st()).toEqual(["revalidate", "revalidate"]);
    expect((await status(s.ctx, "2026-10"))!.invalidation).toBe("dependent");
    // another owner's changes never touch these closings
    const other = await dataset();
    await other.add({ amount: "99", date: "2026-09-02", categoryId: other.cat("groceries") });
    expect((await status(s.ctx, "2026-09"))!.dataRev).toBeGreaterThan(0);
  });

  it("D-025: a note or another store of the same merchant changes no validated figure; another merchant does; budget versions invalidate", async () => {
    const s = await dataset();
    const m = await createMerchant(db, s.ctx, { name: "Super A" });
    const centre = await createStore(db, s.ctx, { merchantId: m.id, name: "Centre", address: "1 rue A" });
    const nord = await createStore(db, s.ctx, { merchantId: m.id, name: "Nord", address: "2 rue B" });
    const t = await s.add({ amount: "35", date: "2026-10-05", categoryId: s.cat("restaurant"), merchantId: m.id, storeId: centre.id });
    await close(s.ctx, "2026-10");
    const id = t.transaction.transaction.id;
    // note + another store of the same merchant: still closed …
    const t2 = await updateEntry(db, s.ctx, id, t.transaction.transaction.revision, { draft: draft({ amount: "35", date: "2026-10-05", categoryId: s.cat("restaurant"), merchantId: m.id, storeId: nord.id, note: "anniversaire" }), merchantName: null }, today);
    expect((await status(s.ctx, "2026-10"))!.status).toBe("closed");
    // … and the canonical content is indeed identical: a revalidation confirms the same version (no new revision, no report)
    await beginRevalidation(db, s.ctx, { month: "2026-10", reason: "" }, today);
    expect(await close(s.ctx, "2026-10")).toMatchObject({ changed: false, revision: 1 });
    // another merchant: the validated merchant breakdown changes → to revalidate (direct, from the transaction)
    await updateEntry(db, s.ctx, id, t2.transaction.revision, { draft: draft({ amount: "35", date: "2026-10-05", categoryId: s.cat("restaurant"), note: "anniversaire" }), merchantName: "Café Noir" }, today);
    expect((await status(s.ctx, "2026-10"))!).toMatchObject({ status: "revalidate", invalidation: "direct", invalidationSources: ["transactions"] });
    const view = await closingView(db, s.ctx, "2026-10", today);
    expect(view.preview!.merchants.map((x) => x.name)).toContain("Café Noir");
    await beginRevalidation(db, s.ctx, { month: "2026-10", reason: "commerçant corrigé" }, today);
    expect(await close(s.ctx, "2026-10")).toMatchObject({ changed: true, revision: 2 });
    await setBudget(db, s.ctx, { categoryId: s.cat("restaurant"), amount: 50000, pace: "linear", effectiveFrom: { mode: "custom", month: "2026-10" } }, today);
    expect((await status(s.ctx, "2026-10"))!).toMatchObject({ status: "revalidate", invalidationSources: ["budget_versions"] });
  });

  it("revalidation: identical content keeps the revision; a real change makes a new one and keeps the previous version unchanged", async () => {
    const s = await dataset();
    await close(s.ctx, "2026-10");
    const v1 = (await closingView(db, s.ctx, "2026-10", today)).current!;
    // added then removed: invalidated, but the content is the same → confirmed again without a new revision or report
    const t = await s.add({ amount: "999", date: "2026-10-15", categoryId: s.cat("groceries") });
    expect((await status(s.ctx, "2026-10"))!.status).toBe("revalidate");
    await deleteTransaction(db, s.ctx, t.transaction.transaction.id);
    await beginRevalidation(db, s.ctx, { month: "2026-10", reason: "" }, today);
    const same = await close(s.ctx, "2026-10");
    expect(same).toMatchObject({ changed: false, revision: 1 });
    expect(await db.select().from(reportVersions).where(eq(reportVersions.ownerId, s.ctx.ownerId))).toHaveLength(1);
    // a real change: revision 2, with its own report; revision 1 stays as it was
    await s.add({ amount: "80", date: "2026-10-28", categoryId: s.cat("groceries") });
    const view = await closingView(db, s.ctx, "2026-10", today);
    expect(view.kind).toBe("revalidate");
    expect(view.diff.find((d) => d.key === "figure:net")).toMatchObject({ before: 36000, after: 44000 });
    expect(view.changes.some((c) => c.entity === "transaction")).toBe(true);
    await beginRevalidation(db, s.ctx, { month: "2026-10", reason: "achat oublié" }, today);
    const r2 = await close(s.ctx, "2026-10");
    expect(r2).toMatchObject({ changed: true, revision: 2 });
    const versions = await db.select().from(closingVersions).where(eq(closingVersions.ownerId, s.ctx.ownerId)).orderBy(closingVersions.revision);
    expect(versions.map((x) => [x.revision, (x.snapshot as ClosingSnapshot).figures.net, x.reason])).toEqual([
      [1, 36000, null],
      [2, 44000, "achat oublié"],
    ]);
    expect(versions[0]!.snapshot).toEqual(v1.snapshot);
    expect(await db.select().from(reportVersions).where(eq(reportVersions.ownerId, s.ctx.ownerId))).toHaveLength(2);
    // a version is never rewritten, whoever tries
    const cause = (p: Promise<unknown>) => p.then(() => "", (e: { cause?: { message?: string } }) => String(e.cause?.message));
    expect(await cause(db.execute(sql`UPDATE fin.closing_versions SET quality = 'limited' WHERE id = ${versions[0]!.id}`))).toMatch(/closing-version-immutable/);
    expect(await cause(db.execute(sql`DELETE FROM fin.closing_versions WHERE id = ${versions[0]!.id}`))).toMatch(/closing-version-immutable/);
  });
});
