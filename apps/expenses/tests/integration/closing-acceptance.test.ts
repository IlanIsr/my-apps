/**
 * Phase 10 acceptance (DECISIONS D-025) on real services (PGlite, real
 * migrations and triggers), synthetic data only:
 *
 * - archiving a budget, an envelope, a goal, an account, a card or a loan
 *   never alters a past month's financial results (nor invalidates its
 *   closing);
 * - month-end balances: the effective date decides, not the day it was typed
 *   in; an earlier declaration gives an estimate (never « declared ») with
 *   its reliability; an exact one can be declared afterwards;
 * - closing a month while the previous one is open: allowed without a
 *   dependency, blocked by a carry or a deduction from savings;
 * - the closing check: a later closed month marked « dependent » goes back
 *   to « closed » only when its validated content is unchanged;
 * - a closed month's canonical content does not drift with time.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { auditLog, budgets, closingVersions, jobs, monthClosings } from "@/db/fin";
import { snapshotContent } from "@/domain/closing-snapshot";
import { addDays, financialToday, monthOf } from "@/domain/dates";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { createAccount, createCard, setAccountArchived, setCardArchived } from "@/server/accounts";
import { declareBalance } from "@/server/balances";
import { budgetMonth, setBudget } from "@/server/budgets";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { beginRevalidation, checkDependentClosings, closingView, confirmClosing, markReviewed, startClosing } from "@/server/closing";
import { createLoan, setCommitmentArchived } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { closeEnvelopeMonth, createEnvelope, envelopeMonthView, setEnvelopeArchived } from "@/server/envelopes";
import { confirmRequirementStart } from "@/server/imports";
import { runJobs } from "@/server/jobs";
import { createGoal, goalsView, setGoalArchived } from "@/server/savings";
import { financesView } from "@/server/stats";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-11-18";
const draft = (over: Partial<EntryDraft>): EntryDraft => ({ ...emptyDraft("expense", today, "cash"), ...over });
const pastMonth = { period: { key: "pick" as const, month: "2026-10" }, compare: "none" as const, perspective: "purchase" as const };

async function owner() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const cat = (key: string) => cats.find((c) => c.defaultKey === key)!.id;
  const add = (over: Partial<EntryDraft>) => createEntry(db, ctx, { draft: draft(over), merchantName: null }, today);
  // the history starts on 1 September (months from then on can be closed)
  await add({ amount: "1", date: "2026-09-01", categoryId: cat("groceries") });
  return { ctx, cat, add };
}

async function close(ctx: Ctx, month: string) {
  await startClosing(db, ctx, month, today);
  for (const step of ["budgets", "envelopes", "allocations", "savings", "summary"] as const) await markReviewed(db, ctx, { month, step, reviewed: true }, today);
  const v = await closingView(db, ctx, month, today);
  for (const w of v.steps.flatMap((s) => s.warnings)) {
    const { acknowledgeWarning } = await import("@/server/closing");
    await acknowledgeWarning(db, ctx, { month, key: w.key, fingerprint: w.fingerprint }, today);
  }
  const again = await closingView(db, ctx, month, today);
  return confirmClosing(db, ctx, { month, dataRev: again.row!.dataRev }, today);
}

const statusOf = async (ctx: Ctx, month: string) => (await db.select().from(monthClosings).where(and(eq(monthClosings.ownerId, ctx.ownerId), eq(monthClosings.month, month))))[0];

describe("archiving never alters history (D-025)", () => {
  it("budget, envelope, goal, account, card and loan archived after a closed month: its figures, its closing and its content stay as validated", async () => {
    const s = await owner();
    const bank = await createAccount(db, s.ctx, { name: "Courant", type: "bank" }, today);
    await confirmRequirementStart(db, s.ctx, `acc:${bank.id}`);
    const old = await createAccount(db, s.ctx, { name: "Ancien", type: "bank" }, today);
    await confirmRequirementStart(db, s.ctx, `acc:${old.id}`);
    const { card } = await createCard(db, s.ctx, { accountId: bank.id, name: "Visa", last4: "4242", config: { debitType: "immediate", debitDay: null }, effectiveFrom: { mode: "custom", month: "2026-09" } }, today);
    await setBudget(db, s.ctx, { categoryId: s.cat("restaurant"), amount: 40000, pace: "linear", effectiveFrom: { mode: "custom", month: "2026-09" } }, today);
    const env = await createEnvelope(db, s.ctx, { name: "Courses", allocation: 30000, surplus: "savings", deficit: "record_only", categoryIds: [s.cat("groceries")], effectiveFrom: { mode: "custom", month: "2026-09" } }, today);
    const goal = await createGoal(db, s.ctx, { name: "Espèces", kind: "spending", scope: "method", method: "cash", amount: 50000, effectiveFrom: { mode: "custom", month: "2026-09" } }, today);
    const loan = await createLoan(
      db,
      s.ctx,
      { name: "Prêt", lender: "Banque", initialPrincipal: 1000000, monthlyPayment: 50000, paymentDay: 10, startDate: "2026-01-10", expectedEndDate: "2028-01-10", accountId: bank.id, rate: { kind: "fixed", fixedRate: 40000 }, outstanding: { date: "2026-10-31", amount: 800000, source: null } },
      today,
    );
    for (const d of ["2026-09-03", "2026-10-03"]) await s.add({ amount: "100", date: d, categoryId: s.cat("groceries"), envelopeId: env.id });
    await s.add({ amount: "250", date: "2026-10-08", categoryId: s.cat("restaurant") });
    await s.add({ amount: "60", date: "2026-10-09", categoryId: s.cat("restaurant"), payment: `card:${card.id}` });
    for (const a of [bank, old]) await declareBalance(db, s.ctx, { accountId: a.id, date: "2026-10-31", amount: a.id === bank.id ? 500000 : 20000 }, today);
    await closeEnvelopeMonth(db, s.ctx, { month: "2026-09" }, today);

    const before = {
      budget: (await budgetMonth(db, s.ctx, "2026-10", today)).lines.map((l) => [l.categoryId, l.amount, l.spent]),
      envelope: (await envelopeMonthView(db, s.ctx, "2026-10", today)).preview.rows,
      goal: (await goalsView(db, s.ctx, "2026-10", today)).cashSavingsGoal,
      goals: (await goalsView(db, s.ctx, "2026-10", today)).goals.filter((g) => !g.archived).map((g) => g.id),
      finances: await financesView(db, s.ctx, pastMonth, today).then((f) => ({ liquidity: f.liquidity.declared, debt: f.debt.outstanding, accounts: f.accounts.length })),
    };
    expect(before.budget).toHaveLength(1);
    expect(before.envelope).toHaveLength(1);
    expect(before.goals).toEqual([goal.id]);
    expect(before.finances).toMatchObject({ liquidity: 520000, debt: 800000, accounts: 2 });
    const r = await close(s.ctx, "2026-10");
    expect(r.changed).toBe(true);

    // archive everything (the budget the way the legacy restore and a future « archive » action mark it)
    await db.update(budgets).set({ archivedAt: new Date() }).where(eq(budgets.ownerId, s.ctx.ownerId));
    await setEnvelopeArchived(db, s.ctx, env.id, true);
    await setGoalArchived(db, s.ctx, goal.id, true);
    await setCardArchived(db, s.ctx, card.id, true);
    await setAccountArchived(db, s.ctx, old.id, true);
    await setCommitmentArchived(db, s.ctx, loan.id, true);
    // ending the budget from the current month (the existing way) keeps the past too
    await setBudget(db, s.ctx, { categoryId: s.cat("restaurant"), amount: null, pace: "linear", effectiveFrom: { mode: "current" } }, today);

    // the closed month is not invalidated …
    expect((await statusOf(s.ctx, "2026-10"))!.status).toBe("closed");
    // … and every calculation of the month is unchanged
    expect((await budgetMonth(db, s.ctx, "2026-10", today)).lines.map((l) => [l.categoryId, l.amount, l.spent])).toEqual(before.budget);
    expect((await envelopeMonthView(db, s.ctx, "2026-10", today)).preview.rows).toEqual(before.envelope);
    expect((await goalsView(db, s.ctx, "2026-10", today)).cashSavingsGoal).toEqual(before.goal);
    expect((await goalsView(db, s.ctx, "2026-10", today)).goals.filter((g) => !g.archived).map((g) => g.id)).toEqual(before.goals);
    expect(await financesView(db, s.ctx, pastMonth, today).then((f) => ({ liquidity: f.liquidity.declared, debt: f.debt.outstanding, accounts: f.accounts.length }))).toEqual(before.finances);
    // from the month they were archived in, they are gone
    const archived = monthOf(financialToday());
    expect((await budgetMonth(db, s.ctx, archived, today)).lines).toHaveLength(0);
    expect((await goalsView(db, s.ctx, archived, today)).goals.filter((g) => !g.archived)).toHaveLength(0);
    // the validated content itself: a revalidation confirms the same version — nothing new
    await beginRevalidation(db, s.ctx, { month: "2026-10", reason: "" }, today);
    expect(await close(s.ctx, "2026-10")).toMatchObject({ changed: false, revision: 1 });
  });
});

describe("month-end balances (D-025)", () => {
  it("effective date, not entry date: an earlier declaration is an estimate to acknowledge, an exact one can be declared afterwards", async () => {
    const s = await owner();
    const cash = await createAccount(db, s.ctx, { name: "Portefeuille", type: "cash" }, today);
    await s.add({ amount: "40", date: "2026-10-05", categoryId: s.cat("groceries") });
    await declareBalance(db, s.ctx, { accountId: cash.id, date: "2026-10-27", amount: 30000 }, today);
    await s.add({ amount: "20", date: "2026-10-29", categoryId: s.cat("groceries"), payment: "cash", accountId: cash.id });
    // a declaration after the month end never counts for it
    await declareBalance(db, s.ctx, { accountId: cash.id, date: "2026-11-02", amount: 99900 }, today);
    let v = await closingView(db, s.ctx, "2026-10", today);
    const row = v.detail.balances.find((b) => b.accountId === cash.id)!;
    expect(row).toMatchObject({ basis: "estimated", base: { date: "2026-10-27", amount: 30000 }, ageDays: 4, recent: true, reliability: "partial" });
    expect(row.amount).toBe(28000);
    expect(row.gaps).toContain("no-statement");
    expect(v.steps.find((x) => x.key === "balances")!.warnings.map((w) => w.kind)).toEqual(["balance-estimated"]);
    expect(v.preview!.accounts[0]).toMatchObject({ basis: "estimated", amount: 28000, reliability: "partial", declared: { date: "2026-10-27" } });
    // declared afterwards for the last day: exact, no warning left
    await declareBalance(db, s.ctx, { accountId: cash.id, date: "2026-10-31", amount: 27500 }, today);
    v = await closingView(db, s.ctx, "2026-10", today);
    expect(v.detail.balances.find((b) => b.accountId === cash.id)).toMatchObject({ basis: "declared", reliability: "exact", amount: 27500 });
    expect(v.steps.find((x) => x.key === "balances")).toMatchObject({ state: "done", warnings: [] });
    expect(v.preview!.position).toMatchObject({ liquidity: 27500, cash: 27500, undeclared: 0, estimated: 0 });
  });
});

describe("closing while the previous month is open (D-025, decision 4)", () => {
  it("allowed without a financial dependency; a carry or a deduction from savings blocks it", async () => {
    // surplus to savings, deficit only recorded: nothing depends on September's closing
    const a = await owner();
    const e1 = await createEnvelope(db, a.ctx, { name: "Libre", allocation: 30000, surplus: "savings", deficit: "record_only", effectiveFrom: { mode: "custom", month: "2026-09" } }, today);
    await a.add({ amount: "100", date: "2026-09-05", categoryId: a.cat("groceries"), envelopeId: e1.id });
    await a.add({ amount: "100", date: "2026-10-05", categoryId: a.cat("groceries"), envelopeId: e1.id });
    let v = await closingView(db, a.ctx, "2026-10", today);
    expect(v.steps.find((x) => x.key === "envelopes")!.blocks).toEqual([]);
    // a carried surplus: October's carry is September's closing
    const b = await owner();
    const e2 = await createEnvelope(db, b.ctx, { name: "Report", allocation: 30000, surplus: "carry_over", deficit: "record_only", effectiveFrom: { mode: "custom", month: "2026-09" } }, today);
    await b.add({ amount: "100", date: "2026-10-05", categoryId: b.cat("groceries"), envelopeId: e2.id });
    v = await closingView(db, b.ctx, "2026-10", today);
    expect(v.steps.find((x) => x.key === "envelopes")!.blocks).toEqual(["previous-month-open"]);
    // a deficit taken from savings: what is available depends on September's surplus
    const c = await owner();
    const e3 = await createEnvelope(db, c.ctx, { name: "Sorties", allocation: 10000, surplus: "savings", deficit: "deduct_from_savings", effectiveFrom: { mode: "custom", month: "2026-09" } }, today);
    await c.add({ amount: "300", date: "2026-10-05", categoryId: c.cat("restaurant"), envelopeId: e3.id });
    v = await closingView(db, c.ctx, "2026-10", today);
    expect(v.detail.envelopes).toMatchObject({ savingsPending: true, unclosedBefore: ["2026-09"] });
    expect(v.steps.find((x) => x.key === "envelopes")!.blocks).toEqual(["previous-month-open"]);
    await closeEnvelopeMonth(db, c.ctx, { month: "2026-09" }, today);
    v = await closingView(db, c.ctx, "2026-10", today);
    expect(v.detail.envelopes.savingsPending).toBe(false);
  });
});

describe("the closing check (D-025)", () => {
  it("a later month marked dependent goes back to closed when its validated content did not change, stays to revalidate when it did", async () => {
    const s = await owner();
    const bank = await createAccount(db, s.ctx, { name: "Courant", type: "bank" }, today);
    await confirmRequirementStart(db, s.ctx, `acc:${bank.id}`);
    for (const d of ["2026-09-04", "2026-10-04"]) await s.add({ amount: "100", date: d, categoryId: s.cat("groceries") });
    await declareBalance(db, s.ctx, { accountId: bank.id, date: "2026-09-30", amount: 400000 }, today);
    await declareBalance(db, s.ctx, { accountId: bank.id, date: "2026-10-25", amount: 390000 }, today);
    await close(s.ctx, "2026-09");
    await close(s.ctx, "2026-10");
    const deps = { renderer: { render: async () => ({ pdf: new Uint8Array([37]), pages: 6 }) }, mailer: { send: async () => ({ id: "x" }) }, appUrl: "https://app.test" };
    await runJobs(db, deps, { ownerId: s.ctx.ownerId, kinds: ["report"] });

    // a September declaration (mid-month) changes September only
    await declareBalance(db, s.ctx, { accountId: bank.id, date: "2026-09-20", amount: 410000 }, today);
    expect(await statusOf(s.ctx, "2026-09")).toMatchObject({ status: "revalidate", invalidation: "direct" });
    expect(await statusOf(s.ctx, "2026-10")).toMatchObject({ status: "revalidate", invalidation: "dependent" });
    const [job] = await db.select().from(jobs).where(and(eq(jobs.ownerId, s.ctx.ownerId), eq(jobs.kind, "closing_check")));
    expect(job).toMatchObject({ status: "queued", refId: null });
    expect(await runJobs(db, deps, { ownerId: s.ctx.ownerId })).toMatchObject({ errors: [] });
    expect(await statusOf(s.ctx, "2026-10")).toMatchObject({ status: "closed", invalidation: null });
    expect(await statusOf(s.ctx, "2026-09")).toMatchObject({ status: "revalidate", invalidation: "direct" });
    const audited = await db.select().from(auditLog).where(and(eq(auditLog.ownerId, s.ctx.ownerId), eq(auditLog.action, "dependency-unchanged")));
    expect(audited.map((x) => x.entityId)).toEqual(["2026-10"]);

    // a debit on the account after October's base declaration changes October's month-end estimate: it stays to revalidate
    await s.add({ amount: "70", date: "2026-10-28", categoryId: s.cat("groceries"), payment: `bank:${bank.id}` });
    expect(await statusOf(s.ctx, "2026-10")).toMatchObject({ status: "revalidate", invalidation: "direct" });
    // an earlier change while October is already « direct »: the check leaves it alone
    expect(await checkDependentClosings(db, s.ctx, today)).toEqual({ restored: [], changed: [] });
    // no version, report or allocation was ever created by the check
    expect(await db.select().from(closingVersions).where(eq(closingVersions.ownerId, s.ctx.ownerId))).toHaveLength(2);
  });

  it("a change while the check is running queues it again (the running one's end never cancels it)", async () => {
    const s = await owner();
    const bank = await createAccount(db, s.ctx, { name: "Courant", type: "bank" }, today);
    await confirmRequirementStart(db, s.ctx, `acc:${bank.id}`);
    await s.add({ amount: "100", date: "2026-10-04", categoryId: s.cat("groceries") });
    await declareBalance(db, s.ctx, { accountId: bank.id, date: "2026-10-31", amount: 300000 }, today);
    await close(s.ctx, "2026-09");
    await close(s.ctx, "2026-10");
    await declareBalance(db, s.ctx, { accountId: bank.id, date: "2026-09-10", amount: 1000 }, today);
    // a worker claimed the check (running, lease held) …
    await db.update(jobs).set({ status: "running", attempts: 1, lockedUntil: new Date(Date.now() + 300_000) }).where(and(eq(jobs.ownerId, s.ctx.ownerId), eq(jobs.kind, "closing_check")));
    // … and another earlier change arrives: queued again, attempts reset
    await declareBalance(db, s.ctx, { accountId: bank.id, date: "2026-09-12", amount: 1100 }, today);
    const [job] = await db.select().from(jobs).where(and(eq(jobs.ownerId, s.ctx.ownerId), eq(jobs.kind, "closing_check")));
    expect(job).toMatchObject({ status: "queued", attempts: 0 });
    // the next run does the work
    const deps = { renderer: { render: async () => ({ pdf: new Uint8Array([37]), pages: 6 }) }, mailer: { send: async () => ({ id: "x" }) }, appUrl: "https://app.test" };
    await runJobs(db, deps, { ownerId: s.ctx.ownerId, kinds: ["closing_check"] });
    expect(await statusOf(s.ctx, "2026-10")).toMatchObject({ status: "closed" });
  });

  it("a new version of an earlier month marks every later closed month dependent, and the check keeps those it changes", async () => {
    const s = await owner();
    const e = await createEnvelope(db, s.ctx, { name: "Report", allocation: 30000, surplus: "carry_over", deficit: "record_only", effectiveFrom: { mode: "custom", month: "2026-09" } }, today);
    await s.add({ amount: "100", date: "2026-09-05", categoryId: s.cat("groceries"), envelopeId: e.id });
    await s.add({ amount: "100", date: "2026-10-05", categoryId: s.cat("groceries"), envelopeId: e.id });
    await close(s.ctx, "2026-09");
    await close(s.ctx, "2026-10");
    // September changes (another purchase from the envelope) and is confirmed again: October's carried amount changes
    await s.add({ amount: "50", date: "2026-09-20", categoryId: s.cat("groceries"), envelopeId: e.id });
    await checkDependentClosings(db, s.ctx, today);
    await beginRevalidation(db, s.ctx, { month: "2026-09", reason: "achat oublié" }, today);
    const r = await close(s.ctx, "2026-09");
    expect(r).toMatchObject({ changed: true, revision: 2 });
    expect(r.dependent).toContain("2026-10");
    expect(await statusOf(s.ctx, "2026-10")).toMatchObject({ status: "revalidate", invalidation: "dependent" });
    expect(await checkDependentClosings(db, s.ctx, today)).toEqual({ restored: [], changed: ["2026-10"] });
    expect(await statusOf(s.ctx, "2026-10")).toMatchObject({ status: "revalidate" });
  });
});

describe("a closed month's content does not drift with time", () => {
  it("the same data gives the same content hash weeks later (positions, debts and balances as of the month end)", async () => {
    const s = await owner();
    const bank = await createAccount(db, s.ctx, { name: "Courant", type: "bank" }, today);
    await confirmRequirementStart(db, s.ctx, `acc:${bank.id}`);
    await createLoan(
      db,
      s.ctx,
      { name: "Prêt", lender: "Banque", initialPrincipal: 1000000, monthlyPayment: 50000, paymentDay: 10, startDate: "2026-01-10", expectedEndDate: "2028-01-10", accountId: bank.id, rate: { kind: "fixed", fixedRate: 40000 }, outstanding: { date: "2026-09-30", amount: 850000, source: null } },
      today,
    );
    await s.add({ amount: "100", date: "2026-10-04", categoryId: s.cat("groceries") });
    await declareBalance(db, s.ctx, { accountId: bank.id, date: "2026-10-31", amount: 300000 }, today);
    const at = async (d: string) => snapshotContent((await closingView(db, s.ctx, "2026-10", d)).preview!);
    expect(await at(addDays(today, 45))).toBe(await at(today));
  });
});
