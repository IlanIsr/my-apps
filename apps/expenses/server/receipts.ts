/**
 * Receipts (spec §17, DECISIONS D-016). Every function is scoped to
 * `ctx.ownerId`; every write is one database transaction, audited.
 *
 * - A draft keeps everything typed and creates nothing: no transaction, no
 *   price observation (the observation view only reads final receipts).
 * - Finalising is atomic: products created or matched, items written with
 *   their frozen category and paid / effective prices, and — for a personal
 *   or third-party receipt — its one transaction created, updated or linked.
 *   The same `clientKey` submitted twice returns the first receipt.
 * - An external receipt never has a transaction (composite FK + trigger).
 * - A type change goes through `convertReceipt` with an explicit decision on
 *   the transaction; nothing is ever chosen by default.
 */

import "server-only";

import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";

import { categories, envelopeClosings, merchants, productBarcodes, products, receiptItems, receipts, recurringOccurrences, recurringRules, stores, transactionAllocations, transactionLinks, transactions } from "@/db/fin";
import { type IsoDate, addDays, monthOf } from "@/domain/dates";
import { type EntryDraft, buildEntry, emptyDraft } from "@/domain/entry";
import { cashRound, mulDiv, toShekelsString } from "@/domain/money";
import { type FinalizeError, type ReceiptDraft, type ReceiptKind, type ReceiptLine, finalizeErrors, lineTotal, receiptAllocations, receiptTotals, receiptTransaction } from "@/domain/receipts";

import { type Ctx, type Executor, type FinDb, type FinTx, ServiceError, audit, inTransaction } from "./core";
import { EntryRejected, asInput, entryContext } from "./entry";
import { barcodeSchema, insertProduct, learnLabels } from "./products";
import { getTransaction, insertTransaction, isReconciled, updateTransaction } from "./transactions";
import { isoDate } from "./validate";

export class ReceiptRejected extends ServiceError {
  constructor(readonly errors: FinalizeError[]) {
    super("invalid", `receipt: ${errors.join(",")}`);
  }
}

const promoInput = z
  .object({
    note: z.string().trim().min(1).max(120),
    condition: z.enum(["none", "min_quantity", "unknown"]),
    minQuantityMilli: z.int().min(1).max(10_000_000).nullable().default(null),
    endDate: isoDate.nullable().default(null),
  })
  .strict()
  .refine((p) => (p.condition === "min_quantity") === (p.minQuantityMilli !== null), { path: ["minQuantityMilli"], message: "condition" });

const lineInput = z
  .object({
    kind: z.enum(["item", "adjustment"]).default("item"),
    productId: z.uuid().nullable().default(null),
    /** Finalising: create the product from this line when it is not identified. */
    createProduct: z.boolean().default(false),
    barcode: barcodeSchema.nullable().default(null),
    label: z.string().trim().min(1).max(120),
    unit: z.enum(["unit", "kg"]).default("unit"),
    quantityMilli: z.int().min(1).max(10_000_000),
    unitPrice: z.int().min(-100_000_000).max(100_000_000),
    discount: z.int().min(0).max(100_000_000).default(0),
    deposit: z.int().min(0).max(100_000_000).default(0),
    categoryId: z.uuid().nullable().default(null),
    regularPrice: z.int().min(0).max(100_000_000).nullable().default(null),
    promo: promoInput.nullable().default(null),
    uncertain: z.boolean().default(false),
  })
  .strict();

const transactionChoice = z.discriminatedUnion("mode", [
  /** Create one unless a similar transaction exists (then `possible-duplicate`). */
  z.object({ mode: z.literal("auto") }).strict(),
  /** Create one even though similar transactions exist (the user said so). */
  z.object({ mode: z.literal("new") }).strict(),
  /** This receipt is the detail of an existing transaction (statement import, quick add). */
  z.object({ mode: z.literal("link"), transactionId: z.uuid() }).strict(),
]);

/** Internal: the receipt's own transaction, temporarily detached while its funding changes (same id kept, D-017). */
type Convert = { mode: "convert"; transactionId: string };

export const receiptInput = z
  .object({
    clientKey: z.uuid().nullable().default(null),
    kind: z.enum(["personal", "third_party", "external"]).default("personal"),
    storeId: z.uuid().nullable().default(null),
    date: isoDate.nullable().default(null),
    declaredTotal: z.int().min(-100_000_000).max(100_000_000).nullable().default(null),
    globalDiscount: z.int().min(0).max(100_000_000).default(0),
    defaultCategoryId: z.uuid().nullable().default(null),
    /** "cash" | "cibus" | "card:<id>" | "bank:<id>" | "pm:<id>" (personal). */
    payment: z.string().max(60).nullable().default(null),
    /** P-5: part paid otherwise (personal) — in cash or with the meal card, in agorot; the rest by `payment`. */
    otherPart: z.object({ payment: z.enum(["cash", "cibus"]), amount: z.int().min(1).max(100_000_000) }).strict().nullable().default(null),
    /** Who paid (third_party). */
    payer: z.string().trim().min(1).max(120).nullable().default(null),
    note: z.string().trim().max(500).nullable().default(null),
    source: z.enum(["manual", "photo", "text", "legacy"]).default("manual"),
    envelopeId: z.uuid().nullable().default(null),
    lines: z.array(lineInput).max(300),
    finalize: z.boolean().default(false),
    transaction: transactionChoice.default({ mode: "auto" }),
  })
  .strict();
export type ReceiptInput = z.input<typeof receiptInput>;

type ReceiptRow = typeof receipts.$inferSelect;
type ItemRow = typeof receiptItems.$inferSelect;

const methodOf = (payment: string | null): ReceiptDraft["payment"]["method"] =>
  payment === "cash" ? "cash" : payment === "cibus" ? "cibus" : payment?.startsWith("card:") ? "card" : payment?.startsWith("bank:") || payment?.startsWith("pm:") ? "bank" : "other";

