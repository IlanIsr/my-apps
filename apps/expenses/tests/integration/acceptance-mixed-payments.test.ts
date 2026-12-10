/**
 * Phase 12.7 — P-5: one purchase, one receipt, paid partly in cash and partly by card; and a purchase another person
 * paid for. The total is kept; each part moves its own money once; the envelope's cash to return is the card part only;
 * a card statement line meets the card part; a purchase paid by someone else stays in consumption, leaves personal
 * spending and its cash to return. Invented data.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { statementLines, transactions } from "@/db/fin";
import { totals } from "@/domain/accounting";
import { draftFromTransaction, emptyDraft, type EntryDraft } from "@/domain/entry";
import type { Decision } from "@/domain/imports/impact";
import { createAccount, createCard } from "@/server/accounts";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { createEnvelope, envelopeMonthView, pendingReturns } from "@/server/envelopes";
import { applyImport, canReconcileWithStatement, createDraft, draftView, importDetail, manualCandidates, mergeIntoPurchase, previewImport, rollbackImport, updateDraft } from "@/server/imports";
import { createMerchant, createStore } from "@/server/merchants";
import { createProduct } from "@/server/products";
import { changeReceiptPayment, convertReceipt, getReceipt, saveReceipt } from "@/server/receipts";
import { getTransaction, postingsForRange } from "@/server/transactions";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2031-06-20";
const CARD_HEAD = "תאריך עסקה,שם בית העסק,קטגוריה,סכום חיוב,תאריך חיוב";

async function world() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const groceries = (await activeCategories(db, ctx)).find((c) => c.defaultKey === "groceries")!.id;
  const bank = await createAccount(db, ctx, { name: "Compte", type: "bank" }, today);
  const wallet = await createAccount(db, ctx, { name: "Portefeuille", type: "cash" }, today);
  const { card } = await createCard(db, ctx, { accountId: bank.id, name: "Carte", last4: "0000", config: { debitType: "deferred", debitDay: 10 }, effectiveFrom: { mode: "custom", month: "2031-01" } }, today);
  const envelope = await createEnvelope(db, ctx, { name: "Marché", allocation: 100_000, categoryIds: [groceries], effectiveFrom: { mode: "custom", month: "2031-01" } }, today);
  const merchant = await createMerchant(db, ctx, { name: "Épicerie des Essais", kind: "supermarket" });
  const store = await createStore(db, ctx, { merchantId: merchant.id, name: "Centre", address: "3 rue Fictive" });
  const rice = await createProduct(db, ctx, { name: "Riz 1 kg", contentMilli: 1000, contentUnit: "kg", barcodes: [], defaultCategoryId: groceries });
  // a receipt of 120.00: 100.00 in cash, the rest by card
  const receipt = (over: Record<string, unknown> = {}) =>
    saveReceipt(
      db,
      ctx,
      { kind: "personal", storeId: store.id, date: "2031-05-12", defaultCategoryId: groceries, payment: `card:${card.id}`, envelopeId: envelope.id, lines: [{ productId: rice.id, label: "Riz", quantityMilli: 10_000, unitPrice: 1_200 }], finalize: true, ...over } as Parameters<typeof saveReceipt>[2],
      today,
    );
  const purchase = async () => (await db.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.kind, "expense"))))[0]!;
  const cash = async (accountId: string) =>
    (await postingsForRange(db, ctx, "2031-05-01", "2031-06-30")).postings.filter((p) => p.measure === "account_cash" && p.accountId === accountId).map((p) => [p.date, p.amount, p.certainty]);
  return { ctx, groceries, bank, wallet, card, envelope, store, receipt, purchase, cash };
}

describe("P-5 — a purchase paid partly in cash, partly by card", () => {
  it("a part paid in cash, set afterwards on a receipt paid by card: the same purchase, two parts", async () => {
    const s = await world();
    const saved = await s.receipt();
    await changeReceiptPayment(db, s.ctx, saved.id, saved.revision, { payment: `card:${s.card.id}`, otherPart: { payment: "cash", amount: 10_000 } }, today);
    expect(await s.cash(s.wallet.id)).toEqual([["2031-05-12", -10_000, "confirmed"]]);
    expect(await s.cash(s.bank.id)).toEqual([["2031-06-10", -2_000, "expected"]]);
    expect((await envelopeMonthView(db, s.ctx, "2031-05", today)).envelopes[0]).toMatchObject({ spent: 12_000, toReturn: 2_000 });
  });

  it("one purchase of the whole total; the cash part leaves the wallet that day, the card part waits for the card's debit", async () => {
    const s = await world();
    await s.receipt({ otherPart: { payment: "cash", amount: 10_000 } });
    const t = await s.purchase();
    expect(t).toMatchObject({ amount: 12_000, method: "card", cardId: s.card.id, envelopeId: s.envelope.id });
    expect(await s.cash(s.wallet.id)).toEqual([["2031-05-12", -10_000, "confirmed"]]);
    expect(await s.cash(s.bank.id)).toEqual([["2031-06-10", -2_000, "expected"]]);
    // the expense is the whole purchase, once
    const all = (await postingsForRange(db, s.ctx, "2031-05-01", "2031-06-30")).postings;
    expect(totals(all).grossExpense).toBe(12_000);
    // the envelope spent the whole purchase; only the card part goes back to the account
    const may = await envelopeMonthView(db, s.ctx, "2031-05", today);
    expect(may.envelopes[0]).toMatchObject({ toReturn: 2_000 });
    expect((await pendingReturns(db, s.ctx)).map((r) => r.amount)).toEqual([2_000]);
    // the receipt keeps its detail and says how it was paid; the edit form reads both parts back
    const r = await getReceipt(db, s.ctx, t.receiptId!);
    expect(r.receipt).toMatchObject({ otherPayment: "cash", otherAmount: 10_000 });
    const v = await getTransaction(db, s.ctx, t.id);
    const d = draftFromTransaction(
      { ...v.transaction, components: null, commitmentType: null, allocations: v.allocations, settlements: v.settlements.map((x) => ({ ...x, viaCardBill: !!x.viaCardBillId })) } as never,
      "edit",
      today,
    );
    expect(d?.otherPart).toEqual({ accountId: s.wallet.id, amount: "100,00" });
  });

  it("the card statement's line is the card part: matched to the purchase, the debit explained in full", async () => {
    const s = await world();
    await s.receipt({ otherPart: { payment: "cash", amount: 10_000 } });
    const id = await createDraft(db, s.ctx, { source: { kind: "card", cardId: s.card.id }, fileName: "carte.csv", bytes: new TextEncoder().encode(`${CARD_HEAD}\n12/05/2031,EPICERIE DES ESSAIS,מזון,20.00,10/06/2031\n`) }, today);
    const v = await draftView(db, s.ctx, id);
    const b = await updateDraft(db, s.ctx, id, v.batch.revision, { period: { from: "2031-05-01", to: "2031-05-31" } });
    const p = await previewImport(db, s.ctx, id, today);
    const line = p.lines[0]!;
    expect(line.candidates.map((c) => c.transactionId)).toEqual([(await s.purchase()).id]);
    await applyImport(db, s.ctx, id, { token: p.token, expectedRevision: b.revision, decisions: [{ row: line.line.row, decision: { action: "match", transactionId: line.candidates[0]!.transactionId, settlementId: line.candidates[0]!.settlementId } as Decision }] }, today);
    const t = await getTransaction(db, s.ctx, (await s.purchase()).id);
    // the card part is paid through the card's debit; the cash part is untouched
    expect(t.settlements.map((x) => [x.amount, x.accountId === s.wallet.id ? "wallet" : x.viaCardBillId ? "bill" : "bank"]).sort()).toEqual([
      [10_000, "wallet"],
      [2_000, "bill"],
    ]);
  });

  it("paid entirely by card again: one settlement, the whole purchase to return; a part as large as the total is refused", async () => {
    const s = await world();
    const saved = await s.receipt({ otherPart: { payment: "cash", amount: 10_000 } });
    const r = await getReceipt(db, s.ctx, saved.id);
    await saveReceipt(db, s.ctx, { ...(await editable(r)), otherPart: null }, today, { id: r.receipt.id, expectedRevision: r.receipt.revision });
    const t = await getTransaction(db, s.ctx, (await s.purchase()).id);
    expect(t.settlements.map((x) => x.amount)).toEqual([12_000]);
    expect((await envelopeMonthView(db, s.ctx, "2031-05", today)).envelopes[0]).toMatchObject({ toReturn: 12_000 });
    const again = await getReceipt(db, s.ctx, saved.id);
    await expect(saveReceipt(db, s.ctx, { ...(await editable(again)), otherPart: { payment: "cash", amount: 12_000 } }, today, { id: again.receipt.id, expectedRevision: again.receipt.revision })).rejects.toBeTruthy();
    // a cash purchase cannot have « a part paid in cash »
    await expect(createEntry(db, s.ctx, { draft: { ...emptyDraft("expense", "2031-05-14", "cash"), amount: "50", categoryId: s.groceries, otherPart: { accountId: s.wallet.id, amount: "10" } } as EntryDraft, merchantName: null }, today)).rejects.toBeTruthy();
  });

  it("paid in cash after all: the purchase leaves the card — nothing more to return, the wallet pays it that day", async () => {
    const s = await world();
    const saved = await s.receipt();
    const before = await getReceipt(db, s.ctx, saved.id);
    await changeReceiptPayment(db, s.ctx, saved.id, saved.revision, { payment: "cash", otherPart: null }, today);
    // only the payment changed: the same lines, the same purchase
    const after = await getReceipt(db, s.ctx, saved.id);
    expect(after.items.map((i) => [i.productId, i.quantityMilli, i.unitPrice, i.paid])).toEqual(before.items.map((i) => [i.productId, i.quantityMilli, i.unitPrice, i.paid]));
    expect(after.transaction?.id).toBe(before.transaction?.id);
    const t = await s.purchase();
    expect(t).toMatchObject({ amount: 12_000, method: "cash", cardId: null, receiptId: saved.id });
    expect(await s.cash(s.wallet.id)).toEqual([["2031-05-12", -12_000, "confirmed"]]);
    expect(await s.cash(s.bank.id)).toEqual([]);
    expect((await envelopeMonthView(db, s.ctx, "2031-05", today)).envelopes[0]).toMatchObject({ spent: 12_000, toReturn: 0 });
  });
});

describe("P-5 — a purchase another person paid for", () => {
  it("stays in consumption with its receipt and products; leaves personal spending, the envelope's cash to return and every account", async () => {
    const s = await world();
    const saved = await s.receipt();
    const r = await getReceipt(db, s.ctx, saved.id);
    await convertReceipt(db, s.ctx, r.receipt.id, r.receipt.revision, "third_party", { transaction: "keep", payer: "Une voisine", resolutions: { envelope: "clear" } }, today);
    const t = await s.purchase();
    expect(t).toMatchObject({ amount: 12_000, funding: "third_party", receiptId: saved.id, envelopeId: null, receiptKind: "third_party" });
    const all = (await postingsForRange(db, s.ctx, "2031-05-01", "2031-06-30")).postings;
    expect(totals(all).grossExpense).toBe(0);
    expect(all.filter((p) => p.measure === "account_cash")).toEqual([]);
    expect(await pendingReturns(db, s.ctx)).toEqual([]);
    expect((await getReceipt(db, s.ctx, saved.id)).receipt).toMatchObject({ kind: "third_party" });
  });
});

/** The stored receipt as an input to save it again unchanged. */
async function editable(r: Awaited<ReturnType<typeof getReceipt>>) {
  return {
    kind: r.receipt.kind,
    storeId: r.receipt.storeId,
    date: r.receipt.date,
    defaultCategoryId: r.receipt.defaultCategoryId,
    payment: r.receipt.payment,
    otherPart: r.receipt.otherPayment ? { payment: r.receipt.otherPayment as "cash" | "cibus", amount: r.receipt.otherAmount! } : null,
    envelopeId: r.transaction?.envelopeId ?? null,
    lines: r.items.map((i) => ({ productId: i.productId, label: i.label, quantityMilli: i.quantityMilli, unitPrice: i.unitPrice })),
    finalize: true,
  } as Parameters<typeof saveReceipt>[2];
}

