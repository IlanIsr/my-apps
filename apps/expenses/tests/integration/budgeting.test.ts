/**
 * Phase 5 services (PGlite, real migrations): budgets by effective month,
 * envelopes (funding, cash to return, closing by revision), general
 * savings never negative, goals and the legacy derived cash savings goal.
 * Virtual allocations never create transactions; other owners are refused.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { auditLog, envelopeClosings, transactions } from "@/db/fin";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { createAccount, createCard } from "@/server/accounts";
import { budgetMonth, setBudget } from "@/server/budgets";
import { activeCategories, createCategory, ensureDefaultCategories } from "@/server/categories";
import { type Ctx, type FinDb, ServiceError } from "@/server/core";
import { createEntry } from "@/server/entry";
import { closeEnvelopeMonth, createEnvelope, envelopeMonthView, markReturned, pendingReturns, recentReturns, setEnvelopeVersion, unmarkReturned } from "@/server/envelopes";
import { createRule } from "@/server/recurring";
import { allocateSavings, createGoal, goalsView, savingsView } from "@/server/savings";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-11-18";
const ctxOf = (ownerId: string): Ctx => ({ ownerId, origin: "user" });
const draft = (over: Partial<EntryDraft>): EntryDraft => ({ ...emptyDraft("expense", today, "cash"), ...over });
const rejects = async (p: Promise<unknown>, code: string) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ServiceError);
  expect((e as ServiceError).code).toBe(code);
};

async function setup() {
  const ctx = ctxOf(newOwner());
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const cat = (key: string) => cats.find((c) => c.defaultKey === key)!.id;
  const bank = await createAccount(db, ctx, { name: "Leumi", type: "bank" });
  await createAccount(db, ctx, { name: "Portefeuille", type: "cash" });
  const { card: visa } = await createCard(db, ctx, { accountId: bank.id, name: "Visa", last4: "4821", config: { debitType: "immediate", debitDay: null }, effectiveFrom: { mode: "custom", month: "2026-01" } }, today);
  const spend = (amount: string, date: string, over: Partial<EntryDraft> = {}) => createEntry(db, ctx, { draft: draft({ amount, date, categoryId: cat("groceries"), ...over }), merchantName: null }, today);
  return { ctx, cat, bank, visa, spend };
}

describe("budgets", () => {
  it("a version from the current month by default; earlier months keep theirs; null ends the budget", async () => {
    const s = await setup();
    await setBudget(db, s.ctx, { categoryId: s.cat("groceries"), amount: 200000, pace: "linear", effectiveFrom: { mode: "custom", month: "2026-09" } }, today);
    await setBudget(db, s.ctx, { categoryId: s.cat("groceries"), amount: 250000, pace: "linear" }, today);
    expect((await budgetMonth(db, s.ctx, "2026-10", today)).lines.map((l) => l.amount)).toEqual([200000]);
    expect((await budgetMonth(db, s.ctx, "2026-11", today)).lines.map((l) => l.amount)).toEqual([250000]);
    await setBudget(db, s.ctx, { categoryId: s.cat("groceries"), amount: null, pace: "linear", effectiveFrom: { mode: "next" } }, today);
    expect((await budgetMonth(db, s.ctx, "2026-12", today)).lines).toEqual([]);
    expect((await budgetMonth(db, s.ctx, "2026-11", today)).lines).toHaveLength(1);
  });

  it("spent = purchases on their date − refunds in the month received; a third party's purchase is not counted; parent + child counted once", async () => {
    const s = await setup();
    const parent = await createCategory(db, s.ctx, { kind: "expense", name: "Courses P5", parentId: null });
    const child = await createCategory(db, s.ctx, { kind: "expense", name: "Marché P5", parentId: parent.id });
    await setBudget(db, s.ctx, { categoryId: parent.id, amount: 100000, pace: "linear", effectiveFrom: { mode: "custom", month: "2026-10" } }, today);
    await setBudget(db, s.ctx, { categoryId: child.id, amount: 30000, pace: "linear" }, today);
    const p = await s.spend("400", "2026-10-28", { categoryId: parent.id });
    await s.spend("200", "2026-11-05", { categoryId: child.id });
    await s.spend("100", "2026-11-06", { categoryId: parent.id });
    await createEntry(db, s.ctx, { draft: draft({ kind: "thirdparty", amount: "999", date: "2026-11-07", categoryId: parent.id, counterparty: "Maman" }), merchantName: null }, today);
    // a refund of the October purchase, received in November
    await createEntry(db, s.ctx, { draft: draft({ kind: "refund", amount: "50", date: "2026-11-10", linkedTo: p.transaction.transaction.id }), merchantName: null }, today);
    const m = await budgetMonth(db, s.ctx, "2026-11", today);
    expect(m.lines.map((l) => [l.categoryId === parent.id ? "parent" : "child", l.spent, l.parentBudgetId !== null])).toEqual([
      ["parent", 25000, false],
      ["child", 20000, true],
    ]);
    expect(m.totals).toMatchObject({ budgeted: 100000, spent: 25000 });
    expect((await budgetMonth(db, s.ctx, "2026-10", today)).lines[0]!.spent).toBe(40000);
  });

  it("scheduled pace: spent + the remaining occurrences of the month in that category", async () => {
    const s = await setup();
    await setBudget(db, s.ctx, { categoryId: s.cat("home"), amount: 100000, pace: "scheduled" }, today);
    await s.spend("300", "2026-11-02", { categoryId: s.cat("home") });
    await createRule(db, s.ctx, {
      name: "Vaad",
      endDate: null,
      version: { kind: "expense", amount: 18000, amountKnown: true, frequency: "m1", day: 25, anchor: "2026-11-25", categoryId: s.cat("home"), merchantId: null, payment: { kind: "account", accountId: s.bank.id, cardId: null, methodId: null }, commitmentId: null },
    });
    const line = (await budgetMonth(db, s.ctx, "2026-11", today)).lines[0]!;
    expect(line.projection).toMatchObject({ method: "scheduled", value: 48000, estimated: false });
  });
});

describe("envelopes: funding, cash to return, closing", () => {
  it("a card purchase funded by an envelope is cash to return; marking it returned moves no money", async () => {
    const s = await setup();
    const e = await createEnvelope(db, s.ctx, { name: "Courses espèces", allocation: 120000, categoryIds: [s.cat("groceries")], effectiveFrom: { mode: "custom", month: "2026-10" } }, today);
    const card = await s.spend("120", "2026-11-03", { payment: `card:${s.visa.id}`, envelopeId: e.id });
    await s.spend("80", "2026-11-04", { envelopeId: e.id });
    expect((await pendingReturns(db, s.ctx)).map((r) => [r.id, r.amount])).toEqual([[card.transaction.transaction.id, 12000]]);
    const view = await envelopeMonthView(db, s.ctx, "2026-11", today);
    expect(view.envelopes[0]).toMatchObject({ allocation: 120000, spent: 20000, rest: 100000, toReturn: 12000 });
    const before = (await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).length;
    expect(await markReturned(db, s.ctx, { ids: [card.transaction.transaction.id], date: today }, today)).toBe(1);
    expect(await pendingReturns(db, s.ctx)).toEqual([]);
    expect((await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).length).toBe(before);
  });

  it("closing allocates the remainder virtually; re-closing the same is a no-op; a correction replaces (450, not 950); revisions are kept", async () => {
    const s = await setup();
    const e = await createEnvelope(db, s.ctx, { name: "Marché", allocation: 120000, effectiveFrom: { mode: "custom", month: "2026-10" } }, today);
    await s.spend("700", "2026-10-10", { envelopeId: e.id });
    const txCount = async () => (await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).length;
    const n0 = await txCount();
    expect(await closeEnvelopeMonth(db, s.ctx, { month: "2026-10" }, today)).toMatchObject({ changed: true, revision: 1 });
    expect(await closeEnvelopeMonth(db, s.ctx, { month: "2026-10" }, today)).toMatchObject({ changed: false, revision: 1 });
    expect((await savingsView(db, s.ctx, "2026-10", today)).indicators.allocated).toBe(50000);
    // a forgotten October purchase: re-closing replaces the allocation
    await s.spend("50", "2026-10-20", { envelopeId: e.id });
    expect((await envelopeMonthView(db, s.ctx, "2026-10", today)).closed).toMatchObject({ stale: true });
    expect(await closeEnvelopeMonth(db, s.ctx, { month: "2026-10" }, today)).toMatchObject({ changed: true, revision: 2 });
    expect((await savingsView(db, s.ctx, "2026-11", today)).indicators.allocated).toBe(45000);
    const rows = await db.select().from(envelopeClosings).where(eq(envelopeClosings.ownerId, s.ctx.ownerId));
    expect(rows.map((r) => [r.revision, r.effective, r.toSavings]).sort()).toEqual([
      [1, false, 50000],
      [2, true, 45000],
    ]);
    // virtual allocations: no transaction created
    expect(await txCount()).toBe(n0 + 1);
    await rejects(closeEnvelopeMonth(db, s.ctx, { month: "2026-11" }, today), "forbidden-state");
  });

  it("carry_over feeds next month; changing an earlier closing marks the later closed month to revalidate", async () => {
    const s = await setup();
    const e = await createEnvelope(db, s.ctx, { name: "Cadeaux", allocation: 30000, surplus: "carry_over", effectiveFrom: { mode: "custom", month: "2026-09" } }, today);
    await s.spend("100", "2026-09-10", { envelopeId: e.id });
    await closeEnvelopeMonth(db, s.ctx, { month: "2026-09" }, today);
    const oct = await envelopeMonthView(db, s.ctx, "2026-10", today);
    expect(oct.envelopes[0]).toMatchObject({ carriedIn: 20000, available: 50000 });
    await closeEnvelopeMonth(db, s.ctx, { month: "2026-10" }, today);
    await s.spend("50", "2026-09-20", { envelopeId: e.id });
    const r = await closeEnvelopeMonth(db, s.ctx, { month: "2026-09" }, today);
    expect(r.toRevalidate).toEqual(["2026-10"]);
    expect((await envelopeMonthView(db, s.ctx, "2026-10", today)).closed).toMatchObject({ stale: true, drift: [{ envelopeId: e.id, fields: ["carriedIn"] }] });
  });

  it("deduct_from_savings never makes savings negative: an uncovered deficit needs a resolution", async () => {
    const s = await setup();
    const e = await createEnvelope(db, s.ctx, { name: "Pharmacie", allocation: 10000, deficit: "deduct_from_savings", effectiveFrom: { mode: "custom", month: "2026-10" } }, today);
    await s.spend("150", "2026-10-10", { envelopeId: e.id });
    await allocateSavings(db, s.ctx, { month: "2026-09", amount: 2000, reason: "début" });
    await rejects(closeEnvelopeMonth(db, s.ctx, { month: "2026-10" }, today), "invalid");
    const view = await envelopeMonthView(db, s.ctx, "2026-10", today);
    expect(view.preview.needsResolution).toEqual([{ envelopeId: e.id, deficit: 5000, available: 2000 }]);
    await closeEnvelopeMonth(db, s.ctx, { month: "2026-10", resolutions: { [e.id]: "deduct_available" } }, today);
    expect((await savingsView(db, s.ctx, "2026-10", today)).indicators.allocated).toBe(0);
    // a release below zero is refused, at any later month too
    await rejects(allocateSavings(db, s.ctx, { month: "2026-11", amount: -1 }), "invalid");
    await setEnvelopeVersion(db, s.ctx, e.id, { allocation: 20000, deficit: "record_only", effectiveFrom: { mode: "custom", month: "2026-10" } }, today);
    expect((await envelopeMonthView(db, s.ctx, "2026-10", today)).closed).toMatchObject({ stale: true });
  });

  it("another owner can neither see, fund from nor close this owner's envelopes; the database refuses a cross-owner link", async () => {
    const s = await setup();
    const e = await createEnvelope(db, s.ctx, { name: "Privée", allocation: 1000 }, today);
    const other = await setup();
    expect((await envelopeMonthView(db, other.ctx, "2026-11", today)).envelopes).toEqual([]);
    await rejects(other.spend("10", "2026-11-02", { envelopeId: e.id }), "invalid-reference");
    const [t] = await db.select().from(transactions).where(eq(transactions.ownerId, other.ctx.ownerId)).limit(1);
    if (t) await expect(db.update(transactions).set({ envelopeId: e.id }).where(and(eq(transactions.id, t.id)))).rejects.toThrow();
    await expect(db.insert(envelopeClosings).values({ ownerId: other.ctx.ownerId, month: "2026-10", revision: 1, effective: true, envelopeId: e.id, allocation: 0, carriedIn: 0, spent: 0, rest: 0, surplusPolicy: "savings", deficitPolicy: "record_only", toSavings: 0, carryOut: 0, released: 0, overspent: 0, deducted: 0, recorded: 0 })).rejects.toThrow();
  });

  it("the database refuses an inconsistent closing row", async () => {
    const s = await setup();
    const e = await createEnvelope(db, s.ctx, { name: "Test", allocation: 1000 }, today);
    await expect(db.insert(envelopeClosings).values({ ownerId: s.ctx.ownerId, month: "2026-10", revision: 1, effective: true, envelopeId: e.id, allocation: 1000, carriedIn: 0, spent: 400, rest: 600, surplusPolicy: "savings", deficitPolicy: "record_only", toSavings: 900, carryOut: 0, released: 0, overspent: 0, deducted: 0, recorded: 0 })).rejects.toThrow();
  });
});

describe("goals and the derived cash savings goal", () => {
  it("a monthly cash goal: its progress, and the savings it leaves once budgets are funded (legacy rule)", async () => {
    const s = await setup();
    await setBudget(db, s.ctx, { categoryId: s.cat("groceries"), amount: 120000, pace: "linear" }, today);
    await createGoal(db, s.ctx, { kind: "spending", name: "Espèces du mois", scope: "method", method: "cash", amount: 300000 }, today);
    await s.spend("1000", "2026-11-03");
    const e = await createEnvelope(db, s.ctx, { name: "Courses", allocation: 120000 }, today);
    await s.spend("120", "2026-11-04", { payment: `card:${s.visa.id}`, envelopeId: e.id });
    const v = await goalsView(db, s.ctx, "2026-11", today);
    expect(v.goals[0]).toMatchObject({ kind: "spending", amount: 300000, progress: { spent: 100000, remaining: 200000 } });
    // target 3 000 − 1 200; saved 3 000 − 1 000 cash − (1 200 − 1 120) still budgeted − 120 to return
    expect(v.cashSavingsGoal).toEqual({ cash: 300000, planned: 120000, target: 180000, saved: 300000 - 100000 - 8000 - 12000, toReturn: 12000 });
  });

  it("a debt goal follows the commitment's outstanding", async () => {
    const s = await setup();
    const { transaction } = await createEntry(db, s.ctx, { draft: draft({ kind: "debt_in", amount: "1000", accountId: s.bank.id, counterparty: "Yossi", date: "2026-10-01" }), merchantName: null }, today);
    await createGoal(db, s.ctx, { kind: "debt", name: "Rembourser Yossi", commitmentId: transaction.transaction.commitmentId!, targetAmount: 0, targetDate: null }, today);
    await createEntry(db, s.ctx, { draft: draft({ kind: "debt_pay", amount: "400", accountId: s.bank.id, commitmentId: transaction.transaction.commitmentId, date: "2026-11-01" }), merchantName: null }, today);
    const g = (await goalsView(db, s.ctx, "2026-11", today)).goals[0]!;
    expect(g).toMatchObject({ kind: "debt", current: 60000 });
    expect((g as { ratio: number | null }).ratio).toBe(0.4);
  });
});

describe("D-014 clarifications", () => {
  it("an earlier month closed late: its carry is pending until then, the later month is to revalidate, and re-closing it never duplicates", async () => {
    const s = await setup();
    const e = await createEnvelope(db, s.ctx, { name: "Report", allocation: 30000, surplus: "carry_over", effectiveFrom: { mode: "custom", month: "2026-09" } }, today);
    await s.spend("100", "2026-09-10", { envelopeId: e.id });
    await s.spend("100", "2026-10-10", { envelopeId: e.id });
    // October first: September not closed → carry pending (applied as 0)
    const oct = await envelopeMonthView(db, s.ctx, "2026-10", today);
    expect(oct.envelopes[0]).toMatchObject({ carriedIn: 0, carryPending: true });
    await closeEnvelopeMonth(db, s.ctx, { month: "2026-10" }, today);
    // September closed late: October's closing no longer holds
    expect((await closeEnvelopeMonth(db, s.ctx, { month: "2026-09" }, today)).toRevalidate).toEqual(["2026-10"]);
    expect((await envelopeMonthView(db, s.ctx, "2026-10", today)).envelopes[0]).toMatchObject({ carriedIn: 20000, carryPending: false });
    expect(await savingsView(db, s.ctx, "2026-10", today).then((v) => v.history.find((h) => h.month === "2026-10")!.stale)).toBe(true);
    const r = await closeEnvelopeMonth(db, s.ctx, { month: "2026-10" }, today);
    expect(r).toMatchObject({ changed: true, revision: 2 });
    const rows = await db.select().from(envelopeClosings).where(and(eq(envelopeClosings.ownerId, s.ctx.ownerId), eq(envelopeClosings.month, "2026-10"), eq(envelopeClosings.effective, true)));
    expect(rows.map((x) => [x.carriedIn, x.carryOut])).toEqual([[20000, 40000]]);
    expect(await savingsView(db, s.ctx, "2026-10", today).then((v) => v.history.find((h) => h.month === "2026-10")!.stale)).toBe(false);
  });

  it("an incorrect « put back » mark is undone, audited, and the purchase is to return again", async () => {
    const s = await setup();
    const e = await createEnvelope(db, s.ctx, { name: "Annul", allocation: 10000 }, today);
    const t = await s.spend("50", "2026-11-03", { payment: `card:${s.visa.id}`, envelopeId: e.id });
    await markReturned(db, s.ctx, { ids: [t.transaction.transaction.id], date: today }, today);
    expect(await recentReturns(db, s.ctx, today)).toHaveLength(1);
    await unmarkReturned(db, s.ctx, t.transaction.transaction.id);
    expect((await pendingReturns(db, s.ctx)).map((x) => x.id)).toEqual([t.transaction.transaction.id]);
    const trail = await db.select().from(auditLog).where(and(eq(auditLog.ownerId, s.ctx.ownerId), eq(auditLog.entityId, t.transaction.transaction.id)));
    expect(trail.map((a) => a.action)).toEqual(expect.arrayContaining(["cash-returned", "cash-return-undone"]));
  });
});