/** The domain view of stored rows (categories are those frozen on the items). */
export function draftOf(r: ReceiptRow, items: readonly ItemRow[]): ReceiptDraft {
  return {
    kind: r.kind,
    storeId: r.storeId,
    date: r.date,
    declaredTotal: r.declaredTotal,
    globalDiscount: r.globalDiscount,
    defaultCategoryId: r.defaultCategoryId,
    payment: { method: methodOf(r.payment) },
    lines: [...items]
      .sort((a, b) => a.position - b.position)
      .map((i) => ({
        kind: i.kind,
        productId: i.productId,
        barcode: i.barcode,
        label: i.label,
        unit: i.unit,
        quantityMilli: i.quantityMilli,
        unitPrice: i.unitPrice,
        discount: i.discount,
        deposit: i.deposit,
        categoryId: i.categoryId,
        regularPrice: i.regularPrice,
        promo: i.promoNote ? { note: i.promoNote, condition: i.promoCondition!, minQuantityMilli: i.promoMinQuantityMilli, endDate: i.promoEndDate } : null,
        uncertain: i.uncertain,
      })),
  };
}

async function lockReceipt(tx: Executor, ctx: Ctx, id: string, expectedRevision: number): Promise<ReceiptRow> {
  const [r] = await tx.select().from(receipts).where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.id, id))).for("update");
  if (!r) throw new ServiceError("not-found", "receipt");
  if (r.revision !== expectedRevision) throw new ServiceError("stale", "receipt");
  return r;
}

async function itemsOf(tx: Executor, ctx: Ctx, id: string) {
  return tx.select().from(receiptItems).where(and(eq(receiptItems.ownerId, ctx.ownerId), eq(receiptItems.receiptId, id))).orderBy(asc(receiptItems.position));
}

async function linkedTransaction(tx: Executor, ctx: Ctx, receiptId: string) {
  const [t] = await tx.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.receiptId, receiptId)));
  return t ?? null;
}

/**
 * Existing transactions this receipt may already be (no duplicate, CM-20):
 * purchases without a receipt, same funding and amount, within 3 days, same
 * merchant or none.
 */
export async function matchingTransactions(db: Executor, ctx: Ctx, q: { amount: number; date: IsoDate; merchantId: string | null; funding: "personal" | "third_party" }) {
  return db
    .select({ id: transactions.id, date: transactions.date, amount: transactions.amount, merchantId: transactions.merchantId, method: transactions.method, revision: transactions.revision })
    .from(transactions)
    .where(
      and(
        eq(transactions.ownerId, ctx.ownerId),
        eq(transactions.kind, "expense"),
        eq(transactions.funding, q.funding),
        isNull(transactions.receiptId),
        eq(transactions.amount, q.amount),
        gte(transactions.date, addDays(q.date, -3)),
        lte(transactions.date, addDays(q.date, 3)),
        q.merchantId ? or(eq(transactions.merchantId, q.merchantId), isNull(transactions.merchantId)) : undefined,
      ),
    )
    .orderBy(asc(sql`abs(${transactions.date} - ${q.date}::date)`), asc(transactions.id));
}

type Choice = z.output<typeof transactionChoice> | Convert;

/**
 * Creates, updates or links the transaction of a final personal / third-party
 * receipt, from its stored rows (frozen categories): one path for saving and
 * converting.
 */
async function syncTransaction(tx: FinTx, ctx: Ctx, r: ReceiptRow, items: readonly ItemRow[], today: IsoDate, choice: Choice, extra: { envelopeId: string | null }) {
  const draft = draftOf(r, items);
  const rt = receiptTransaction(draft, new Map())!;
  const existing =
    choice.mode === "convert"
      ? ((await tx.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, choice.transactionId))))[0] ?? null)
      : await linkedTransaction(tx, ctx, r.id);
  const funding = r.kind === "personal" ? "personal" : "third_party";
  const receiptKind = r.kind as "personal" | "third_party";

  if (!existing && choice.mode === "link") {
    const [t] = await tx.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, choice.transactionId))).for("update");
    if (!t) throw new ServiceError("invalid-reference", "transaction");
    if (t.kind !== "expense" || t.funding !== funding || t.receiptId) throw new ServiceError("invalid", "link-kind");
    if (t.amount !== rt.amount) throw new ServiceError("invalid", "link-amount");
    const before = await getTransaction(tx, ctx, t.id);
    await tx
      .update(transactions)
      .set({ receiptId: r.id, receiptKind, ...(t.merchantId ? {} : { merchantId: r.merchantId, storeId: r.storeId }) })
      .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, t.id)));
    // the receipt's lines give the categories (the amount is unchanged)
    await tx.delete(transactionAllocations).where(and(eq(transactionAllocations.ownerId, ctx.ownerId), eq(transactionAllocations.transactionId, t.id)));
    await tx.insert(transactionAllocations).values(rt.allocations.map((a, position) => ({ ownerId: ctx.ownerId, transactionId: t.id, categoryId: a.categoryId, amount: a.amount, position, label: null })));
    await audit(tx, ctx, { entity: "transaction", entityId: t.id, action: "receipt-linked", before, after: { receiptId: r.id }, months: [monthOf(t.date)] });
    return t.id;
  }

  const d: EntryDraft = {
    ...emptyDraft(r.kind === "personal" ? "expense" : "thirdparty", r.date!, r.payment ?? "cash"),
    amount: toShekelsString(receiptTotals(draft.lines, draft.globalDiscount).total),
    categoryId: rt.allocations[0]?.categoryId ?? r.defaultCategoryId,
    merchantId: r.merchantId,
    storeId: r.storeId,
    counterparty: r.payer ?? "",
    envelopeId: r.kind === "personal" ? (existing && choice.mode !== "convert" ? existing.envelopeId : extra.envelopeId) : null,
  };
  const ectx = await entryContext(tx, ctx, d, today, existing ? { cardId: existing.cardId, paymentMethodId: existing.paymentMethodId } : undefined);
  // P-5: the part paid otherwise, on the wallet or the meal card (never guessed when that account does not exist)
  if (r.kind === "personal" && r.otherPayment && r.otherAmount !== null) {
    const accountId = r.otherPayment === "cash" ? ectx.cashAccountId : ectx.cibusAccountId;
    if (!accountId) throw new ServiceError("invalid", "other-payment-account");
    d.otherPart = { accountId, amount: toShekelsString(r.otherAmount) };
  }
  const built = buildEntry(d, ectx);
  if (!built.ok) throw new EntryRejected(built.errors);
  const t = built.value.transaction;
  // one computation of the amount: the domain's (cash rounding D-012)
  if (t.amount !== rt.amount) throw new ServiceError("invalid", "receipt-amount");
  const input = { ...asInput({ ...t, allocations: rt.allocations.map((a) => ({ ...a, label: null })) }) };

  if (existing) {
    const before = await getTransaction(tx, ctx, existing.id);
    // a settlement paid through a card bill stays linked to it only while the same card pays the same amount — a
    // purchase now paid otherwise (another source, a part in cash) leaves that bill (P-5)
    const billed = before.settlements.filter((s) => s.viaCardBillId);
    const keep = billed.length > 0 && existing.cardId !== null && existing.cardId === t.cardId && billed.every((s, i) => input.settlements[i]?.amount === s.amount);
    const settlements = keep
      ? [...billed.map((s) => ({ date: s.date, amount: s.amount, status: s.status, accountId: s.accountId, viaCardBillId: s.viaCardBillId! })), ...input.settlements.slice(billed.length)]
      : input.settlements;
    await updateTransaction(tx as unknown as FinDb, ctx, existing.id, existing.revision, { ...input, settlements });
    // the same transaction, linked again under the receipt's new kind
    if (choice.mode === "convert") await tx.update(transactions).set({ receiptId: r.id, receiptKind }).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, existing.id)));
    return existing.id;
  }
  if (choice.mode === "auto") {
    const similar = await matchingTransactions(tx, ctx, { amount: rt.amount, date: r.date!, merchantId: r.merchantId, funding });
    if (similar.length) throw new ServiceError("conflict", "possible-duplicate");
  }
  const view = await insertTransaction(tx, ctx, { ...input, receiptId: r.id, receiptKind });
  return view.transaction.id;
}