describe("P-5 — the card's line of a mixed purchase, first taken as a purchase of its own", () => {
  it("moves onto the receipt's card part: one purchase, the debit explained in full, the redundant purchase gone; undoing the card import unlinks, never deletes the receipt's purchase", async () => {
    const s = await world();
    // the card's statement came first: its 20.00 line became a purchase of its own
    const id = await createDraft(db, s.ctx, { source: { kind: "card", cardId: s.card.id }, fileName: "carte.csv", bytes: new TextEncoder().encode(`${CARD_HEAD}\n12/05/2031,EPICERIE DES ESSAIS,מזון,20.00,10/06/2031\n`) }, today);
    const v = await draftView(db, s.ctx, id);
    const b = await updateDraft(db, s.ctx, id, v.batch.revision, { period: { from: "2031-05-01", to: "2031-05-31" } });
    const p = await previewImport(db, s.ctx, id, today);
    await applyImport(db, s.ctx, id, { token: p.token, expectedRevision: b.revision, decisions: [{ row: p.lines[0]!.line.row, decision: { action: "create", kind: "purchase", categoryId: s.groceries, merchantName: "Épicerie des Essais", merchantId: null, counterAccountId: null } }] }, today);
    // then the receipt, paid 100.00 in cash and the rest by card
    const saved = await s.receipt({ otherPart: { payment: "cash", amount: 10_000 } });
    const expenses = async () => (await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "expense")))).map((t) => t.amount).sort((a, c) => a - c);
    expect(await expenses()).toEqual([2_000, 12_000]);
    const [line] = await db.select().from(statementLines).where(and(eq(statementLines.ownerId, s.ctx.ownerId), eq(statementLines.state, "applied")));
    // the statement's purchase carries the previous application's import key (provenance)
    await db.update(transactions).set({ legacyImportKey: "cle-ancienne-appli-001" }).where(eq(transactions.id, line!.transactionId!));
    const into = (await getReceipt(db, s.ctx, saved.id)).transaction!;
    await mergeIntoPurchase(db, s.ctx, { lineId: line!.id, into: into.id, expectedRevision: into.revision });
    expect(await expenses()).toEqual([12_000]);
    // the provenance follows the payment it identified
    expect((await db.select().from(transactions).where(eq(transactions.id, into.id)))[0]!.legacyImportKey).toBe("cle-ancienne-appli-001");
    const t = await getTransaction(db, s.ctx, into.id);
    expect(t.settlements.map((x) => [x.amount, x.accountId === s.wallet.id ? "wallet" : x.viaCardBillId ? "bill" : "bank"]).sort()).toEqual([
      [10_000, "wallet"],
      [2_000, "bill"],
    ]);
    const all = (await postingsForRange(db, s.ctx, "2031-05-01", "2031-06-30")).postings;
    expect(totals(all).grossExpense).toBe(12_000);
    // a second merge is refused (nothing redundant left)
    await expect(mergeIntoPurchase(db, s.ctx, { lineId: line!.id, into: into.id, expectedRevision: t.transaction.revision })).rejects.toMatchObject({ code: "forbidden-state" });
    // undoing the card import: the receipt's purchase stays, back to waiting for the card's debit
    await rollbackImport(db, s.ctx, id, (await importDetail(db, s.ctx, id)).batch.revision, []);
    expect(await expenses()).toEqual([12_000]);
    const after = await getTransaction(db, s.ctx, into.id);
    expect(after.settlements.map((x) => [x.amount, x.viaCardBillId ? "bill" : x.accountId === s.wallet.id ? "wallet" : "bank", x.status]).sort()).toEqual([
      [10_000, "wallet", "confirmed"],
      [2_000, "bank", "expected"],
    ]);
  });

  it("is refused when the line is not that purchase's card part", async () => {
    const s = await world();
    const id = await createDraft(db, s.ctx, { source: { kind: "card", cardId: s.card.id }, fileName: "carte.csv", bytes: new TextEncoder().encode(`${CARD_HEAD}\n12/05/2031,EPICERIE DES ESSAIS,מזון,25.00,10/06/2031\n`) }, today);
    const v = await draftView(db, s.ctx, id);
    const b = await updateDraft(db, s.ctx, id, v.batch.revision, { period: { from: "2031-05-01", to: "2031-05-31" } });
    const p = await previewImport(db, s.ctx, id, today);
    await applyImport(db, s.ctx, id, { token: p.token, expectedRevision: b.revision, decisions: [{ row: p.lines[0]!.line.row, decision: { action: "create", kind: "purchase", categoryId: s.groceries, merchantName: "Épicerie des Essais", merchantId: null, counterAccountId: null } }] }, today);
    const saved = await s.receipt({ otherPart: { payment: "cash", amount: 10_000 } });
    const [line] = await db.select().from(statementLines).where(and(eq(statementLines.ownerId, s.ctx.ownerId), eq(statementLines.state, "applied")));
    const into = (await getReceipt(db, s.ctx, saved.id)).transaction!;
    await expect(mergeIntoPurchase(db, s.ctx, { lineId: line!.id, into: into.id, expectedRevision: into.revision })).rejects.toMatchObject({ code: "forbidden-state", detail: "not-its-card-part" });
  });
});

