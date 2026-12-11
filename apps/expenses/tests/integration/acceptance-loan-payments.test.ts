/**
 * Phase 12.7 — D-046: a confirmed loan payment whose split is unknown is a real payment.
 * It is recorded from its statement line as a repayment without components: the cash leaves the account once, on the
 * statement's day, reconciled with the line; nothing is an expense, nothing leaves the outstanding (flagged an upper
 * bound), and a payment made before a declaration is never taken off that declaration. Its split is completed later
 * on the same operation — no other cash movement. It no longer waits: its month can be closed, with the unknown
 * allocation acknowledged as a limitation; a line nobody identified still blocks. Invented data.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { statementLines, transactionSettlements, transactions } from "@/db/fin";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import type { Decision } from "@/domain/imports/impact";
import { createAccount } from "@/server/accounts";
import { declareBalance } from "@/server/balances";
import { ensureDefaultCategories } from "@/server/categories";
import { closingView } from "@/server/closing";
import { createLoan, getCommitment, recordCommitmentBalance } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { completeRepaymentAllocation, createEntry } from "@/server/entry";
import { applyImport, createDraft, draftView, importDetail, pendingLineList, pendingLineView, previewImport, resolvePendingLine, rollbackImport, rollbackPreview, updateDraft } from "@/server/imports";
import { DEFAULT_DASHBOARD } from "@/domain/stats/dashboard";
import { financesView, overview } from "@/server/stats";
import { getTransaction, postingsForRange } from "@/server/transactions";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2031-06-20";
const enc = (s: string) => new TextEncoder().encode(s);
const BANK_HEAD = "תאריך,תאריך ערך,תיאור,אסמכתא,חובה,זכות";
const may = { period: { key: "pick" as const, month: "2031-05", from: null, to: null }, compare: "none" as const, perspective: "purchase" as const };

/** A loan the bank declared on 30 April; the April–May statement of its account left « later »: two debits of the monthly payment (one before the declaration, one after) and a debit nobody identified. */
async function world() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const bank = await createAccount(db, ctx, { name: "Compte", type: "bank" }, today);
  await declareBalance(db, ctx, { accountId: bank.id, date: "2031-05-31", amount: 900_000 }, today);
  const loanInput = (name: string) => ({ name, lender: "Banque", initialPrincipal: 6_000_000, monthlyPayment: 130_000, startDate: "2030-01-10", expectedEndDate: "2034-01-10", accountId: bank.id, rate: { kind: "fixed" as const, fixedRate: 45_000 }, outstanding: { date: "2031-04-30", amount: 4_300_000, source: "Relevé" } });
  const loan = await createLoan(db, ctx, loanInput("Prêt travaux"), today);
  const other = await createLoan(db, ctx, loanInput("Prêt véhicule"), today);
  const batch = await createDraft(db, ctx, { source: { kind: "bank", accountId: bank.id }, fileName: "releve.csv", bytes: enc(`${BANK_HEAD}\n10/04/2031,10/04/2031,הלוואה תשלום,880010,1300.00,\n10/05/2031,10/05/2031,הלוואה תשלום,880011,1300.00,\n22/05/2031,22/05/2031,חיוב,880012,75.00,\n`) }, today);
  const v = await draftView(db, ctx, batch);
  const b = await updateDraft(db, ctx, batch, v.batch.revision, { period: { from: v.guess.from!, to: v.guess.to! } });
  const p = await previewImport(db, ctx, batch, today);
  await applyImport(db, ctx, batch, { token: p.token, expectedRevision: b.revision, decisions: p.lines.map((l) => ({ row: l.line.row, decision: { action: "later" } as Decision })) }, today);
  const line = async (date: string) => (await pendingLineList(db, ctx)).find((l) => l.date === date)!.id;
  const resolve = async (date: string, decision: Decision) => {
    const id = await line(date);
    return resolvePendingLine(db, ctx, id, { token: (await pendingLineView(db, ctx, id, today)).token, decision }, today);
  };
  const loanOf = async (id = loan.id) => (await getCommitment(db, ctx, id, today)).commitment;
  /** The bank's own lines, against what the ledger holds for the account and what still waits. */
  const cash = async () => {
    const lines = await db.select().from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), eq(statementLines.sourceKey, `acc:${bank.id}`)));
    const ledger = (await postingsForRange(db, ctx, "2031-04-01", "2031-05-31")).postings.filter((x) => x.measure === "account_cash" && x.accountId === bank.id && x.certainty === "confirmed");
    return { statement: lines.reduce((s, l) => s + l.amount, 0), ledger: ledger.reduce((s, x) => s + x.amount, 0), waiting: lines.filter((l) => l.outcome === "later").reduce((s, l) => s + l.amount, 0) };
  };
  return { ctx, bank, loan, other, batch, resolve, loanOf, cash };
}