export interface SavedReceipt {
  id: string;
  revision: number;
  status: "draft" | "final";
  kind: ReceiptKind;
  transactionId: string | null;
  /** Products created from lines while finalising. */
  created: number;
}

/**
 * Saves a receipt (new, or `target` at its expected revision) as a draft or
 * finalised. A final receipt stays final (edits must stay valid).
 */
export async function saveReceipt(db: FinDb, ctx: Ctx, raw: ReceiptInput, today: IsoDate, target?: { id: string; expectedRevision: number }): Promise<SavedReceipt> {
  const parsed = receiptInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError("invalid", parsed.error.issues[0]?.path.join(".") || "receipt");
  const input = parsed.data;
  try {
    return await saveReceiptOnce(db, ctx, input, today, target);
  } catch (e) {
    // two identical submissions at the same instant: the loser finds the winner's receipt
    if (!target && input.clientKey && e instanceof ServiceError && e.code === "conflict" && e.detail === "receipts_client_key_uq") return saveReceiptOnce(db, ctx, input, today, target);
    throw e;
  }
}

async function saveReceiptOnce(db: FinDb, ctx: Ctx, input: z.output<typeof receiptInput>, today: IsoDate, target?: { id: string; expectedRevision: number }): Promise<SavedReceipt> {
  return inTransaction(db, async (tx) => {
    // the same submission twice (double tap, retry): the first receipt, unchanged
    if (!target && input.clientKey) {
      const [dup] = await tx.select().from(receipts).where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.clientKey, input.clientKey)));
      if (dup) return { id: dup.id, revision: dup.revision, status: dup.status, kind: dup.kind, transactionId: (await linkedTransaction(tx, ctx, dup.id))?.id ?? null, created: 0 };
    }
    let before: ReceiptRow | null = null;
    let beforeItems: ItemRow[] = [];
    if (target) {
      before = await lockReceipt(tx, ctx, target.id, target.expectedRevision);
      if (before.kind !== input.kind) throw new ServiceError("forbidden-state", "use-conversion");
      if (before.status === "final" && !input.finalize) throw new ServiceError("forbidden-state", "final-to-draft");
      beforeItems = await itemsOf(tx, ctx, target.id);
    }
    let merchantId: string | null = null;
    if (input.storeId) {
      const [s] = await tx.select({ merchantId: stores.merchantId }).from(stores).where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.id, input.storeId)));
      if (!s) throw new ServiceError("invalid-reference", "store");
      merchantId = s.merchantId;
    }

    // identify the lines: chosen products, else created on request (barcode first: never two products for one code)
    const lines = input.lines.map((l) => ({ ...l }));
    let created = 0;
    if (input.finalize) {
      for (const l of lines) {
        if (l.kind !== "item" || l.productId || !l.createProduct) continue;
        const [known] = l.barcode
          ? await tx.select({ productId: productBarcodes.productId }).from(productBarcodes).where(and(eq(productBarcodes.ownerId, ctx.ownerId), eq(productBarcodes.barcode, l.barcode)))
          : [];
        const hit = known?.productId;
        if (hit) l.productId = hit;
        else {
          l.productId = (await insertProduct(tx, ctx, { name: l.label, unit: l.unit, barcodes: l.barcode ? [l.barcode] : [] })).id;
          created++;
        }
      }
    }
    const ids = [...new Set(lines.flatMap((l) => (l.productId ? [l.productId] : [])))];
    const prods = ids.length ? await tx.select().from(products).where(and(eq(products.ownerId, ctx.ownerId), inArray(products.id, ids))) : [];
    if (prods.length !== ids.length) throw new ServiceError("invalid-reference", "product");
    if (prods.some((p) => p.mergedIntoId)) throw new ServiceError("forbidden-state", "merged-product");
    const defaults = new Map(prods.map((p) => [p.id, p.defaultCategoryId]));

    const domainLines: ReceiptLine[] = lines.map((l) => ({
      kind: l.kind,
      productId: l.productId,
      barcode: l.barcode,
      label: l.label,
      unit: l.unit,
      quantityMilli: l.quantityMilli,
      unitPrice: l.unitPrice,
      discount: l.discount,
      deposit: l.deposit,
      categoryId: l.categoryId,
      regularPrice: l.regularPrice,
      promo: l.promo,
      uncertain: l.uncertain,
    }));
    const draft: ReceiptDraft = {
      kind: input.kind,
      storeId: input.storeId,
      date: input.date,
      declaredTotal: input.declaredTotal,
      globalDiscount: input.globalDiscount,
      defaultCategoryId: input.defaultCategoryId,
      payment: { method: methodOf(input.payment) },
      lines: domainLines,
    };
    if (input.finalize) {
      const errors = finalizeErrors(draft);
      if (errors.length) throw new ReceiptRejected(errors);
    }
    const { discountShares } = receiptTotals(domainLines, input.globalDiscount);

    const values = {
      kind: input.kind,
      status: input.finalize ? ("final" as const) : ("draft" as const),
      storeId: input.storeId,
      merchantId,
      date: input.date,
      declaredTotal: input.declaredTotal,
      globalDiscount: input.globalDiscount,
      defaultCategoryId: input.defaultCategoryId,
      payment: input.kind === "personal" ? input.payment : null,
      otherPayment: input.kind === "personal" && input.otherPart ? input.otherPart.payment : null,
      otherAmount: input.kind === "personal" && input.otherPart ? input.otherPart.amount : null,
      payer: input.kind === "third_party" ? input.payer : null,
      note: input.note || null,
      source: input.source,
      finalizedAt: input.finalize ? (before?.finalizedAt ?? new Date()) : null,
    };
    const [row] = before
      ? await tx.update(receipts).set(values).where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.id, before.id))).returning()
      : await tx
          .insert(receipts)
          .values({ ownerId: ctx.ownerId, clientKey: input.clientKey, ...values })
          .returning();
    const r = row!;
    if (before) await tx.delete(receiptItems).where(and(eq(receiptItems.ownerId, ctx.ownerId), eq(receiptItems.receiptId, r.id)));
    const itemRows = domainLines.length
      ? await tx
          .insert(receiptItems)
          .values(
            domainLines.map((l, position) => {
              const paid = input.finalize && l.kind === "item" ? lineTotal(l) - discountShares[position]! : null;
              return {
                ownerId: ctx.ownerId,
                receiptId: r.id,
                position,
                kind: l.kind,
                productId: l.productId,
                barcode: l.barcode,
                label: l.label,
                unit: l.unit,
                quantityMilli: l.quantityMilli,
                unitPrice: l.unitPrice,
                discount: l.discount,
                deposit: l.deposit,
                // finalised: the category is frozen (a later product default never reclassifies it)
                categoryId: input.finalize && l.kind === "item" ? (l.categoryId ?? (l.productId ? defaults.get(l.productId) : null) ?? input.defaultCategoryId) : l.categoryId,
                regularPrice: l.regularPrice,
                promoNote: l.promo?.note ?? null,
                promoCondition: l.promo?.condition ?? null,
                promoMinQuantityMilli: l.promo?.minQuantityMilli ?? null,
                promoEndDate: l.promo?.endDate ?? null,
                uncertain: l.uncertain,
                paid,
                effectivePrice: paid === null ? null : mulDiv(paid, 1000, l.quantityMilli),
              };
            }),
          )
          .returning()
      : [];

    let transactionId: string | null = null;
    if (input.finalize && r.kind !== "external") transactionId = await syncTransaction(tx, ctx, r, itemRows, today, input.transaction, { envelopeId: input.envelopeId });
    if (input.finalize && merchantId) {
      await learnLabels(tx, ctx, merchantId, itemRows.flatMap((i) => (i.kind === "item" && i.productId ? [{ productId: i.productId, label: i.label }] : [])));
      for (const i of itemRows) {
        if (i.kind === "item" && i.productId && i.barcode) {
          // a code already on another product is left there (never moved silently)
          await tx.insert(productBarcodes).values({ ownerId: ctx.ownerId, barcode: i.barcode, productId: i.productId }).onConflictDoNothing();
        }
      }
    }
    await audit(tx, ctx, {
      entity: "receipt",
      entityId: r.id,
      action: before ? (before.status === "draft" && input.finalize ? "finalize" : "update") : input.finalize ? "create-final" : "create-draft",
      before: before ? { ...before, items: beforeItems } : undefined,
      after: { ...r, items: itemRows.length, transactionId },
      months: [before?.date, r.date].flatMap((d) => (d ? [monthOf(d)] : [])),
    });
    return { id: r.id, revision: r.revision, status: r.status, kind: r.kind, transactionId, created };
  });
}

