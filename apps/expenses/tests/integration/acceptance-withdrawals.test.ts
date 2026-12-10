/**
 * Phase 12.7 — D-047: cash withdrawn with a card, from its statement line to the bank debit.
 * A transfer to the wallet, never consumption: the wallet receives the cash on the withdrawal's day, the bank account
 * moves once — on the card debit's day, carried by that debit — and the debit is explained in full. Both orders
 * (card statement first, or the bank debit first and the pending line resolved later), re-import and undo.
 * No wallet balance is ever established by a withdrawal. Invented statements.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { statementLines, transactions } from "@/db/fin";
import { totals } from "@/domain/accounting";
import type { Decision } from "@/domain/imports/impact";
import { proposedDecision } from "@/domain/imports/impact";
import { createAccount, createCard } from "@/server/accounts";
import { accountBalances } from "@/server/balances";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import type { Ctx, FinDb } from "@/server/core";
import { applyImport, createDraft, draftView, importDetail, pendingLineList, pendingLineView, previewImport, resolvePendingLine, rollbackImport, updateDraft } from "@/server/imports";
import { qualityItems } from "@/server/quality";
import { getTransaction, postingsForRange } from "@/server/transactions";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2031-06-20";
const enc = (s: string) => new TextEncoder().encode(s);
const CARD_HEAD = "תאריך עסקה,שם בית העסק,קטגוריה,סכום חיוב,תאריך חיוב";
const BANK_HEAD = "תאריך,תאריך ערך,תיאור,אסמכתא,חובה,זכות";
// a withdrawal debited three days later on its own, and a purchase on the monthly debit
const CARD = `${CARD_HEAD}\n04/05/2031,GUICHET DU CENTRE,x,600.00,07/05/2031\n05/05/2031,BISTROT DES QUAIS,מסעדות,45.00,10/06/2031\n`;
const BANK = `${BANK_HEAD}\n07/05/2031,07/05/2031,ישראכרט,7001,600.00,\n`;

async function world() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cat = (await activeCategories(db, ctx)).find((c) => c.defaultKey === "restaurant")!.id;
  const bank = await createAccount(db, ctx, { name: "Compte", type: "bank" }, today);
  const wallet = await createAccount(db, ctx, { name: "Portefeuille", type: "cash" }, today);
  const { card } = await createCard(db, ctx, { accountId: bank.id, name: "Carte", last4: "0000", config: { debitType: "deferred", debitDay: 10 }, effectiveFrom: { mode: "custom", month: "2031-01" } }, today);
  const withdraw: Decision = { action: "create", kind: "transfer", categoryId: null, merchantName: null, merchantId: null, counterAccountId: wallet.id };
  const purchase: Decision = { action: "create", kind: "purchase", categoryId: cat, merchantName: "Bistrot des Quais", merchantId: null, counterAccountId: null };
  const importFile = async (source: { kind: "bank"; accountId: string } | { kind: "card"; cardId: string }, text: string, decide: Record<number, Decision> = {}) => {
    const id = await createDraft(db, ctx, { source, fileName: "releve.csv", bytes: enc(text) }, today);
    const v = await draftView(db, ctx, id);
    const b = await updateDraft(db, ctx, id, v.batch.revision, { period: { from: v.guess.from!, to: v.guess.to! } });
    const p = await previewImport(db, ctx, id, today);
    const decisions = p.lines.filter((l) => l.status !== "already").flatMap((l) => {
      const d = decide[l.line.row] ?? proposedDecision(l) ?? (l.candidates[0] && l.kind === "card_bill" ? ({ action: "bill", transactionId: l.candidates[0].transactionId, settlementId: l.candidates[0].settlementId! } as Decision) : null);
      return d ? [{ row: l.line.row, decision: d }] : [];
    });
    await applyImport(db, ctx, id, { token: p.token, expectedRevision: b.revision, decisions }, today);
    return { id, preview: p };
  };
  const state = async () => {
    const all = (await postingsForRange(db, ctx, "2031-05-01", "2031-06-30")).postings;
    const cash = (accountId: string, certainty: string): [string | null, number][] => all.filter((p) => p.measure === "account_cash" && p.accountId === accountId && p.certainty === certainty).map((p) => [p.date, p.amount]);
    return { t: totals(all), wallet: cash(wallet.id, "confirmed"), bankConfirmed: cash(bank.id, "confirmed"), bankExpected: cash(bank.id, "expected"), residuals: (await qualityItems(db, ctx, today)).filter((i) => i.kind === "card-bill-residual").map((i) => i.amount) };
  };
  return { ctx, bank, wallet, card, withdraw, purchase, importFile, state };
}

describe("D-047 — cash withdrawn with a card", () => {
  it("card statement first: a transfer to the wallet; then the bank debit confirms it — one bank movement, no expense", async () => {
    const s = await world();
    await s.importFile({ kind: "card", cardId: s.card.id }, CARD, { 1: s.withdraw, 2: s.purchase });
    const [w] = await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "transfer")));
    expect(w).toMatchObject({ amount: 60_000, date: "2031-05-04", accountId: s.bank.id, counterAccountId: s.wallet.id, cardId: s.card.id, method: "card" });
    let st = await s.state();
    // the wallet has the cash since the withdrawal; the account expects the card's debits; only the meal is an expense
    expect(st.wallet).toEqual([["2031-05-04", 60_000]]);
    expect(st.bankConfirmed).toEqual([]);
    expect(st.bankExpected.map(([, a]) => a).sort((a, b) => a - b)).toEqual([-60_000, -4_500]);
    expect([st.t.grossExpense, st.t.netExpense]).toEqual([4_500, 4_500]);
    await s.importFile({ kind: "bank", accountId: s.bank.id }, BANK);
    st = await s.state();
    expect(st.bankConfirmed).toEqual([["2031-05-07", -60_000]]);
    expect(st.wallet).toEqual([["2031-05-04", 60_000]]);
    expect(st.residuals).toEqual([]);
    expect([st.t.grossExpense, st.t.netExpense]).toEqual([4_500, 4_500]);
    // the withdrawal's out leg is paid through that debit, on its day
    const v = await getTransaction(db, s.ctx, w!.id);
    expect(v.settlements.find((x) => x.viaCardBillId)).toMatchObject({ amount: 60_000, status: "confirmed", date: "2031-05-07" });
    // no wallet balance is established by a withdrawal: nothing was ever declared for it
    const wallet = (await accountBalances(db, s.ctx, today)).find((b) => b.accountId === s.wallet.id)!;
    expect(wallet.declared).toBeNull();
    expect(wallet.estimate.estimated).toBeNull();
  });

  it("the bank debit first, the card line left waiting: resolved later on its own, the debit is then explained in full", async () => {
    const s = await world();
    await s.importFile({ kind: "bank", accountId: s.bank.id }, BANK, { 1: { action: "bill-new", cardId: s.card.id, attach: [] } });
    await s.importFile({ kind: "card", cardId: s.card.id }, CARD, { 1: { action: "later" }, 2: s.purchase });
    let st = await s.state();
    expect(st.bankConfirmed).toEqual([["2031-05-07", -60_000]]);
    expect(st.wallet).toEqual([]);
    expect(st.residuals).toEqual([60_000]);
    const [line] = await pendingLineList(db, s.ctx);
    const view = await pendingLineView(db, s.ctx, line!.id, today);
    // the screen offers the transfer, with the wallet as its destination
    expect(view.kinds).toEqual(["purchase", "transfer"]);
    expect(view.accounts.map((a) => a.id)).toContain(s.wallet.id);
    const r = await resolvePendingLine(db, s.ctx, line!.id, { token: view.token, decision: s.withdraw }, today);
    expect(r.outcome).toBe("created");
    st = await s.state();
    expect(st.bankConfirmed).toEqual([["2031-05-07", -60_000]]);
    expect(st.wallet).toEqual([["2031-05-04", 60_000]]);
    expect(st.residuals).toEqual([]);
    expect(await pendingLineList(db, s.ctx)).toEqual([]);
    expect(await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "expense")))).toHaveLength(1);
  });

  it("the same statement again changes nothing; undoing the card import removes the withdrawal and leaves the debit unexplained", async () => {
    const s = await world();
    const first = await s.importFile({ kind: "card", cardId: s.card.id }, CARD, { 1: s.withdraw, 2: s.purchase });
    const again = await s.importFile({ kind: "card", cardId: s.card.id }, CARD);
    expect(again.preview.lines.map((l) => l.status)).toEqual(["already", "already"]);
    expect(await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "transfer")))).toHaveLength(1);
    await rollbackImport(db, s.ctx, again.id, (await importDetail(db, s.ctx, again.id)).batch.revision, []);
    await rollbackImport(db, s.ctx, first.id, (await importDetail(db, s.ctx, first.id)).batch.revision, []);
    expect(await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "transfer")))).toHaveLength(0);
    // the bank debit then stands alone: confirmed, and unexplained until the statement comes back
    await s.importFile({ kind: "bank", accountId: s.bank.id }, BANK, { 1: { action: "bill-new", cardId: s.card.id, attach: [] } });
    const st = await s.state();
    expect(st.wallet).toEqual([]);
    expect(st.bankConfirmed).toEqual([["2031-05-07", -60_000]]);
    expect(st.residuals).toEqual([60_000]);
    expect(await db.select({ id: statementLines.id }).from(statementLines).where(and(eq(statementLines.ownerId, s.ctx.ownerId), eq(statementLines.state, "applied"), eq(statementLines.sourceKey, `card:${s.card.id}`)))).toHaveLength(0);
  });

  it("a transfer on a card line needs another account of the user; a card credit is never a withdrawal", async () => {
    const s = await world();
    await expect(s.importFile({ kind: "card", cardId: s.card.id }, CARD, { 1: { ...s.withdraw, counterAccountId: s.bank.id } as Decision, 2: s.purchase })).rejects.toMatchObject({ row: 1 });
    await expect(s.importFile({ kind: "card", cardId: s.card.id }, `${CARD_HEAD}\n04/05/2031,REMISE,x,-20.00,10/06/2031\n`, { 1: s.withdraw })).rejects.toMatchObject({ row: 1 });
  });
});
