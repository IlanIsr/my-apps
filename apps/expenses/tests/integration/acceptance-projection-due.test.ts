/**
 * QA-FINAL-01 — an expected movement is never dropped on or after its date. A card bill, a loan payment and a planned
 * operation due on the reference date stay in the projection (carried, marked); overdue ones are carried with their own
 * date, or — planned operations — kept as the approved exposure; one dated on or before the declaration is neither
 * added nor assumed in it (listed). Confirmed movements count once, in the start. Controlled clock, invented data.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { transactions } from "@/db/fin";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import type { Decision } from "@/domain/imports/impact";
import { createAccount, createCard } from "@/server/accounts";
import { accountBalances, declareBalance } from "@/server/balances";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { createLoan } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { applyImport, createDraft, draftView, previewImport, updateDraft } from "@/server/imports";
import { projection } from "@/server/projections";
import { createRule, ignoreOccurrence } from "@/server/recurring";
import { financesView } from "@/server/stats";
import { getTransaction } from "@/server/transactions";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const CARD_HEAD = "תאריך עסקה,שם בית העסק,קטגוריה,סכום חיוב,תאריך חיוב";
const BANK_HEAD = "תאריך,תאריך ערך,תיאור,אסמכתא,חובה,זכות";
const setup = "2031-05-06";

/** A bank declared on 5 May (10 000), a deferred card debited on the 10th with a 100 bill of two purchases, a confirmed debit before and after the declaration. */
async function world(opts: { loan?: boolean; rule?: boolean } = {}) {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cat = (await activeCategories(db, ctx)).find((c) => c.defaultKey === "groceries")!.id;
  const bank = await createAccount(db, ctx, { name: "Banque", type: "bank" }, setup);
  const { card } = await createCard(db, ctx, { accountId: bank.id, name: "Carte", last4: "0000", config: { debitType: "deferred", debitDay: 10 }, effectiveFrom: { mode: "custom", month: "2031-01" } }, setup);
  await declareBalance(db, ctx, { accountId: bank.id, date: "2031-05-05", amount: 1_000_000 }, setup);
  const spend = (date: string, amount: string) => createEntry(db, ctx, { draft: { ...emptyDraft("expense", date, `bank:${bank.id}`), amount, categoryId: cat } as EntryDraft, merchantName: "Comptoir Imaginaire" }, setup);
  await spend("2031-05-03", "70"); // before the declaration: in it
  await spend("2031-05-06", "50"); // after it: in the estimate, once
  // the card's statement: two purchases, one expected bill of 100 on the 10th
  const id = await createDraft(db, ctx, { source: { kind: "card", cardId: card.id }, fileName: "carte.csv", bytes: new TextEncoder().encode(`${CARD_HEAD}\n20/04/2031,EPICERIE FICTIVE,מזון,80.00,10/05/2031\n25/04/2031,KIOSQUE FICTIF,מזון,20.00,10/05/2031\n`) }, setup);
  const v = await draftView(db, ctx, id);
  const b = await updateDraft(db, ctx, id, v.batch.revision, { period: { from: "2031-04-11", to: "2031-05-09" } });
  const p = await previewImport(db, ctx, id, setup);
  const create: Decision = { action: "create", kind: "purchase", categoryId: cat, merchantName: null, merchantId: null, counterAccountId: null };
  await applyImport(db, ctx, id, { token: p.token, expectedRevision: b.revision, decisions: p.lines.map((l) => ({ row: l.line.row, decision: create })) }, setup);
  const loan = opts.loan
    ? await createLoan(db, ctx, { name: "Prêt fictif", lender: "Banque", initialPrincipal: 3_000_000, monthlyPayment: 50_000, startDate: "2030-01-10", expectedEndDate: "2035-01-10", accountId: bank.id, paymentDay: 10, rate: { kind: "fixed", fixedRate: 30_000 }, outstanding: { date: "2031-05-05", amount: 2_000_000, source: "Relevé" } }, setup)
    : null;
  const rule = opts.rule
    ? await createRule(db, ctx, { name: "Abonnement fictif", endDate: null, version: { kind: "expense", amount: 3_000, amountKnown: true, frequency: "m1", day: 10, anchor: "2031-05-10", categoryId: cat, merchantId: null, payment: { kind: "account", accountId: bank.id, cardId: null, methodId: null }, commitmentId: null } })
    : null;
  const [bill] = await db.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.kind, "card_settlement")));
  return { ctx, bank, card, cat, loan, rule, bill: bill!, spend };
}