export const paymentChange = z
  .object({
    payment: z.string().min(1).max(60),
    otherPart: z.object({ payment: z.enum(["cash", "cibus"]), amount: z.int().min(1).max(100_000_000) }).strict().nullable(),
  })
  .strict();

/**
 * P-5: how a final personal receipt was paid, corrected alone — its lines, products and price observations untouched;
 * its purchase follows (same operation, same envelope; a card part leaves a card bill it no longer matches).
 */
// ── categories of a final receipt's lines (L1, SY1Utrof) ─────────────────────

export const receiptCategoriesInput = z
  .object({ lines: z.array(z.object({ itemId: z.uuid(), categoryId: z.uuid() }).strict()).min(1).max(500) })
  .strict();

/**
 * Changes only the categories of a final receipt's lines, and moves the same amounts between the categories of its
 * transaction (L1, SY1Utrof): the narrow path for « this purchase belongs to another category ».
 *
 * Nothing else changes: the receipt lines stay the same rows (no delete and re-create: ids, prices, quantities,
 * discounts, products and the price history are untouched), and the transaction keeps its amount, date, payment
 * method, settlements, card-bill and statement links. Its allocations move by exactly the difference between the
 * receipt's category split before and after (the domain's own split, largest remainder): a split that was edited
 * by hand keeps its other categories. The database triggers bump the transaction's revision and invalidate the
 * closings of its month; the receipt's revision is bumped too. Audited on both.
 */