describe("QA-FINAL-02 — reconciliation is offered where a personal movement exists", () => {
  it("paid by card: offered until reconciled; paid by another person: never — and the matching refuses it too", async () => {
    const s = await world();
    const saved = await s.receipt();
    const card = await getTransaction(db, s.ctx, (await s.purchase()).id);
    expect(await canReconcileWithStatement(db, s.ctx, card)).toBe(true);
    // the same purchase converted: paid by another person, no personal movement
    const r = await getReceipt(db, s.ctx, saved.id);
    await convertReceipt(db, s.ctx, r.receipt.id, r.receipt.revision, "third_party", { transaction: "keep", payer: "Une voisine", resolutions: { envelope: "clear" } }, today);
    const third = await getTransaction(db, s.ctx, card.transaction.id);
    expect(await canReconcileWithStatement(db, s.ctx, third)).toBe(false);
    // a card line of the very same amount and day: no candidate, and a manual match is refused
    const id = await createDraft(db, s.ctx, { source: { kind: "card", cardId: s.card.id }, fileName: "carte.csv", bytes: new TextEncoder().encode(`${CARD_HEAD}\n12/05/2031,EPICERIE DES ESSAIS,מזון,120.00,10/06/2031\n`) }, today);
    const v = await draftView(db, s.ctx, id);
    await updateDraft(db, s.ctx, id, v.batch.revision, { period: { from: "2031-05-01", to: "2031-05-31" } });
    const p = await previewImport(db, s.ctx, id, today);
    expect(p.lines[0]!.candidates).toEqual([]);
    expect((await manualCandidates(db, s.ctx, id, p.lines[0]!.line.row, today)).map((c) => c.transactionId)).not.toContain(card.transaction.id);
  });

  it("a mixed payment: its card part stays reconcilable; a cash purchase is not", async () => {
    const s = await world();
    await s.receipt({ otherPart: { payment: "cash", amount: 10_000 } });
    expect(await canReconcileWithStatement(db, s.ctx, await getTransaction(db, s.ctx, (await s.purchase()).id))).toBe(true);
    const cash = await createEntry(db, s.ctx, { draft: { ...emptyDraft("expense", "2031-05-14", "cash"), amount: "50", categoryId: s.groceries } as EntryDraft, merchantName: null }, today);
    expect(await canReconcileWithStatement(db, s.ctx, await getTransaction(db, s.ctx, cash.transaction.transaction.id))).toBe(false);
  });
});
