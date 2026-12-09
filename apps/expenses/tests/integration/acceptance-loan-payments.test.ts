/**
 * Phase 12.7 — P-2 (D-044): a confirmed bank debit is attached to its loan before its split is known.
 * The statement line stays the movement — its amount and day, counted once — and stays pending: nothing is recorded
 * as an expense, nothing is taken off the outstanding, and a payment made before a declaration is never taken off
 * that declaration. The split is completed later on the same line: one repayment, no other cash movement.
 * Invented data, dated outside any real period.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { auditLog, statementLines, transactions } from "@/db/fin";
import type { Decision } from "@/domain/imports/impact";
import { createAccount, createCard } from "@/server/accounts";
import { ensureDefaultCategories } from "@/server/categories";
import { createLoan, getCommitment, recordCommitmentBalance } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { applyImport, assignPendingLineToLoan, createDraft, draftView, pendingLineList, pendingLineView, previewImport, resolvePendingLine, updateDraft } from "@/server/imports";
import { financesView } from "@/server/stats";
import { getTransaction, postingsForRange } from "@/server/transactions";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2031-06-20";
const enc = (s: string) => new TextEncoder().encode(s);
const BANK_HEAD = "תאריך,תאריך ערך,תיאור,אסמכתא,חובה,זכות";
const CARD_HEAD = "תאריך עסקה,שם בית העסק,קטגוריה,סכום חיוב,תאריך חיוב";
const may = { period: { key: "pick" as const, month: "2031-05", from: null, to: null }, compare: "none" as const, perspective: "purchase" as const };

/**
 * A loan the bank declared on 30 April, and the April–May statement of its account left « later »: two debits of the
 * monthly payment (one before the declaration, one after), a credit, and a card statement line.
 */
async function world() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const bank = await createAccount(db, ctx, { name: "Compte", type: "bank" }, today);
  const { card } = await createCard(db, ctx, { accountId: bank.id, name: "Carte", last4: "0000", config: { debitType: "deferred", debitDay: 10 }, effectiveFrom: { mode: "custom", month: "2031-01" } }, today);
  const loanInput = (name: string) => ({ name, lender: "Banque", initialPrincipal: 6_000_000, monthlyPayment: 130_000, startDate: "2030-01-10", expectedEndDate: "2034-01-10", accountId: bank.id, rate: { kind: "fixed" as const, fixedRate: 45_000 }, outstanding: { date: "2031-04-30", amount: 4_300_000, source: "Relevé" } });
  const loan = await createLoan(db, ctx, loanInput("Prêt travaux"), today);
  const other = await createLoan(db, ctx, loanInput("Prêt véhicule"), today);
  const later = async (source: { kind: "bank"; accountId: string } | { kind: "card"; cardId: string }, text: string) => {
    const id = await createDraft(db, ctx, { source, fileName: "releve.csv", bytes: enc(text) }, today);
    const v = await draftView(db, ctx, id);
    const b = await updateDraft(db, ctx, id, v.batch.revision, { period: { from: v.guess.from!, to: v.guess.to! } });
    const p = await previewImport(db, ctx, id, today);
    await applyImport(db, ctx, id, { token: p.token, expectedRevision: b.revision, decisions: p.lines.map((l) => ({ row: l.line.row, decision: { action: "later" } as Decision })) }, today);
  };
  await later({ kind: "bank", accountId: bank.id }, `${BANK_HEAD}\n10/04/2031,10/04/2031,הלוואה תשלום,880010,1300.00,\n10/05/2031,10/05/2031,הלוואה תשלום,880011,1300.00,\n20/05/2031,20/05/2031,זיכוי,880013,,250.00\n`);
  await later({ kind: "card", cardId: card.id }, `${CARD_HEAD}\n07/04/2031,KIOSQUE DU PARC,x,60.00,10/05/2031\n`);
  const pending = await pendingLineList(db, ctx);
  const line = (date: string, amount: number) => pending.find((l) => l.date === date && l.amount === amount)!.id;
  const loanOf = async (id = loan.id) => (await getCommitment(db, ctx, id, today)).commitment;
  /** The bank's own lines of a range, against what the ledger holds for the account and what still waits. */
  const cash = async () => {
    const lines = await db.select().from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), eq(statementLines.sourceKey, `acc:${bank.id}`)));
    const ledger = (await postingsForRange(db, ctx, "2031-04-01", "2031-05-31")).postings.filter((p) => p.measure === "account_cash" && p.accountId === bank.id && p.certainty === "confirmed");
    return { statement: lines.reduce((s, l) => s + l.amount, 0), ledger: ledger.reduce((s, p) => s + p.amount, 0), waiting: lines.filter((l) => l.outcome === "later").reduce((s, l) => s + l.amount, 0) };
  };
  return { ctx, bank, loan, other, line, loanOf, cash };
}