export async function recategorizeReceiptLines(db: FinDb, ctx: Ctx, id: string, expectedRevision: number, raw: z.input<typeof receiptCategoriesInput>) {
  const input = receiptCategoriesInput.safeParse(raw);
  if (!input.success) throw new ServiceError("invalid", input.error.issues[0]?.path.join(".") || "categories");
  return inTransaction(db, async (tx) => {
    const r = await lockReceipt(tx, ctx, id, expectedRevision);
    if (r.status !== "final") throw new ServiceError("forbidden-state", "receipt-draft");
    const before = await itemsOf(tx, ctx, id);
    const byId = new Map(before.map((i) => [i.id, i]));
    const wanted = new Map<string, string>();
    for (const l of input.data.lines) {
      const item = byId.get(l.itemId);
      if (!item) throw new ServiceError("invalid-reference", "item");
      if (item.kind !== "item") throw new ServiceError("invalid", "item-kind");
      wanted.set(l.itemId, l.categoryId);
    }
    const catIds = [...new Set(wanted.values())];
    const cats = await tx.select().from(categories).where(and(eq(categories.ownerId, ctx.ownerId), inArray(categories.id, catIds)));
    if (cats.length !== catIds.length) throw new ServiceError("invalid-reference", "category");
    if (cats.some((c) => c.kind !== "expense" || c.archivedAt || c.mergedIntoId)) throw new ServiceError("invalid", "category");
    const changed = [...wanted].filter(([itemId, categoryId]) => byId.get(itemId)!.categoryId !== categoryId);
    if (changed.length === 0) return { revision: r.revision, transactionId: (await linkedTransaction(tx, ctx, id))?.id ?? null, changed: 0 };

    for (const [itemId, categoryId] of changed) {
      await tx.update(receiptItems).set({ categoryId }).where(and(eq(receiptItems.ownerId, ctx.ownerId), eq(receiptItems.id, itemId)));
    }
    // the receipt's revision moves with its lines (trigger on update)
    const [row] = await tx.update(receipts).set({ updatedAt: new Date() }).where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.id, id))).returning();
    const after = await itemsOf(tx, ctx, id);

    const t = r.kind === "external" ? null : await linkedTransaction(tx, ctx, id);
    if (t) {
      const view = await getTransaction(tx, ctx, t.id);
      const split = (items: typeof before) => receiptAllocations(draftOf(r, items), new Map(), t.amount);
      const delta = new Map<string | null, number>();
      for (const a of split(before)) delta.set(a.categoryId, (delta.get(a.categoryId) ?? 0) - a.amount);
      for (const a of split(after)) delta.set(a.categoryId, (delta.get(a.categoryId) ?? 0) + a.amount);
      const next = view.allocations.map((a) => ({ categoryId: a.categoryId, amount: a.amount, label: a.label }));
      for (const [categoryId, d] of delta) {
        if (d === 0) continue;
        const hit = next.find((a) => a.categoryId === categoryId && !a.label) ?? next.find((a) => a.categoryId === categoryId);
        if (hit) hit.amount += d;
        else next.push({ categoryId, amount: d, label: null });
      }
      const kept = next.filter((a) => a.amount !== 0);
      // the split stays a split of the same amount, every part positive (a hand-edited split that cannot absorb the move is refused)
      if (kept.some((a) => a.amount < 0) || kept.reduce((sum, a) => sum + a.amount, 0) !== t.amount) throw new ServiceError("conflict", "allocations");
      await tx.delete(transactionAllocations).where(and(eq(transactionAllocations.ownerId, ctx.ownerId), eq(transactionAllocations.transactionId, t.id)));
      await tx.insert(transactionAllocations).values(kept.map((a, position) => ({ ownerId: ctx.ownerId, transactionId: t.id, categoryId: a.categoryId, amount: a.amount, position, label: a.label })));
      await audit(tx, ctx, {
        entity: "transaction",
        entityId: t.id,
        action: "recategorize",
        before: { allocations: view.allocations.map((a) => ({ categoryId: a.categoryId, amount: a.amount, label: a.label })) },
        after: { allocations: kept, receiptId: id },
        months: [monthOf(t.date)],
      });
    }
    await audit(tx, ctx, {
      entity: "receipt",
      entityId: id,
      action: "recategorize",
      before: { lines: changed.map(([itemId]) => ({ itemId, categoryId: byId.get(itemId)!.categoryId })) },
      after: { lines: changed.map(([itemId, categoryId]) => ({ itemId, categoryId })) },
      months: r.date ? [monthOf(r.date)] : [],
    });
    return { revision: row!.revision, transactionId: t?.id ?? null, changed: changed.length };
  });
}

export async function changeReceiptPayment(db: FinDb, ctx: Ctx, id: string, expectedRevision: number, raw: z.input<typeof paymentChange>, today: IsoDate): Promise<SavedReceipt> {
  const input = paymentChange.parse(raw);
  return inTransaction(db, async (tx) => {
    const r = await lockReceipt(tx, ctx, id, expectedRevision);
    if (r.kind !== "personal" || r.status !== "final") throw new ServiceError("forbidden-state", "receipt-payment");
    const [row] = await tx
      .update(receipts)
      .set({ payment: input.payment, otherPayment: input.otherPart?.payment ?? null, otherAmount: input.otherPart?.amount ?? null })
      .where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.id, id)))
      .returning();
    const items = await itemsOf(tx, ctx, id);
    const transactionId = await syncTransaction(tx, ctx, row!, items, today, { mode: "auto" }, { envelopeId: null });
    await audit(tx, ctx, {
      entity: "receipt",
      entityId: id,
      action: "payment-changed",
      before: { payment: r.payment, otherPayment: r.otherPayment, otherAmount: r.otherAmount },
      after: { payment: row!.payment, otherPayment: row!.otherPayment, otherAmount: row!.otherAmount, transactionId },
      months: r.date ? [monthOf(r.date)] : [],
    });
    return { id, revision: row!.revision, status: row!.status, kind: row!.kind, transactionId, created: 0 };
  });
}