const payment = (commitmentId: string, parts: { principal: number; interest: number; fees: number } | null): Decision => ({ action: "create", kind: "loan", categoryId: null, merchantName: null, merchantId: null, counterAccountId: null, commitmentId, components: parts, ...(parts ? {} : { allocationUnknown: true }) });

describe("D-046 — a confirmed loan payment recorded without its split", () => {
  it("is a real payment: the cash leaves once, reconciled with its line; no expense, nothing off the outstanding", async () => {
    const s = await world();
    expect(await s.cash()).toEqual({ statement: -267_500, ledger: 0, waiting: -267_500 });
    const r = await s.resolve("2031-05-10", payment(s.loan.id, null));
    expect(r.outcome).toBe("created");
    const v = await getTransaction(db, s.ctx, r.transactionId!);
    expect(v.transaction).toMatchObject({ kind: "repayment", commitmentId: s.loan.id, amount: 130_000, principal: null, interest: null, fees: null, date: "2031-05-10" });
    expect(v.allocations).toEqual([]);
    // one confirmed settlement on the account, on the statement's day, reconciled with the line
    expect(v.settlements.map((x) => [x.accountId, x.amount, x.status, x.date])).toEqual([[s.bank.id, 130_000, "confirmed", "2031-05-10"]]);
    const [line] = await db.select().from(statementLines).where(and(eq(statementLines.ownerId, s.ctx.ownerId), eq(statementLines.transactionId, r.transactionId!)));
    expect(line).toMatchObject({ state: "applied", outcome: "created", settlementId: v.settlements[0]!.id });
    // the same movement, now in the ledger instead of waiting — once
    expect(await s.cash()).toEqual({ statement: -267_500, ledger: -130_000, waiting: -137_500 });
    // the loan: the payment is listed, its split unknown; the outstanding is the declaration, flagged an upper bound
    const loan = await s.loanOf();
    expect(loan.unallocated.map((u) => [u.transactionId, u.date, u.amount])).toEqual([[r.transactionId, "2031-05-10", 130_000]]);
    expect(loan.repayments).toEqual([]);
    expect(loan.outstanding).toMatchObject({ amount: 4_300_000, basis: "declared", after: 0, unallocated: { count: 1, amount: 130_000 } });
    expect((await s.loanOf(s.other.id)).unallocated).toEqual([]);
    // the month: paid, in neither « principal repaid » nor « interest paid » — and never an expense
    const fin = await financesView(db, s.ctx, may, today);
    expect(fin.repayments).toEqual({ principal: 0, interest: 0, recorded: 0, pendingDebits: 1, unallocated: { count: 1, amount: 130_000 } });
    const ov = await overview(db, s.ctx, may, today, DEFAULT_DASHBOARD);
    expect(ov.kpis.find((k) => k.key === "net")!.value).toBe(0);
  });

  it("a payment made before a declaration is contained in it; a later declaration absorbs the earlier payments", async () => {
    const s = await world();
    await s.resolve("2031-04-10", payment(s.loan.id, null));
    // April's payment is inside the declaration of 30 April: the outstanding is not flagged for it
    expect((await s.loanOf()).outstanding).toMatchObject({ amount: 4_300_000, basis: "declared" });
    expect((await s.loanOf()).outstanding.unallocated).toBeUndefined();
    await s.resolve("2031-05-10", payment(s.loan.id, null));
    expect((await s.loanOf()).outstanding.unallocated).toEqual({ count: 1, amount: 130_000 });
    await recordCommitmentBalance(db, s.ctx, s.loan.id, { date: "2031-05-31", amount: 4_189_500, kind: "statement", reason: "Relevé de mai", source: "Relevé" }, today);
    const loan = await s.loanOf();
    expect(loan.outstanding).toMatchObject({ amount: 4_189_500, basis: "declared", after: 0 });
    expect(loan.outstanding.unallocated).toBeUndefined();
    // both payments stay listed, still without their split
    expect(loan.unallocated).toHaveLength(2);
  });

  it("the split is completed on the same operation: no other cash movement, and it must equal the payment", async () => {
    const s = await world();
    const r = await s.resolve("2031-05-10", payment(s.loan.id, null));
    const before = await getTransaction(db, s.ctx, r.transactionId!);
    const complete = (parts: { principal: number; interest: number; fees: number }, revision = before.transaction.revision) => completeRepaymentAllocation(db, s.ctx, r.transactionId!, revision, parts, today);
    await expect(complete({ principal: 100_000, interest: 18_500, fees: 500 })).rejects.toMatchObject({ code: "invalid", fields: ["components"] });
    await expect(complete({ principal: 111_000, interest: 18_500, fees: 500 }, before.transaction.revision + 7)).rejects.toMatchObject({ code: "stale" });
    const after = await complete({ principal: 111_000, interest: 18_500, fees: 500 });
    expect(after.transaction).toMatchObject({ id: r.transactionId, amount: 130_000, principal: 111_000, interest: 18_500, fees: 500, date: "2031-05-10" });
    // the very same settlement, still reconciled with the very same line
    expect(after.settlements.map((x) => x.id)).toEqual(before.settlements.map((x) => x.id));
    expect(await db.select({ id: transactionSettlements.id }).from(transactionSettlements).where(eq(transactionSettlements.ownerId, s.ctx.ownerId))).toHaveLength(1);
    expect(await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(1);
    expect(await s.cash()).toEqual({ statement: -267_500, ledger: -130_000, waiting: -137_500 });
    const loan = await s.loanOf();
    expect(loan.unallocated).toEqual([]);
    expect(loan.repayments.map((x) => [x.principal, x.interest, x.fees])).toEqual([[111_000, 18_500, 500]]);
    expect(loan.outstanding).toMatchObject({ amount: 4_300_000 - 111_000, after: 1 });
    expect(loan.outstanding.unallocated).toBeUndefined();
    expect((await financesView(db, s.ctx, may, today)).repayments).toMatchObject({ principal: 111_000, interest: 19_000, recorded: 1, unallocated: { count: 0, amount: 0 } });
    // a split already known is never « completed » again
    await expect(complete({ principal: 111_000, interest: 18_500, fees: 500 }, after.transaction.revision)).rejects.toMatchObject({ code: "forbidden-state" });
  });

  it("only a loan's bank debit, said explicitly: a split and « unknown » together, a credit, or a personal debt are refused", async () => {
    const s = await world();
    await expect(s.resolve("2031-05-10", { ...payment(s.loan.id, { principal: 111_000, interest: 18_500, fees: 500 }), allocationUnknown: true } as Decision)).rejects.toMatchObject({ code: "invalid" });
    await expect(s.resolve("2031-05-10", { ...payment(s.loan.id, null), commitmentId: null } as Decision)).rejects.toMatchObject({ code: "invalid" });
    await expect(s.resolve("2031-05-10", { action: "create", kind: "expense", categoryId: null, merchantName: null, merchantId: null, counterAccountId: null, allocationUnknown: true } as Decision)).rejects.toMatchObject({ code: "invalid" });
    // a personal debt has no interest to separate: its repayment is all principal, never « unknown »
    const debt = await createEntry(db, s.ctx, { draft: { ...emptyDraft("debt_in", "2031-05-02", "cash"), accountId: s.bank.id, amount: "500", counterparty: "Camille" } as EntryDraft, merchantName: null }, today);
    await expect(createEntry(db, s.ctx, { draft: { ...emptyDraft("debt_pay", "2031-05-20", "cash"), accountId: s.bank.id, amount: "100", commitmentId: debt.transaction.transaction.commitmentId, allocationUnknown: true } as EntryDraft, merchantName: null }, today)).resolves.toMatchObject({ transaction: { transaction: { principal: 10_000, interest: 0, fees: 0 } } });
    expect(await pendingLineList(db, s.ctx)).toHaveLength(3);
  });

  it("the month can be closed with the unknown split acknowledged; a line nobody identified still blocks", async () => {
    const s = await world();
    const steps = async () => (await closingView(db, s.ctx, "2031-05", today)).steps;
    const step = (list: Awaited<ReturnType<typeof steps>>, key: string) => list.find((x) => x.key === key)!;
    // two lines of May wait: the loan payment and an unidentified debit
    expect(step(await steps(), "recon")).toMatchObject({ state: "block", blocks: ["unresolved-lines"] });
    await s.resolve("2031-05-10", payment(s.loan.id, null));
    // the payment is identified now — the unidentified debit alone still blocks
    expect(step(await steps(), "recon")).toMatchObject({ state: "block", blocks: ["unresolved-lines"] });
    await s.resolve("2031-05-22", { action: "ignore" });
    const after = await steps();
    expect(step(after, "recon").blocks).toEqual([]);
    const w = step(after, "commitments").warnings.find((x) => x.kind === "repayment-unallocated")!;
    expect(w).toMatchObject({ names: ["Prêt travaux"], count: 1, amount: 130_000 });
    expect(step(after, "commitments").state).toBe("warn");
    expect(step(after, "confirm").blocks).not.toContain("blocking-steps");
  });

  it("undoing the import removes the payment with it", async () => {
    const s = await world();
    await s.resolve("2031-05-10", payment(s.loan.id, null));
    expect((await rollbackPreview(db, s.ctx, s.batch)).items.some((i) => i.conflicts.length > 0)).toBe(false);
    await rollbackImport(db, s.ctx, s.batch, (await importDetail(db, s.ctx, s.batch)).batch.revision, []);
    expect(await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(0);
    expect((await s.loanOf()).unallocated).toEqual([]);
  });
});