const row0 = async (s: Awaited<ReturnType<typeof world>>, today: string) => {
  const p = await projection(db, s.ctx, today);
  return { p, row: p.result.rows[0]! };
};

describe("QA-FINAL-01 — the card bill around its debit date", () => {
  it("the day before: a future flow; on its day: carried as due; the day after: carried as overdue — never dropped, always 100 once", async () => {
    const s = await world();
    const before = await row0(s, "2031-05-09");
    expect(before.row.cards).toBe(10_000);
    expect(before.p.result.start.amount).toBe(1_000_000 - 5_000);
    const on = await row0(s, "2031-05-10");
    expect(on.row.cards).toBe(10_000);
    expect(on.p.result.carried).toMatchObject({ count: 1, amount: -10_000, overdue: 0 });
    expect(on.p.upcoming.find((u) => u.id.startsWith(`tx:${s.bill.id}`))).toMatchObject({ date: "2031-05-10", state: "due" });
    const after = await row0(s, "2031-05-11");
    expect(after.row.cards).toBe(10_000);
    expect(after.p.result.carried).toMatchObject({ count: 1, overdue: 1 });
    expect(after.p.result.missing).toContainEqual({ kind: "overdue-movements", count: 1, amount: 10_000 });
    expect(after.p.upcoming.find((u) => u.id.startsWith(`tx:${s.bill.id}`))).toMatchObject({ date: "2031-05-10", state: "overdue" });
    // the purchases paid through the bill move the account through the bill only: 100, not 200
    expect(after.p.result.rows.reduce((a, r) => a + r.cards, 0)).toBe(10_000);
    // the register still shows the bill expected, as the projection does
    const v = await getTransaction(db, s.ctx, s.bill.id);
    expect(v.settlements[0]).toMatchObject({ status: "expected", date: "2031-05-10" });
  });

  it("confirmed by the bank statement: in the start once, no longer carried", async () => {
    const s = await world();
    const id = await createDraft(db, s.ctx, { source: { kind: "bank", accountId: s.bank.id }, fileName: "banque.csv", bytes: new TextEncoder().encode(`${BANK_HEAD}\n10/05/2031,10/05/2031,כרטיסי אשראי,9001,100.00,\n`) }, "2031-05-11");
    const v = await draftView(db, s.ctx, id);
    const b = await updateDraft(db, s.ctx, id, v.batch.revision, { period: { from: "2031-05-06", to: "2031-05-10" } });
    const p = await previewImport(db, s.ctx, id, "2031-05-11");
    const l = p.lines[0]!;
    await applyImport(db, s.ctx, id, { token: p.token, expectedRevision: b.revision, decisions: [{ row: l.line.row, decision: { action: "bill", transactionId: l.candidates[0]!.transactionId, settlementId: l.candidates[0]!.settlementId! } }] }, "2031-05-11");
    const { p: pr, row } = await row0(s, "2031-05-11");
    expect(pr.result.start.amount).toBe(1_000_000 - 5_000 - 10_000);
    expect(row.cards).toBe(0);
    expect(pr.result.carried.count).toBe(0);
  });

  it("a declaration dated on or after the expected day: the bill may be in it — not added, listed; never assumed either way", async () => {
    const s = await world();
    await declareBalance(db, s.ctx, { accountId: s.bank.id, date: "2031-05-10", amount: 985_000 }, "2031-05-11");
    const { p, row } = await row0(s, "2031-05-11");
    expect(p.result.start.amount).toBe(985_000);
    expect(row.cards).toBe(0);
    expect(p.result.missing).toContainEqual({ kind: "possibly-included", count: 1, amount: 10_000 });
    expect(p.result.reliability).not.toBe("reliable");
  });

  it("overdue across a month boundary: carried into the new month with its own date", async () => {
    const s = await world();
    const { p, row } = await row0(s, "2031-06-02");
    expect(row.month).toBe("2031-06");
    expect(row.cards).toBe(10_000);
    expect(p.upcoming.find((u) => u.id.startsWith(`tx:${s.bill.id}`))).toMatchObject({ date: "2031-05-10", state: "overdue" });
  });

  it("an undeclared account: the start is unknown, never 0; the due bill is still listed", async () => {
    const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
    await ensureDefaultCategories(db, ctx);
    const bank = await createAccount(db, ctx, { name: "Banque", type: "bank" }, setup);
    await createEntry(db, ctx, { draft: { ...emptyDraft("expense", "2031-05-10", `bank:${bank.id}`), amount: "30", categoryId: (await activeCategories(db, ctx))[0]!.id, settlementDate: "2031-05-10" } as EntryDraft, merchantName: null }, "2031-05-06");
    const p = await projection(db, ctx, "2031-05-10");
    expect(p.result.start.amount).toBeNull();
    expect(p.result.rows.every((r) => r.liquidityEnd === null)).toBe(true);
    expect(p.result.carried.count).toBe(1);
  });
});