export const deleteDecision = z.enum(["detach", "delete"]).nullable();

/** Deletes a receipt; its transaction, when it has one, is kept (detached) or deleted — an explicit choice. */
export async function deleteReceipt(db: FinDb, ctx: Ctx, id: string, expectedRevision: number, decision: z.input<typeof deleteDecision>) {
  await inTransaction(db, async (tx) => {
    const r = await lockReceipt(tx, ctx, id, expectedRevision);
    const items = await itemsOf(tx, ctx, id);
    const t = await linkedTransaction(tx, ctx, id);
    if (t && !decision) throw new ServiceError("invalid", "decision-required");
    if (t) await dropTransaction(tx, ctx, t.id, decision!);
    await tx.delete(receipts).where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.id, id)));
    await audit(tx, ctx, { entity: "receipt", entityId: id, action: "delete", before: { ...r, items }, after: t ? { transaction: decision } : undefined, months: r.date ? [monthOf(r.date)] : [] });
  });
}

/** Detaches (the transaction stays as is) or deletes a receipt's transaction, audited. */
async function dropTransaction(tx: FinTx, ctx: Ctx, transactionId: string, decision: "detach" | "delete") {
  const before = await getTransaction(tx, ctx, transactionId);
  const months = [monthOf(before.transaction.date), ...before.settlements.flatMap((s) => (s.date ? [monthOf(s.date)] : []))];
  if (decision === "detach") {
    await tx.update(transactions).set({ receiptId: null, receiptKind: null }).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, transactionId)));
    await audit(tx, ctx, { entity: "transaction", entityId: transactionId, action: "receipt-detached", before: { receiptId: before.transaction.receiptId }, months });
  } else {
    if (before.settlements.some((s) => s.viaCardBillId)) throw new ServiceError("forbidden-state", "reconciled");
    await tx.delete(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, transactionId)));
    await audit(tx, ctx, { entity: "transaction", entityId: transactionId, action: "delete", before, months });
  }
}

export interface ConversionImpact {
  from: ReceiptKind;
  to: ReceiptKind;
  status: "draft" | "final";
  transaction: {
    id: string;
    amount: number;
    date: string;
    method: string | null;
    accountId: string | null;
    cardId: string | null;
    envelopeId: string | null;
    categories: { categoryId: string | null; amount: number }[];
    /** Paid through a card bill already reconciled (cannot be deleted). */
    reconciled: boolean;
    months: string[];
  } | null;
  /** Months whose envelope closing would need revalidation. */
  closedMonths: string[];
  items: number;
  /** Price observations are kept whatever the choice. */
  observations: number;
  /** personal → third party: links the new funding contradicts (to resolve explicitly; `reconciled` blocks). */
  conflicts: FundingConflicts | null;
  /** external → personal / third-party: transactions this receipt may already be. */
  candidates: Awaited<ReturnType<typeof matchingTransactions>>;
  amount: number;
}

/** What changing a receipt's type would change (shown before the explicit decision). */
export async function conversionImpact(db: Executor, ctx: Ctx, id: string, to: ReceiptKind): Promise<ConversionImpact> {
  const [r] = await db.select().from(receipts).where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.id, id)));
  if (!r) throw new ServiceError("not-found", "receipt");
  if (r.kind === to) throw new ServiceError("invalid", "same-kind");
  const items = await itemsOf(db, ctx, id);
  const t = await linkedTransaction(db, ctx, id);
  const view = t ? await getTransaction(db, ctx, t.id) : null;
  const months = view ? [...new Set([monthOf(view.transaction.date), ...view.settlements.flatMap((s) => (s.date ? [monthOf(s.date)] : []))])].sort() : r.date ? [monthOf(r.date)] : [];
  const closed = months.length
    ? await db
        .selectDistinct({ month: envelopeClosings.month })
        .from(envelopeClosings)
        .where(and(eq(envelopeClosings.ownerId, ctx.ownerId), eq(envelopeClosings.effective, true), inArray(envelopeClosings.month, months)))
    : [];
  const draft = draftOf(r, items);
  const amount = receiptTotals(draft.lines, draft.globalDiscount).total;
  const toFunding = to === "personal" ? "personal" : "third_party";
  return {
    from: r.kind,
    to,
    status: r.status,
    transaction: view
      ? {
          id: view.transaction.id,
          amount: view.transaction.amount,
          date: view.transaction.date,
          method: view.transaction.method,
          accountId: view.transaction.accountId,
          cardId: view.transaction.cardId,
          envelopeId: view.transaction.envelopeId,
          categories: view.allocations.map((a) => ({ categoryId: a.categoryId, amount: a.amount })),
          reconciled: view.settlements.some((s) => s.viaCardBillId),
          months,
        }
      : null,
    closedMonths: closed.map((c) => c.month).sort(),
    items: items.length,
    observations: r.status === "final" ? items.filter((i) => i.kind === "item" && i.productId).length : 0,
    conflicts: t && to === "third_party" ? await fundingConflicts(db, ctx, t.id) : null,
    candidates:
      r.status === "final" && !t && to !== "external" && r.date
        ? await matchingTransactions(db, ctx, { amount: to === "personal" && methodOf(r.payment) === "cash" ? cashRound(amount) : amount, date: r.date, merchantId: r.merchantId, funding: toFunding })
        : [],
    amount,
  };
}

export interface FundingConflicts {
  /** Refunds / reimbursements linked to the purchase: meaningless for a purchase someone else paid. */
  refunds: { id: string; kind: string; amount: number; date: string }[];
  /** A recurring occurrence this purchase confirms. */
  occurrence: { id: string; rule: string; dueDate: string } | null;
  /** Funded from an envelope (only a personal purchase can be). */
  envelope: boolean;
  /** Paid through a reconciled card bill: its cash movement is a fact (blocking until unreconciled). */
  reconciled: boolean;
}

