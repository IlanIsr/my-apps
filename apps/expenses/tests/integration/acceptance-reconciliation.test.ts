/**
 * Phase 12.7 — REAL-036: a statement line left « later » is resolved through the normal reconciliation, whatever it
 * is — a loan repayment (with its confirmed split), loan proceeds, a transfer between the user's accounts — by the
 * same entry rules as a typed operation; the bank movement is counted once. A repayment whose split is not known
 * stays pending: nothing is fabricated. Invented data, dated outside any real period.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { statementLines, transactions } from "@/db/fin";
import type { Decision } from "@/domain/imports/impact";
import { createAccount } from "@/server/accounts";
import { ensureDefaultCategories } from "@/server/categories";
import { createLoan, getCommitment } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { applyImport, createDraft, draftView, pendingLineList, pendingLineView, previewImport, resolvePendingLine, updateDraft } from "@/server/imports";
import { DEFAULT_DASHBOARD } from "@/domain/stats/dashboard";
import { financesView, overview } from "@/server/stats";
import { getTransaction } from "@/server/transactions";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2031-06-20";
const BANK_HEAD = "תאריך,תאריך ערך,תיאור,אסמכתא,חובה,זכות";
const may = { period: { key: "pick" as const, month: "2031-05", from: null, to: null }, compare: "none" as const, perspective: "purchase" as const };

/** A bank account with a loan, a savings account, and May's statement whose three lines were all left « later ». */
async function pendingStatement() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const bank = await createAccount(db, ctx, { name: "Compte", type: "bank" }, today);
  const savings = await createAccount(db, ctx, { name: "Livret", type: "savings" }, today);
  const loan = await createLoan(
    db,
    ctx,
    { name: "Prêt travaux", lender: "Banque", initialPrincipal: 6_000_000, monthlyPayment: 130_000, startDate: "2030-01-10", expectedEndDate: "2034-01-10", accountId: bank.id, rate: { kind: "fixed", fixedRate: 45_000 }, outstanding: { date: "2031-04-30", amount: 4_300_000, source: "Relevé" } },
    today,
  );
  const text = `${BANK_HEAD}\n10/05/2031,10/05/2031,הלוואה תשלום,880011,1300.00,\n12/05/2031,12/05/2031,העברה לחסכון,880012,500.00,\n20/05/2031,20/05/2031,הלוואה העמדה,880013,,2000.00\n`;
  const id = await createDraft(db, ctx, { source: { kind: "bank", accountId: bank.id }, fileName: "mai.csv", bytes: new TextEncoder().encode(text) }, today);
  const v = await draftView(db, ctx, id);
  const b = await updateDraft(db, ctx, id, v.batch.revision, { period: { from: "2031-05-01", to: "2031-05-31" } });
  const p = await previewImport(db, ctx, id, today);
  await applyImport(db, ctx, id, { token: p.token, expectedRevision: b.revision, decisions: p.lines.map((l) => ({ row: l.line.row, decision: { action: "later" } as Decision })) }, today);
  const pending = await pendingLineList(db, ctx);
  const line = (amount: number) => pending.find((l) => l.amount === amount)!.id;
  const resolve = async (lineId: string, decision: Decision) => resolvePendingLine(db, ctx, lineId, { token: (await pendingLineView(db, ctx, lineId, today)).token, decision }, today);
  return { ctx, bank, savings, loan, line, resolve };
}

const create = (over: Partial<Extract<Decision, { action: "create" }>>): Decision => ({ action: "create", kind: "loan", categoryId: null, merchantName: null, merchantId: null, counterAccountId: null, ...over });

