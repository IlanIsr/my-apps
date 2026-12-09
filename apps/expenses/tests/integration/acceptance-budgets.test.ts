/**
 * Phase 12.7 — budgets, envelopes and savings on real services (PGlite, real migrations).
 * REAL-023: the month's expenses split into budgeted, in a category without a budget, and without a category — the
 * three add up to the net expenses. REAL-019 / REAL-024: an envelope shows its state truthfully before and after an
 * allocation exists. Invented data, dated outside any real period.
 */
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { transactionAllocations } from "@/db/fin";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { createAccount, createCard } from "@/server/accounts";
import { budgetMonth, setBudget } from "@/server/budgets";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { createEnvelope, envelopeMonthView, pendingReturns, setEnvelopeVersion } from "@/server/envelopes";
import { savingsView } from "@/server/savings";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2031-06-20";

async function setup() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const cat = (key: string) => cats.find((c) => c.defaultKey === key)!.id;
  const bank = await createAccount(db, ctx, { name: "Compte", type: "bank" }, today);
  await createAccount(db, ctx, { name: "Portefeuille", type: "cash" }, today);
  const { card } = await createCard(db, ctx, { accountId: bank.id, name: "Carte", last4: "0000", config: { debitType: "immediate", debitDay: null }, effectiveFrom: { mode: "custom", month: "2031-01" } }, today);
  const spend = (amount: string, date: string, over: Partial<EntryDraft> = {}) => createEntry(db, ctx, { draft: { ...emptyDraft("expense", date, "cash"), amount, categoryId: cat("groceries"), ...over }, merchantName: null }, today);
  return { ctx, cat, bank, card, spend };
}

describe("REAL-023 — budgeted + without budget + without category = the month's net expenses", () => {
  it("an expense without category is counted apart, never lost between the two totals", async () => {
    const s = await setup();
    await setBudget(db, s.ctx, { categoryId: s.cat("groceries"), amount: 300_000, pace: "linear", effectiveFrom: { mode: "custom", month: "2031-05" } }, today);
    await s.spend("100", "2031-05-06");
    await s.spend("60", "2031-05-07", { categoryId: s.cat("restaurant") });
    const loose = await s.spend("40", "2031-05-08", { categoryId: s.cat("other") });
    // as an imported operation whose category nobody chose yet
    await db.update(transactionAllocations).set({ categoryId: null }).where(eq(transactionAllocations.transactionId, loose.transaction.transaction.id));
    // a refund lowers the net spending of its category
    await createEntry(db, s.ctx, { draft: { ...emptyDraft("refund", "2031-05-20", "cash"), amount: "10", linkedTo: (await s.spend("25", "2031-05-09", { categoryId: s.cat("restaurant") })).transaction.transaction.id }, merchantName: null }, today);
    const b = await budgetMonth(db, s.ctx, "2031-05", today);
    expect(b.totals.spent).toBe(10_000);
    expect(b.unbudgetedSpent).toBe(6_000 + 2_500 - 1_000);
    expect(b.uncategorizedSpent).toBe(4_000);
    expect(b.netExpense).toBe(b.totals.spent + b.unbudgetedSpent + b.uncategorizedSpent);
    expect(b.netExpense).toBe(10_000 + 7_500 + 4_000);
  });
});

describe("REAL-019 / REAL-024 — an envelope before its first allocation, and an allocation that was never set", () => {
  it("a month before the envelope's first version: its spending and its cash to return are shown, with no allocation and no balance invented", async () => {
    const s = await setup();
    // the envelope starts in June; a card purchase of May was filed under it (cash to put back on the account)
    const e = await createEnvelope(db, s.ctx, { name: "Courses", allocation: 0, categoryIds: [s.cat("groceries")], effectiveFrom: { mode: "custom", month: "2031-06" } }, today);
    await setEnvelopeVersion(db, s.ctx, e.id, { allocation: 0, surplus: "savings", deficit: "record_only", effectiveFrom: { mode: "custom", month: "2031-06" }, reason: "Montant à définir" }, today);
    await s.spend("80", "2031-05-10", { payment: `card:${s.card.id}`, envelopeId: e.id });
    expect((await pendingReturns(db, s.ctx)).map((r) => r.amount)).toEqual([8_000]);
    const may = await envelopeMonthView(db, s.ctx, "2031-05", today);
    // nothing to close in May: no version was in force
    expect(may.envelopes).toEqual([]);
    expect(may.history).toEqual([{ id: e.id, name: "Courses", spent: 8_000, toReturn: 8_000, firstMonth: "2031-06" }]);
    // June: in force, with an allocation that is a placeholder — said so, not shown as a deliberate zero
    const june = await envelopeMonthView(db, s.ctx, "2031-06", today);
    expect(june.history).toEqual([]);
    expect(june.envelopes.map((x) => [x.allocation, x.unset, x.reason])).toEqual([[0, true, "Montant à définir"]]);
    // once the user sets an amount — even zero, on purpose — it is no longer « not set »
    await setEnvelopeVersion(db, s.ctx, e.id, { allocation: 50_000, surplus: "savings", deficit: "record_only", effectiveFrom: { mode: "custom", month: "2031-06" } }, today);
    expect((await envelopeMonthView(db, s.ctx, "2031-06", today)).envelopes.map((x) => [x.allocation, x.unset])).toEqual([[50_000, false]]);
  });
});

describe("REAL-010 — allocated savings on the Budgets screen", () => {
  it("no allocation recorded: null, never a zero figure", async () => {
    const s = await setup();
    expect((await savingsView(db, s.ctx, "2031-06", today)).allocated).toBeNull();
  });
});