/** What turning a personal purchase into one paid by someone else would contradict (to resolve explicitly). */
async function fundingConflicts(db: Executor, ctx: Ctx, transactionId: string): Promise<FundingConflicts> {
  const [view, refunds, occ] = await Promise.all([
    getTransaction(db, ctx, transactionId),
    db
      .select({ id: transactions.id, kind: transactions.kind, amount: transactions.amount, date: transactions.date })
      .from(transactionLinks)
      .innerJoin(transactions, and(eq(transactions.ownerId, transactionLinks.ownerId), eq(transactions.id, transactionLinks.fromId)))
      .where(and(eq(transactionLinks.ownerId, ctx.ownerId), eq(transactionLinks.toId, transactionId), inArray(transactionLinks.type, ["refund_of", "reimbursement_of"]))),
    db
      .select({ id: recurringOccurrences.id, rule: recurringRules.name, dueDate: recurringOccurrences.dueDate })
      .from(recurringOccurrences)
      .innerJoin(recurringRules, and(eq(recurringRules.ownerId, recurringOccurrences.ownerId), eq(recurringRules.id, recurringOccurrences.ruleId)))
      .where(and(eq(recurringOccurrences.ownerId, ctx.ownerId), eq(recurringOccurrences.transactionId, transactionId))),
  ]);
  return {
    refunds,
    occurrence: occ[0] ?? null,
    envelope: !!view.transaction.envelopeId,
    reconciled: view.settlements.some((x) => x.viaCardBillId) || (await isReconciled(db, ctx, transactionId)),
  };
}

const resolutionsInput = z
  .object({
    /** The refunds stay, unlinked from this purchase. */
    refunds: z.literal("detach").optional(),
    /** The occurrence goes back to « to confirm ». */
    occurrence: z.literal("unlink").optional(),
    /** The purchase no longer draws on its envelope. */
    envelope: z.literal("clear").optional(),
  })
  .strict()
  .default({});

export const conversionDecision = z.discriminatedUnion("transaction", [
  /**
   * personal ↔ third-party: the same transaction (id, history, compatible links)
   * changes funding; incompatible links are resolved explicitly.
   */
  z
    .object({
      transaction: z.literal("keep"),
      payment: z.string().max(60).nullable().default(null),
      payer: z.string().trim().min(1).max(120).nullable().default(null),
      envelopeId: z.uuid().nullable().default(null),
      resolutions: resolutionsInput,
    })
    .strict(),
  /** personal / third-party → external: keep the transaction (detached) */
  z.object({ transaction: z.literal("detach") }).strict(),
  /** personal / third-party → external: delete the transaction */
  z.object({ transaction: z.literal("delete") }).strict(),
  /** → personal / third-party: create the transaction (the user checked there is none already) */
  z
    .object({ transaction: z.literal("new"), payment: z.string().max(60).nullable().default(null), payer: z.string().trim().min(1).max(120).nullable().default(null), envelopeId: z.uuid().nullable().default(null) })
    .strict(),
  /** → personal / third-party: the purchase is already an existing transaction */
  z.object({ transaction: z.literal("link"), transactionId: z.uuid() }).strict(),
  /** a draft: nothing financial exists yet */
  z.object({ transaction: z.literal("none") }).strict(),
]);
export type ConversionDecision = z.input<typeof conversionDecision>;

/**
 * Changes a receipt's type with an explicit decision on its transaction
 * (spec §17.6). Products and price observations are always kept.
 */
export async function convertReceipt(db: FinDb, ctx: Ctx, id: string, expectedRevision: number, to: ReceiptKind, rawDecision: ConversionDecision, today: IsoDate): Promise<SavedReceipt> {
  const decision = conversionDecision.parse(rawDecision);
  return inTransaction(db, async (tx) => {
    const r = await lockReceipt(tx, ctx, id, expectedRevision);
    if (r.kind === to) throw new ServiceError("invalid", "same-kind");
    const items = await itemsOf(tx, ctx, id);
    const old = await linkedTransaction(tx, ctx, id);
    const draftOnly = r.status === "draft";
    if (draftOnly !== (decision.transaction === "none")) throw new ServiceError("invalid", "decision-required");
    if (to === "external" && !draftOnly && decision.transaction !== "detach" && decision.transaction !== "delete") throw new ServiceError("invalid", "decision-required");
    if (to !== "external" && r.kind === "external" && !draftOnly && decision.transaction !== "new" && decision.transaction !== "link") throw new ServiceError("invalid", "decision-required");
    // personal ↔ third-party: the same transaction is kept, its funding changes (never deleted and recreated)
    const swap = to !== "external" && r.kind !== "external" && !draftOnly;
    if (swap !== (decision.transaction === "keep")) throw new ServiceError("invalid", "decision-required");

    let before: Awaited<ReturnType<typeof getTransaction>> | null = null;
    if (swap && old && decision.transaction === "keep") {
      const conflicts = await fundingConflicts(tx, ctx, old.id);
      const res = decision.resolutions;
      if (to === "third_party") {
        if (conflicts.reconciled) throw new ServiceError("forbidden-state", "reconciled");
        if ((conflicts.refunds.length && !res.refunds) || (conflicts.occurrence && !res.occurrence) || (conflicts.envelope && !res.envelope)) throw new ServiceError("invalid", "resolution-required");
      }
      before = await getTransaction(tx, ctx, old.id);
      if (to === "third_party") {
        if (conflicts.refunds.length) {
          await tx
            .delete(transactionLinks)
            .where(and(eq(transactionLinks.ownerId, ctx.ownerId), eq(transactionLinks.toId, old.id), inArray(transactionLinks.type, ["refund_of", "reimbursement_of"])));
          for (const x of conflicts.refunds) await audit(tx, ctx, { entity: "transaction", entityId: x.id, action: "refund-detached", before: { linkedTo: old.id }, months: [monthOf(x.date)] });
        }
        if (conflicts.envelope) {
          await tx.update(transactions).set({ envelopeId: null, returnedOn: null }).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, old.id)));
        }
        if (conflicts.occurrence) {
          await tx.delete(recurringOccurrences).where(and(eq(recurringOccurrences.ownerId, ctx.ownerId), eq(recurringOccurrences.id, conflicts.occurrence.id)));
          await audit(tx, ctx, { entity: "recurring_occurrence", entityId: conflicts.occurrence.id, action: "unlinked", before: { transactionId: old.id, dueDate: conflicts.occurrence.dueDate } });
        }
      }
      // detached while the receipt changes kind (the composite FK follows the kind), linked again below
      await tx.update(transactions).set({ receiptId: null, receiptKind: null }).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, old.id)));
    } else if (old) await dropTransaction(tx, ctx, old.id, to === "external" && decision.transaction === "detach" ? "detach" : "delete");
    const payment = decision.transaction === "new" || decision.transaction === "keep" ? decision.payment : null;
    const payer = decision.transaction === "new" || decision.transaction === "keep" ? decision.payer : null;
    const [row] = await tx
      .update(receipts)
      .set({ kind: to, payment: to === "personal" ? (payment ?? r.payment) : null, payer: to === "third_party" ? (payer ?? r.payer) : null })
      .where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.id, id)))
      .returning();
    let transactionId: string | null = null;
    if (!draftOnly && to !== "external") {
      const choice: Choice =
        decision.transaction === "link" ? { mode: "link", transactionId: decision.transactionId } : swap && old ? { mode: "convert", transactionId: old.id } : { mode: "new" };
      transactionId = await syncTransaction(tx, ctx, row!, items, today, choice, { envelopeId: decision.transaction === "new" || decision.transaction === "keep" ? decision.envelopeId : null });
      if (before) {
        await audit(tx, ctx, {
          entity: "transaction",
          entityId: transactionId,
          action: "funding-changed",
          before,
          after: await getTransaction(tx, ctx, transactionId),
          months: [monthOf(before.transaction.date), ...before.settlements.flatMap((x) => (x.date ? [monthOf(x.date)] : []))],
        });
      }
    }
    await audit(tx, ctx, {
      entity: "receipt",
      entityId: id,
      action: "convert",
      before: { kind: r.kind, transactionId: old?.id ?? null },
      after: { kind: to, decision: decision.transaction, transactionId },
      months: r.date ? [monthOf(r.date)] : [],
    });
    return { id, revision: row!.revision, status: row!.status, kind: to, transactionId, created: 0 };
  });
}