describe("REAL-036 — a pending bank debit resolved as a loan repayment", () => {
  it("the screen offers every nature the entry rules support, with the user's loans and other accounts", async () => {
    const s = await pendingStatement();
    const view = await pendingLineView(db, s.ctx, s.line(-130_000), today);
    expect(view.kinds).toEqual(["expense", "fee", "transfer", "loan"]);
    // …each with an indicative interest for the payment: the outstanding and the rate known the day before (never recorded)
    expect(view.loans).toEqual([{ id: s.loan.id, name: "Prêt travaux", accountId: s.bank.id, interestEstimate: 16_125 }]);
    expect(view).toMatchObject({ assigned: null, assignable: true });
    expect(view.accounts.map((a) => a.id)).toEqual([s.savings.id]);
    // a refund is offered only when a purchase it may refund exists
    expect((await pendingLineView(db, s.ctx, s.line(200_000), today)).kinds).toEqual(["income", "reimbursement", "transfer", "loan"]);
  });

  it("with its confirmed split: one repayment linked to the loan, the bank movement once, only interest and fees as expense", async () => {
    const s = await pendingStatement();
    const r = await s.resolve(s.line(-130_000), create({ commitmentId: s.loan.id, components: { principal: 111_000, interest: 18_500, fees: 500 } }));
    expect(r.outcome).toBe("created");
    const v = await getTransaction(db, s.ctx, r.transactionId!);
    expect(v.transaction).toMatchObject({ kind: "repayment", commitmentId: s.loan.id, amount: 130_000, principal: 111_000, interest: 18_500, fees: 500, date: "2031-05-10" });
    // the statement line is the movement itself: one confirmed settlement on the account, on the statement's day
    expect(v.settlements.map((x) => [x.accountId, x.amount, x.status, x.date])).toEqual([[s.bank.id, 130_000, "confirmed", "2031-05-10"]]);
    // the loan: principal only, after the declaration, once
    const loan = (await getCommitment(db, s.ctx, s.loan.id, today)).commitment;
    expect(loan.outstanding).toMatchObject({ amount: 4_300_000 - 111_000, basis: "declared", after: 1 });
    expect(loan.repayments.map((x) => [x.date, x.principal, x.interest, x.fees])).toEqual([["2031-05-10", 111_000, 18_500, 500]]);
    const fin = await financesView(db, s.ctx, may, today);
    expect(fin.repayments).toMatchObject({ principal: 111_000, interest: 19_000, recorded: 1 });
    // the line is history now; nothing else was created for it
    expect((await pendingLineList(db, s.ctx)).map((l) => l.amount).sort((a, b) => a - b)).toEqual([-50_000, 200_000]);
    expect(await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "repayment")))).toHaveLength(1);
  });

  it("a split that does not add up to the debit, or no split at all, is refused — and the line stays pending, untouched", async () => {
    const s = await pendingStatement();
    const id = s.line(-130_000);
    await expect(s.resolve(id, create({ commitmentId: s.loan.id, components: { principal: 100_000, interest: 18_500, fees: 500 } }))).rejects.toMatchObject({ code: "invalid" });
    await expect(s.resolve(id, create({ commitmentId: s.loan.id, components: null }))).rejects.toMatchObject({ code: "invalid" });
    await expect(s.resolve(id, create({ commitmentId: null, components: { principal: 111_000, interest: 18_500, fees: 500 } }))).rejects.toMatchObject({ code: "invalid" });
    const [l] = await db.select().from(statementLines).where(eq(statementLines.id, id));
    expect(l).toMatchObject({ state: "applied", outcome: "later", transactionId: null });
    expect(await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(0);
    expect((await getCommitment(db, s.ctx, s.loan.id, today)).commitment.outstanding.amount).toBe(4_300_000);
  });
});

describe("REAL-036 — the other natures of a pending bank line", () => {
  it("a credit that is the loan's proceeds: a borrowing on that loan, never an income", async () => {
    const s = await pendingStatement();
    const r = await s.resolve(s.line(200_000), create({ commitmentId: s.loan.id }));
    const v = await getTransaction(db, s.ctx, r.transactionId!);
    expect(v.transaction).toMatchObject({ kind: "borrowing", commitmentId: s.loan.id, amount: 200_000 });
    expect((await getCommitment(db, s.ctx, s.loan.id, today)).commitment.outstanding.amount).toBe(4_300_000 + 200_000);
    const ov = await overview(db, s.ctx, may, today, DEFAULT_DASHBOARD);
    expect(ov.kpis.find((k) => k.key === "income")!.value).toBe(0);
  });

  it("a debit that is a transfer to another of the user's accounts: one transfer, no expense", async () => {
    const s = await pendingStatement();
    const r = await s.resolve(s.line(-50_000), create({ kind: "transfer", counterAccountId: s.savings.id }));
    const v = await getTransaction(db, s.ctx, r.transactionId!);
    expect(v.transaction).toMatchObject({ kind: "transfer", amount: 50_000, accountId: s.bank.id, counterAccountId: s.savings.id });
    expect((await overview(db, s.ctx, may, today, DEFAULT_DASHBOARD)).kpis.find((k) => k.key === "net")!.value).toBe(0);
  });
});
