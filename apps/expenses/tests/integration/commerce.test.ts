/**
 * Phase 6 services (PGlite, real migrations): receipts in three kinds and
 * drafts, atomic finalisation, duplicate submission and duplicate
 * transactions, external isolation (service and database), type conversion
 * with explicit decisions, frozen categories, product merges, owner isolation.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { auditLog, dismissedDuplicates, personalReceiptItemsView, priceObservationsView, productBarcodes, receiptItems, receipts, transactionAllocations, transactions } from "@/db/fin";
import { emptyDraft } from "@/domain/entry";
import { createAccount, createCard } from "@/server/accounts";
import { budgetMonth } from "@/server/budgets";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { type Ctx, type FinDb, ServiceError } from "@/server/core";
import { createEntry } from "@/server/entry";
import { createMerchant, createStore } from "@/server/merchants";
import { createProduct, dismissProductPair, listLabels, matchProducts, mergeProducts, productDuplicateSuggestions, setLabelDisabled, updateProduct } from "@/server/products";
import { updatePreferences } from "@/server/preferences";
import { type ReceiptInput, ReceiptRejected, conversionImpact, convertReceipt, deleteReceipt, getReceipt, saveReceipt } from "@/server/receipts";
import { addToShopping, shoppingPlan } from "@/server/shopping";
import { deleteTransaction, getTransaction } from "@/server/transactions";
import { createEnvelope } from "@/server/envelopes";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-11-18";
const ctxOf = (ownerId: string): Ctx => ({ ownerId, origin: "user" });
const rejects = async (p: Promise<unknown>, code: string, detail?: string) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ServiceError);
  expect((e as ServiceError).code).toBe(code);
  if (detail) expect((e as ServiceError).detail).toContain(detail);
};

async function setup() {
  const ctx = ctxOf(newOwner());
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const cat = (key: string) => cats.find((c) => c.defaultKey === key)!.id;
  const bank = await createAccount(db, ctx, { name: "Leumi", type: "bank" });
  await createAccount(db, ctx, { name: "Portefeuille", type: "cash" });
  const { card: visa } = await createCard(db, ctx, { accountId: bank.id, name: "Visa", last4: "4821", config: { debitType: "immediate", debitDay: null }, effectiveFrom: { mode: "custom", month: "2026-01" } }, today);
  const merchant = await createMerchant(db, ctx, { name: "Rami Levy", kind: "supermarket" });
  const store = await createStore(db, ctx, { merchantId: merchant.id, name: "Talpiot", address: "Hauman 10" });
  const milk = await createProduct(db, ctx, { name: "Lait 1 L", contentMilli: 1000, contentUnit: "l", barcodes: ["7290000000011"] });
  const soap = await createProduct(db, ctx, { name: "Savon", defaultCategoryId: cat("health") });
  const receipt = (over: Partial<ReceiptInput> = {}): ReceiptInput => ({
    kind: "personal",
    storeId: store.id,
    date: "2026-11-10",
    defaultCategoryId: cat("groceries"),
    payment: `card:${visa.id}`,
    lines: [
      { productId: milk.id, label: "חלב 1 ליטר", quantityMilli: 2000, unitPrice: 600 },
      { productId: soap.id, label: "סבון", quantityMilli: 1000, unitPrice: 1290, discount: 290 },
    ],
    finalize: true,
    ...over,
  });
  const observations = async () =>
    (await db.select().from(priceObservationsView).where(eq(priceObservationsView.ownerId, ctx.ownerId)).orderBy(priceObservationsView.effectivePrice)).map((o) => ({
      product_id: o.productId,
      receipt_kind: o.receiptKind,
      effective_price: o.effectivePrice,
    }));
  return { ctx, cat, bank, visa, merchant, store, milk, soap, receipt, observations };
}

describe("drafts create nothing (spec §17.3)", () => {
  it("a draft without store keeps every line, creates no transaction and no price; its missing points are listed", async () => {
    const s = await setup();
    const r = await saveReceipt(db, s.ctx, s.receipt({ storeId: null, finalize: false, lines: [{ label: "?", quantityMilli: 1000, unitPrice: 500, uncertain: true }] }), today);
    expect(r).toMatchObject({ status: "draft", transactionId: null });
    const g = await getReceipt(db, s.ctx, r.id);
    expect(g.items).toHaveLength(1);
    expect(g.errors).toEqual(["store", "unidentified", "uncertain"]);
    expect(await s.observations()).toEqual([]);
    // the database refuses a transaction linked to a draft
    const t = await createEntry(db, s.ctx, { draft: { ...emptyDraft("expense", today, "cash"), amount: "5", categoryId: s.cat("groceries") }, merchantName: null }, today);
    await expect(db.update(transactions).set({ receiptId: r.id, receiptKind: "personal" }).where(eq(transactions.id, t.transaction.transaction.id))).rejects.toThrow();
  });
});

describe("finalising a personal receipt (atomic)", () => {
  it("one transaction, categories from the products (frozen), prices observed; the same submission twice is one receipt", async () => {
    const s = await setup();
    const key = crypto.randomUUID();
    const r = await saveReceipt(db, s.ctx, s.receipt({ clientKey: key }), today);
    const again = await saveReceipt(db, s.ctx, s.receipt({ clientKey: key }), today);
    expect(again.id).toBe(r.id);
    const txs = await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId));
    expect(txs.map((t) => [t.amount, t.receiptId, t.receiptKind, t.funding, t.storeId])).toEqual([[2200, r.id, "personal", "personal", s.store.id]]);
    const alloc = await db.select().from(transactionAllocations).where(eq(transactionAllocations.transactionId, txs[0]!.id));
    expect(alloc.map((a) => [a.categoryId, a.amount])).toEqual([
      [s.cat("groceries"), 1200],
      [s.cat("health"), 1000],
    ]);
    expect((await s.observations()).map((o) => [o.product_id === s.milk.id ? "milk" : "soap", o.effective_price])).toEqual([
      ["milk", 600],
      ["soap", 1000],
    ]);
    // a later change of the product's default never reclassifies this purchase
    await updateProduct(db, s.ctx, s.soap.id, s.soap.revision, { name: "Savon", defaultCategoryId: s.cat("groceries") });
    const after = await db.select().from(transactionAllocations).where(eq(transactionAllocations.transactionId, txs[0]!.id));
    expect(after.map((a) => a.categoryId)).toEqual([s.cat("groceries"), s.cat("health")]);
    const trail = await db.select().from(auditLog).where(and(eq(auditLog.ownerId, s.ctx.ownerId), eq(auditLog.entity, "receipt")));
    expect(trail.map((a) => a.action)).toEqual(["create-final"]);
  });

  it("cash: the expense is the rounded amount paid; the price observations keep the exact prices (D-012)", async () => {
    const s = await setup();
    const r = await saveReceipt(db, s.ctx, s.receipt({ payment: "cash", lines: [{ productId: s.milk.id, label: "Lait", quantityMilli: 3000, unitPrice: 597 }] }), today);
    const [t] = await db.select().from(transactions).where(eq(transactions.id, r.transactionId!));
    expect([t!.amount, t!.cashRounding]).toEqual([1790, -1]);
    expect((await s.observations()).map((o) => o.effective_price)).toEqual([597]);
  });

  it("a printed total that does not match is refused; an explicit adjustment line reconciles it; unidentified lines are created on request", async () => {
    const s = await setup();
    const lines: ReceiptInput["lines"] = [{ productId: s.milk.id, label: "Lait", quantityMilli: 1000, unitPrice: 600 }];
    const e = await saveReceipt(db, s.ctx, s.receipt({ declaredTotal: 610, lines }), today).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ReceiptRejected);
    expect((e as ReceiptRejected).errors).toEqual(["total"]);
    const ok = await saveReceipt(
      db,
      s.ctx,
      s.receipt({ declaredTotal: 1110, lines: [...lines, { kind: "adjustment", label: "Arrondi caisse", quantityMilli: 1000, unitPrice: 10 }, { label: "Pain", barcode: "7290000000028", createProduct: true, quantityMilli: 1000, unitPrice: 500 }] }),
      today,
    );
    expect(ok.created).toBe(1);
    // the new barcode and the printed label are learnt for the next receipts
    const [m] = await matchProducts(db, s.ctx, s.merchant.id, [{ barcode: null, label: "Pain" }]);
    expect(m?.by).toBe("label");
    expect(await db.select().from(productBarcodes).where(and(eq(productBarcodes.ownerId, s.ctx.ownerId), eq(productBarcodes.barcode, "7290000000028")))).toHaveLength(1);
  });

  it("an existing transaction of the same amount blocks a silent duplicate: link it or confirm a new one", async () => {
    const s = await setup();
    const existing = await createEntry(db, s.ctx, { draft: { ...emptyDraft("expense", "2026-11-11", `card:${s.visa.id}`), amount: "22", categoryId: s.cat("groceries") }, merchantName: null }, today);
    await rejects(saveReceipt(db, s.ctx, s.receipt(), today), "conflict", "possible-duplicate");
    const linked = await saveReceipt(db, s.ctx, s.receipt({ transaction: { mode: "link", transactionId: existing.transaction.transaction.id } }), today);
    expect(linked.transactionId).toBe(existing.transaction.transaction.id);
    expect(await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(1);
    // a receipt's transaction is deleted from the receipt, never from the register
    await rejects(deleteTransaction(db, s.ctx, existing.transaction.transaction.id), "forbidden-state", "receipt-linked");
  });
});

describe("external and third-party receipts (spec §17.1)", () => {
  it("external: prices only, the same weight; never a transaction — the database refuses one", async () => {
    const s = await setup();
    const r = await saveReceipt(db, s.ctx, s.receipt({ kind: "external", payment: null }), today);
    expect(r.transactionId).toBeNull();
    expect(await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(0);
    expect((await s.observations()).map((o) => o.receipt_kind)).toEqual(["external", "external"]);
    expect(await db.select().from(personalReceiptItemsView).where(eq(personalReceiptItemsView.ownerId, s.ctx.ownerId))).toHaveLength(0);
    const t = await createEntry(db, s.ctx, { draft: { ...emptyDraft("expense", today, "cash"), amount: "22", categoryId: s.cat("groceries") }, merchantName: null }, today);
    await expect(db.update(transactions).set({ receiptId: r.id, receiptKind: "personal" }).where(eq(transactions.id, t.transaction.transaction.id))).rejects.toThrow();
  });

  it("third party: consumption, no budget, no cash outflow", async () => {
    const s = await setup();
    const r = await saveReceipt(db, s.ctx, s.receipt({ kind: "third_party", payment: null, payer: "Maman" }), today);
    const [t] = await db.select().from(transactions).where(eq(transactions.id, r.transactionId!));
    expect([t!.funding, t!.counterparty, t!.receiptKind]).toEqual(["third_party", "Maman", "third_party"]);
    expect((await budgetMonth(db, s.ctx, "2026-11", today)).totals.spent).toBe(0);
    expect(await db.select().from(personalReceiptItemsView).where(eq(personalReceiptItemsView.ownerId, s.ctx.ownerId))).toHaveLength(2);
  });
});

describe("changing a receipt's type (spec §17.6)", () => {
  it("personal → external needs an explicit choice: detach keeps the transaction, delete removes it; prices stay", async () => {
    const s = await setup();
    const a = await saveReceipt(db, s.ctx, s.receipt(), today);
    const impact = await conversionImpact(db, s.ctx, a.id, "external");
    expect(impact).toMatchObject({ from: "personal", to: "external", transaction: { amount: 2200, reconciled: false, months: ["2026-11"] }, observations: 2 });
    await rejects(convertReceipt(db, s.ctx, a.id, a.revision, "external", { transaction: "none" }, today), "invalid", "decision-required");
    // the database itself refuses an external kind while a transaction is linked
    await expect(db.update(receipts).set({ kind: "external" }).where(eq(receipts.id, a.id))).rejects.toThrow();
    const d = await convertReceipt(db, s.ctx, a.id, a.revision, "external", { transaction: "detach" }, today);
    expect(d).toMatchObject({ kind: "external", transactionId: null });
    const [kept] = await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId));
    expect([kept!.receiptId, kept!.amount]).toEqual([null, 2200]);

    const b = await saveReceipt(db, s.ctx, s.receipt({ date: "2026-11-01" }), today);
    await convertReceipt(db, s.ctx, b.id, b.revision, "external", { transaction: "delete" }, today);
    expect(await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(1);
    expect(await s.observations()).toHaveLength(4);
  });

  it("external → personal: link the existing transaction (no duplicate) or create one explicitly", async () => {
    const s = await setup();
    const a = await saveReceipt(db, s.ctx, s.receipt(), today);
    const ext = await convertReceipt(db, s.ctx, a.id, a.revision, "external", { transaction: "detach" }, today);
    const impact = await conversionImpact(db, s.ctx, a.id, "personal");
    expect(impact.candidates).toHaveLength(1);
    await rejects(convertReceipt(db, s.ctx, a.id, ext.revision, "personal", { transaction: "detach" }, today), "invalid", "decision-required");
    const back = await convertReceipt(db, s.ctx, a.id, ext.revision, "personal", { transaction: "link", transactionId: impact.candidates[0]!.id }, today);
    expect(back.transactionId).toBe(impact.candidates[0]!.id);
    expect(await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(1);
    // personal → third party: the same transaction is kept (D-017)
    const tp = await convertReceipt(db, s.ctx, a.id, back.revision, "third_party", { transaction: "keep", payer: "Papa" }, today);
    const all = await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId));
    expect(all.map((t) => [t.id, t.funding])).toEqual([[impact.candidates[0]!.id, "third_party"]]);
    expect(tp.transactionId).toBe(impact.candidates[0]!.id);
  });

  it("deleting a receipt with a transaction asks what to do with it", async () => {
    const s = await setup();
    const a = await saveReceipt(db, s.ctx, s.receipt(), today);
    await rejects(deleteReceipt(db, s.ctx, a.id, a.revision, null), "invalid", "decision-required");
    await deleteReceipt(db, s.ctx, a.id, a.revision, "detach");
    expect(await db.select().from(receipts).where(eq(receipts.ownerId, s.ctx.ownerId))).toHaveLength(0);
    expect(await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(1);
  });
});

describe("products: duplicates and merges (spec §16.6)", () => {
  it("merging keeps the price history, the receipt lines, the barcodes and the rejected pairs", async () => {
    const s = await setup();
    // two different barcodes are never suggested: the twin has none yet (it learns one from its receipt)
    const twin = await createProduct(db, s.ctx, { name: "Lait 1L", contentMilli: 1000, contentUnit: "l" });
    const other = await createProduct(db, s.ctx, { name: "Lait 1 L bio" });
    await dismissProductPair(db, s.ctx, twin.id, other.id);
    await saveReceipt(db, s.ctx, s.receipt({ kind: "external", payment: null, lines: [{ productId: twin.id, label: "Lait", quantityMilli: 1000, unitPrice: 650 }] }), today);
    await db.insert(productBarcodes).values({ ownerId: s.ctx.ownerId, barcode: "7290000000035", productId: twin.id });
    const sugg = await productDuplicateSuggestions(db, s.ctx);
    expect(sugg.some((x) => [x.keepId, x.dropId].includes(twin.id) && [x.keepId, x.dropId].includes(s.milk.id))).toBe(false);
    await db.delete(productBarcodes).where(eq(productBarcodes.barcode, "7290000000035"));
    expect((await productDuplicateSuggestions(db, s.ctx)).some((x) => [x.keepId, x.dropId].includes(twin.id) && [x.keepId, x.dropId].includes(s.milk.id))).toBe(true);
    await db.insert(productBarcodes).values({ ownerId: s.ctx.ownerId, barcode: "7290000000035", productId: twin.id });
    await mergeProducts(db, s.ctx, s.milk.id, twin.id, { keep: s.milk.revision, drop: twin.revision });
    const items = await db.select().from(receiptItems).where(eq(receiptItems.ownerId, s.ctx.ownerId));
    expect(items.map((i) => i.productId)).toEqual([s.milk.id]);
    const codes = await db.select().from(productBarcodes).where(eq(productBarcodes.productId, s.milk.id));
    expect(codes.map((c) => c.barcode).sort()).toEqual(["7290000000011", "7290000000035"]);
    const pairs = await db.select().from(dismissedDuplicates).where(eq(dismissedDuplicates.ownerId, s.ctx.ownerId));
    expect(pairs.map((p) => [p.aId, p.bId].sort())).toEqual([[s.milk.id, other.id].sort()]);
    await rejects(mergeProducts(db, s.ctx, s.milk.id, twin.id, { keep: s.milk.revision, drop: twin.revision }), "forbidden-state");
  });
});

describe("owner isolation", () => {
  it("another owner's store or product is refused", async () => {
    const s = await setup();
    const o = await setup();
    await rejects(saveReceipt(db, o.ctx, s.receipt({ payment: "cash" }), today), "invalid-reference");
    await rejects(saveReceipt(db, o.ctx, o.receipt({ lines: [{ productId: s.milk.id, label: "x", quantityMilli: 1000, unitPrice: 1 }] }), today), "invalid-reference");
  });
});

describe("shopping plan (spec §19)", () => {
  it("prices the list from every receipt kind alike; a product never seen at a store is missing there, never 0", async () => {
    const s = await setup();
    const other = await createStore(db, s.ctx, { merchantId: s.merchant.id, name: "Givat Shaul", address: "Kanfei Nesharim 1" });
    // personal receipt at Talpiot, external one at Givat Shaul (same weight)
    await saveReceipt(db, s.ctx, s.receipt(), today);
    await saveReceipt(db, s.ctx, s.receipt({ kind: "external", payment: null, storeId: other.id, lines: [{ productId: s.milk.id, label: "Lait", quantityMilli: 1000, unitPrice: 550 }] }), today);
    await addToShopping(db, s.ctx, { productId: s.milk.id, quantityMilli: 2000 });
    await addToShopping(db, s.ctx, { productId: s.soap.id });
    const p = await shoppingPlan(db, s.ctx, today);
    expect(p.stores.map((x) => x.name)).toEqual(["Givat Shaul", "Talpiot"]);
    // Givat Shaul has no soap price: missing there, so the single-store plan is Talpiot (complete)
    expect(p.plans.single).toMatchObject({ complete: true, stores: [s.store.id], total: 2490 });
    // lowest: milk at Givat Shaul (2 × 5.50), soap at Talpiot (12.90 regular price)
    expect(p.plans.lowest).toMatchObject({ complete: true, total: 2390 });
    // balanced: the second store saves 1.00 < 15.00 → one store
    expect(p.plans.balanced.stores).toEqual([s.store.id]);
    const q = p.priced[1]!.quotes[0]!;
    expect(q).toEqual({ cost: null, reasons: { [s.soap.id]: "never-seen" } });
  });
});

describe("personal ↔ third party keeps the transaction (D-017)", () => {
  it("same id and history; settlements removed then rebuilt from the payment; audited", async () => {
    const s = await setup();
    const a = await saveReceipt(db, s.ctx, s.receipt(), today);
    const id = a.transactionId!;
    await rejects(convertReceipt(db, s.ctx, a.id, a.revision, "third_party", { transaction: "new", payer: "Maman" }, today), "invalid", "decision-required");
    const tp = await convertReceipt(db, s.ctx, a.id, a.revision, "third_party", { transaction: "keep", payer: "Maman" }, today);
    expect(tp.transactionId).toBe(id);
    const v1 = await getTransaction(db, s.ctx, id);
    expect([v1.transaction.funding, v1.transaction.counterparty, v1.transaction.receiptKind, v1.settlements.length]).toEqual(["third_party", "Maman", "third_party", 0]);
    const back = await convertReceipt(db, s.ctx, a.id, tp.revision, "personal", { transaction: "keep", payment: `card:${s.visa.id}` }, today);
    expect(back.transactionId).toBe(id);
    const v2 = await getTransaction(db, s.ctx, id);
    expect([v2.transaction.funding, v2.transaction.cardId, v2.settlements.map((x) => x.amount)]).toEqual(["personal", s.visa.id, [2200]]);
    const trail = await db.select().from(auditLog).where(and(eq(auditLog.ownerId, s.ctx.ownerId), eq(auditLog.entityId, id)));
    expect(trail.filter((x) => x.action === "funding-changed")).toHaveLength(2);
  });

  it("incompatible links are shown and must be resolved explicitly: refund, envelope; a reconciled payment blocks", async () => {
    const s = await setup();
    const env = await createEnvelope(db, s.ctx, { name: "Courses D17", allocation: 50000 }, today);
    const a = await saveReceipt(db, s.ctx, s.receipt({ envelopeId: env.id }), today);
    const id = a.transactionId!;
    const refund = await createEntry(db, s.ctx, { draft: { ...emptyDraft("refund", "2026-11-12", `card:${s.visa.id}`), amount: "5", linkedTo: id }, merchantName: null }, today);
    const impact = await conversionImpact(db, s.ctx, a.id, "third_party");
    expect(impact.conflicts).toMatchObject({ refunds: [{ id: refund.transaction.transaction.id }], envelope: true, reconciled: false, occurrence: null });
    await rejects(convertReceipt(db, s.ctx, a.id, a.revision, "third_party", { transaction: "keep", payer: "Maman" }, today), "invalid", "resolution-required");
    await convertReceipt(db, s.ctx, a.id, a.revision, "third_party", { transaction: "keep", payer: "Maman", resolutions: { refunds: "detach", envelope: "clear" } }, today);
    const v = await getTransaction(db, s.ctx, id);
    expect([v.transaction.envelopeId, v.transaction.funding]).toEqual([null, "third_party"]);
    // the refund stays, unlinked
    const r = await getTransaction(db, s.ctx, refund.transaction.transaction.id);
    expect([r.transaction.kind, r.links.length]).toEqual(["refund", 0]);
  });
});

describe("learnt labels (D-017): ambiguity is never guessed; learning is visible, editable and can be switched off", () => {
  it("one label learnt for two products is ambiguous; disabling one makes it unique; learning off stops both", async () => {
    const s = await setup();
    const other = await createProduct(db, s.ctx, { name: "Lait entier" });
    await saveReceipt(db, s.ctx, s.receipt({ kind: "external", payment: null, lines: [{ productId: s.milk.id, label: "חלב", quantityMilli: 1000, unitPrice: 600 }] }), today);
    await saveReceipt(db, s.ctx, s.receipt({ kind: "external", payment: null, date: "2026-11-11", lines: [{ productId: other.id, label: "חלב", quantityMilli: 1000, unitPrice: 650 }] }), today);
    const [m] = await matchProducts(db, s.ctx, s.merchant.id, [{ barcode: null, label: "חלב" }]);
    expect(m).toMatchObject({ productId: null, by: "label" });
    expect((m as { candidates: string[] }).candidates.sort()).toEqual([s.milk.id, other.id].sort());
    const labels = await listLabels(db, s.ctx);
    expect(labels.filter((l) => l.labelKey === "חלב").map((l) => l.ambiguous)).toEqual([true, true]);
    await setLabelDisabled(db, s.ctx, { merchantId: s.merchant.id, labelKey: "חלב", productId: other.id }, true);
    expect((await matchProducts(db, s.ctx, s.merchant.id, [{ barcode: null, label: "חלב" }]))[0]).toEqual({ productId: s.milk.id, by: "label" });
    await updatePreferences(db, s.ctx, { learning: { productLabels: false } });
    expect((await matchProducts(db, s.ctx, s.merchant.id, [{ barcode: null, label: "חלב" }]))[0]).toBeNull();
  });
});