// ── reading ──

export async function getReceipt(db: Executor, ctx: Ctx, id: string) {
  const [r] = await db.select().from(receipts).where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.id, id)));
  if (!r) throw new ServiceError("not-found", "receipt");
  const [items, t, store] = await Promise.all([
    itemsOf(db, ctx, id),
    linkedTransaction(db, ctx, id),
    r.storeId
      ? db
          .select({ store: stores.name, merchant: merchants.name, merchantId: merchants.id })
          .from(stores)
          .innerJoin(merchants, and(eq(merchants.ownerId, stores.ownerId), eq(merchants.id, stores.merchantId)))
          .where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.id, r.storeId)))
      : [],
  ]);
  const draft = draftOf(r, items);
  return { receipt: r, items, transaction: t, store: store[0] ?? null, totals: receiptTotals(draft.lines, draft.globalDiscount), errors: r.status === "draft" ? finalizeErrors(draft) : [] };
}

export interface ReceiptListFilter {
  kind?: ReceiptKind;
  status?: "draft" | "final";
  storeId?: string;
  merchantId?: string;
  from?: IsoDate;
  to?: IsoDate;
}

export async function listReceipts(db: Executor, ctx: Ctx, f: ReceiptListFilter = {}, limit = 200) {
  const rows = await db
    .select({
      id: receipts.id,
      kind: receipts.kind,
      status: receipts.status,
      date: receipts.date,
      storeId: receipts.storeId,
      store: stores.name,
      merchant: merchants.name,
      declaredTotal: receipts.declaredTotal,
      globalDiscount: receipts.globalDiscount,
      source: receipts.source,
      revision: receipts.revision,
      transactionId: transactions.id,
      transactionAmount: transactions.amount,
      total: sql<number>`(SELECT coalesce(sum(round(i.quantity_milli::numeric * i.unit_price / 1000) - i.discount + i.deposit), 0)::bigint FROM fin.receipt_items i WHERE i.owner_id = ${receipts.ownerId} AND i.receipt_id = ${receipts.id})`.mapWith(Number),
      lineCount: sql<number>`(SELECT count(*)::int FROM fin.receipt_items i WHERE i.owner_id = ${receipts.ownerId} AND i.receipt_id = ${receipts.id} AND i.kind = 'item')`,
    })
    .from(receipts)
    .leftJoin(stores, and(eq(stores.ownerId, receipts.ownerId), eq(stores.id, receipts.storeId)))
    .leftJoin(merchants, and(eq(merchants.ownerId, receipts.ownerId), eq(merchants.id, receipts.merchantId)))
    .leftJoin(transactions, and(eq(transactions.ownerId, receipts.ownerId), eq(transactions.receiptId, receipts.id)))
    .where(
      and(
        eq(receipts.ownerId, ctx.ownerId),
        f.kind ? eq(receipts.kind, f.kind) : undefined,
        f.status ? eq(receipts.status, f.status) : undefined,
        f.storeId ? eq(receipts.storeId, f.storeId) : undefined,
        f.merchantId ? eq(receipts.merchantId, f.merchantId) : undefined,
        f.from ? gte(receipts.date, f.from) : undefined,
        f.to ? lte(receipts.date, f.to) : undefined,
      ),
    )
    .orderBy(sql`${receipts.date} DESC NULLS FIRST`, desc(receipts.createdAt))
    .limit(limit);
  // the SQL total rounds half away from zero like `lineTotal`; the global discount is subtracted once
  return rows.map((r) => ({ ...r, total: r.total - r.globalDiscount }));
}