describe("QA-FINAL-01 — loan payments and planned operations on their day", () => {
  it("a loan payment due today is carried; once recorded this month it is not counted again", async () => {
    const s = await world({ loan: true });
    const on = await row0(s, "2031-05-10");
    expect(on.row.loans).toBe(50_000);
    expect(on.p.upcoming.find((u) => u.id === `cm:${s.loan!.id}:2031-05-10`)).toMatchObject({ state: "due" });
    // the payment recorded (expected on its day): one flow, the recorded one
    await createEntry(db, s.ctx, { draft: { ...emptyDraft("loan_pay", "2031-05-10", "cash"), accountId: s.bank.id, commitmentId: s.loan!.id, amount: "500", allocationUnknown: true } as EntryDraft, merchantName: null }, "2031-05-10");
    const again = await row0(s, "2031-05-10");
    expect(again.row.loans).toBe(0);
    expect(again.p.result.start.amount).toBe(1_000_000 - 5_000 - 50_000);
    expect(again.p.upcoming.some((u) => u.id === `cm:${s.loan!.id}:2031-05-10`)).toBe(false);
  });

  it("a planned operation due today stays in the projection; overdue ones stay the approved exposure; an ignored one is gone", async () => {
    const s = await world({ rule: true });
    const on = await row0(s, "2031-05-10");
    expect(on.row.fixed.known).toBe(3_000);
    expect(on.p.result.exposure.count).toBe(0);
    const after = await row0(s, "2031-05-11");
    expect(after.row.fixed.known).toBe(0);
    expect(after.p.result.exposure.count).toBe(1);
    await ignoreOccurrence(db, s.ctx, { ruleId: s.rule!.id, dueDate: "2031-05-10", reason: "annulée" }, "2031-05-11");
    const ignored = await row0(s, "2031-05-11");
    expect(ignored.p.result.exposure.count).toBe(0);
    expect(ignored.row.fixed.known).toBe(0);
  });
});

describe("QA-FINAL-01 — the same figures on every screen", () => {
  it("the account's projected balance, the dashboard and the projection carry the due bill alike", async () => {
    const s = await world();
    const today = "2031-05-10";
    const [acc] = (await accountBalances(db, s.ctx, today)).filter((a) => a.accountId === s.bank.id);
    expect(acc!.projection.carried).toEqual({ count: 1, amount: -10_000 });
    expect(acc!.projection.projected).toBe(1_000_000 - 5_000 - 10_000);
    const p = await projection(db, s.ctx, today);
    // the dashboard's « upcoming » list is the projection's own: the due bill is there, marked, on its date
    expect(p.upcoming.find((u) => u.id.startsWith(`tx:${s.bill.id}`))).toMatchObject({ state: "due", date: today });
    expect(p.result.rows[0]!.cards).toBe(10_000);
    // Finances' projected liquidity (month end) carries it too, from the same estimate
    const fin = await financesView(db, s.ctx, { period: { key: "month", month: null, from: null, to: null }, compare: "none", perspective: "purchase" }, today);
    expect(fin.liquidity.projected).toBe(1_000_000 - 5_000 - 10_000);
    expect(p.result.start.amount).toBe(fin.liquidity.estimated);
  });
});