const split = (commitmentId: string, principal: number, interest: number, fees: number): Decision => ({ action: "create", kind: "loan", categoryId: null, merchantName: null, merchantId: null, counterAccountId: null, commitmentId, components: { principal, interest, fees } });

describe("P-2 — a confirmed debit attached to its loan, split unknown", () => {
  it("the payment keeps its amount and day on the loan; nothing is an expense, nothing leaves the outstanding", async () => {
    const s = await world();
    await assignPendingLineToLoan(db, s.ctx, s.line("2031-04-10", -130_000), s.loan.id);
    await assignPendingLineToLoan(db, s.ctx, s.line("2031-05-10", -130_000), s.loan.id);
    const loan = await s.loanOf();
    expect(loan.unallocated.map((u) => [u.date, u.amount])).toEqual([
      ["2031-05-10", 130_000],
      ["2031-04-10", 130_000],
    ]);
    // the declaration of 30 April already contains April's payment: it is never taken off again; May's split is unknown,
    // so the outstanding stays the declaration — said to be an upper bound, by exactly that one payment
    expect(loan.outstanding).toMatchObject({ amount: 4_300_000, basis: "declared", after: 0, unallocated: { count: 1, amount: 130_000 } });
    expect(loan.repayments).toEqual([]);
    expect(loan.pendingDebits).toBeNull();
    // no operation, no expense, and the other loan knows nothing of it
    expect(await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(0);
    expect((await s.loanOf(s.other.id)).unallocated).toEqual([]);
    const fin = await financesView(db, s.ctx, may, today);
    expect(fin.repayments).toEqual({ principal: 0, interest: 0, recorded: 0, pendingDebits: 0, unallocated: { count: 1, amount: 130_000 } });
    // the confirmed movement is counted once: on the statement, still waiting — never also in the ledger
    expect(await s.cash()).toEqual({ statement: -235_000, ledger: 0, waiting: -235_000 });
    // provenance
    expect(await db.select({ id: auditLog.id }).from(auditLog).where(and(eq(auditLog.ownerId, s.ctx.ownerId), eq(auditLog.entity, "statement_line"), eq(auditLog.action, "assign-loan")))).toHaveLength(2);
  });

  it("one line, one loan: attaching again changes nothing, moving it leaves the first loan; only a pending bank debit can be attached", async () => {
    const s = await world();
    const id = s.line("2031-05-10", -130_000);
    await assignPendingLineToLoan(db, s.ctx, id, s.loan.id);
    await assignPendingLineToLoan(db, s.ctx, id, s.loan.id);
    expect((await s.loanOf()).unallocated).toHaveLength(1);
    expect(await db.select({ id: auditLog.id }).from(auditLog).where(and(eq(auditLog.ownerId, s.ctx.ownerId), eq(auditLog.action, "assign-loan")))).toHaveLength(1);
    await assignPendingLineToLoan(db, s.ctx, id, s.other.id);
    expect((await s.loanOf()).unallocated).toEqual([]);
    expect((await s.loanOf(s.other.id)).unallocated).toHaveLength(1);
    // a credit, a card line, another owner's loan
    await expect(assignPendingLineToLoan(db, s.ctx, s.line("2031-05-20", 25_000), s.loan.id)).rejects.toMatchObject({ code: "invalid" });
    await expect(assignPendingLineToLoan(db, s.ctx, s.line("2031-04-07", -6_000), s.loan.id)).rejects.toMatchObject({ code: "invalid" });
    const stranger = await world();
    await expect(assignPendingLineToLoan(db, s.ctx, id, stranger.loan.id)).rejects.toMatchObject({ code: "invalid-reference" });
    // detached: an undetermined debit of the loan's account again
    await assignPendingLineToLoan(db, s.ctx, id, null);
    expect((await s.loanOf(s.other.id)).unallocated).toEqual([]);
    expect((await s.loanOf()).pendingDebits).toMatchObject({ count: 2 });
  });

  it("the split is completed on the same line: one repayment for the debit's amount and day, no other cash movement", async () => {
    const s = await world();
    const id = s.line("2031-05-10", -130_000);
    await assignPendingLineToLoan(db, s.ctx, id, s.loan.id);
    const resolve = async (decision: Decision) => resolvePendingLine(db, s.ctx, id, { token: (await pendingLineView(db, s.ctx, id, today)).token, decision }, today);
    // the screen knows the line belongs to that loan
    expect((await pendingLineView(db, s.ctx, id, today)).assigned).toEqual({ commitmentId: s.loan.id, name: "Prêt travaux" });
    // a split that is not the debit, another loan, or another nature: refused — the line stays attached and pending
    await expect(resolve(split(s.loan.id, 100_000, 18_500, 500))).rejects.toMatchObject({ code: "invalid" });
    await expect(resolve(split(s.other.id, 111_000, 18_500, 500))).rejects.toMatchObject({ code: "invalid" });
    await expect(resolve({ action: "ignore" })).rejects.toMatchObject({ code: "forbidden-state" });
    expect((await s.loanOf()).unallocated).toHaveLength(1);
    const r = await resolve(split(s.loan.id, 111_000, 18_500, 500));
    const v = await getTransaction(db, s.ctx, r.transactionId!);
    expect(v.transaction).toMatchObject({ kind: "repayment", commitmentId: s.loan.id, amount: 130_000, principal: 111_000, interest: 18_500, fees: 500, date: "2031-05-10" });
    expect(v.settlements.map((x) => [x.amount, x.status, x.date])).toEqual([[130_000, "confirmed", "2031-05-10"]]);
    const loan = await s.loanOf();
    expect(loan.unallocated).toEqual([]);
    expect(loan.outstanding).toMatchObject({ amount: 4_300_000 - 111_000, basis: "declared", after: 1 });
    expect(loan.outstanding.unallocated).toBeUndefined();
    expect(await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(1);
    // the same movement, now in the ledger instead of waiting — once at every stage
    expect(await s.cash()).toEqual({ statement: -235_000, ledger: -130_000, waiting: -105_000 });
    // the resolved line keeps the loan it was attached to
    const [resolved] = await db.select().from(statementLines).where(and(eq(statementLines.ownerId, s.ctx.ownerId), eq(statementLines.transactionId, r.transactionId!)));
    expect(resolved).toMatchObject({ state: "applied", outcome: "created", commitmentId: s.loan.id });
    expect((await financesView(db, s.ctx, may, today)).repayments).toEqual({ principal: 111_000, interest: 19_000, recorded: 1, pendingDebits: 0, unallocated: { count: 0, amount: 0 } });
  });

  it("a declaration recorded afterwards absorbs the payments made before it", async () => {
    const s = await world();
    await assignPendingLineToLoan(db, s.ctx, s.line("2031-05-10", -130_000), s.loan.id);
    expect((await s.loanOf()).outstanding.unallocated).toEqual({ count: 1, amount: 130_000 });
    await recordCommitmentBalance(db, s.ctx, s.loan.id, { date: "2031-05-31", amount: 4_189_500, kind: "statement", reason: "Relevé de mai", source: "Relevé" }, today);
    const loan = await s.loanOf();
    expect(loan.outstanding).toMatchObject({ amount: 4_189_500, basis: "declared", after: 0 });
    expect(loan.outstanding.unallocated).toBeUndefined();
    // the payment is still listed, still without its split
    expect(loan.unallocated).toHaveLength(1);
  });
});
