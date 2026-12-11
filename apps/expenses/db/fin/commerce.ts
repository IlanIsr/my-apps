/**
 * V1 commerce schema (Phase 6, spec §16–19): products, barcodes, equivalence
 * groups, printed labels, receipts, receipt items and the shopping list.
 *
 * Structural guarantees (also enforced by the services, DECISIONS D-016):
 * - a receipt's (store, merchant) pair is checked by one composite FK, as for
 *   transactions; a final receipt always has a store and a date (CHECK);
 * - `transactions (owner_id, receipt_id, receipt_kind) → receipts (owner_id,
 *   id, kind)` with `receipt_kind IN ('personal','third_party')`: an external
 *   receipt can never be linked to a transaction, and changing a linked
 *   receipt's kind to external fails (ON UPDATE RESTRICT);
 * - deferred constraint triggers (migration 0020): a transaction is never
 *   linked to a draft receipt, and every item of a final receipt names a
 *   product and is confirmed;
 * - price observations are the items of final receipts — of every kind, with
 *   the same weight (view `fin.price_observations`); personal purchase
 *   statistics read `fin.personal_receipt_items`, which leaves external
 *   receipts out by construction.
 */

import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, primaryKey, smallint, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { categories, day, fin, merchants, ownedColumns, stores, ts } from "./core";

const money = (name: string) => bigint(name, { mode: "number" });

/** Equivalent products (manually managed): comparable in `per`, each keeps its identity. */
export const equivalenceGroups = fin.table(
  "equivalence_groups",
  {
    ...ownedColumns(),
    name: text("name").notNull(),
    /** Measure the products are compared in: pieces, kg or litres. */
    per: text("per").$type<"unit" | "kg" | "l">().notNull(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("equivalence_groups_owner_id_uq").on(t.ownerId, t.id),
    check("equivalence_groups_per_ck", sql`${t.per} IN ('unit','kg','l')`),
    check("equivalence_groups_name_ck", sql`char_length(${t.name}) BETWEEN 1 AND 80`),
  ],
);

export const products = fin.table(
  "products",
  {
    ...ownedColumns(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    /** `unit` = sold by the piece, `kg` = weighed. */
    unit: text("unit").$type<"unit" | "kg">().notNull().default("unit"),
    /** Shelf / product category (fixed list) — independent of the expense category. */
    aisle: text("aisle"),
    /** Expense category new purchases of it take (never reclassifies past ones). */
    defaultCategoryId: uuid("default_category_id"),
    /** What one piece holds, milli-units of `content_unit` (1.5 L = 1500). */
    contentMilli: integer("content_milli"),
    contentUnit: text("content_unit").$type<"l" | "kg">(),
    groupId: uuid("group_id"),
    mergedIntoId: uuid("merged_into_id"),
    archivedAt: ts("archived_at"),
    revision: integer("revision").notNull().default(1),
  },
  (t) => [
    unique("products_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.defaultCategoryId], foreignColumns: [categories.ownerId, categories.id], name: "products_category_fk" }),
    foreignKey({ columns: [t.ownerId, t.groupId], foreignColumns: [equivalenceGroups.ownerId, equivalenceGroups.id], name: "products_group_fk" }),
    foreignKey({ columns: [t.ownerId, t.mergedIntoId], foreignColumns: [t.ownerId, t.id], name: "products_merged_fk" }),
    check("products_not_merged_into_self_ck", sql`${t.mergedIntoId} IS NULL OR ${t.mergedIntoId} <> ${t.id}`),
    check("products_unit_ck", sql`${t.unit} IN ('unit','kg')`),
    check("products_name_ck", sql`char_length(${t.name}) BETWEEN 1 AND 120`),
    check(
      "products_content_ck",
      sql`(${t.contentMilli} IS NULL AND ${t.contentUnit} IS NULL) OR (${t.contentMilli} > 0 AND ${t.contentMilli} <= 1000000 AND ${t.contentUnit} IN ('l','kg') AND ${t.unit} = 'unit')`,
    ),
    index("products_owner_key_idx").on(t.ownerId, t.nameKey),
  ],
);

/** Barcodes: unique per owner (the legacy rule), several per product allowed. */
export const productBarcodes = fin.table(
  "product_barcodes",
  {
    ownerId: text("owner_id").notNull(),
    barcode: text("barcode").notNull(),
    productId: uuid("product_id").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.barcode], name: "product_barcodes_pk" }),
    foreignKey({ columns: [t.ownerId, t.productId], foreignColumns: [products.ownerId, products.id], name: "product_barcodes_product_fk" }).onDelete("cascade"),
    check("product_barcodes_ck", sql`${t.barcode} ~ '^[0-9]{3,32}$'`),
    index("product_barcodes_product_idx").on(t.ownerId, t.productId),
  ],
);

/**
 * A product's label as printed by a merchant's tills, learnt from final
 * receipts (D-017): deterministic, transparent, editable and disableable. One
 * label may have been learnt for several products: it is then ambiguous and
 * never chooses a product by itself.
 */
export const productLabels = fin.table(
  "product_labels",
  {
    ownerId: text("owner_id").notNull(),
    merchantId: uuid("merchant_id").notNull(),
    labelKey: text("label_key").notNull(),
    productId: uuid("product_id").notNull(),
    /** Final receipts that confirmed this label → product. */
    uses: integer("uses").notNull().default(1),
    /** Disabled by the user: kept for transparency, never used to match. */
    disabled: boolean("disabled").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.merchantId, t.labelKey, t.productId], name: "product_labels_pk" }),
    check("product_labels_uses_ck", sql`${t.uses} >= 1`),
    foreignKey({ columns: [t.ownerId, t.merchantId], foreignColumns: [merchants.ownerId, merchants.id], name: "product_labels_merchant_fk" }).onUpdate("cascade"),
    foreignKey({ columns: [t.ownerId, t.productId], foreignColumns: [products.ownerId, products.id], name: "product_labels_product_fk" }).onDelete("cascade"),
  ],
);

export type ReceiptKindDb = "personal" | "third_party" | "external";

export const receipts = fin.table(
  "receipts",
  {
    ...ownedColumns(),
    kind: text("kind").$type<ReceiptKindDb>().notNull().default("personal"),
    status: text("status").$type<"draft" | "final">().notNull().default("draft"),
    storeId: uuid("store_id"),
    merchantId: uuid("merchant_id"),
    date: day("date"),
    declaredTotal: money("declared_total"),
    globalDiscount: money("global_discount").notNull().default(0),
    defaultCategoryId: uuid("default_category_id"),
    /** How it was paid, as the quick entry writes it ("cash", "card:<id>", "bank:<id>", "pm:<id>"). */
    payment: text("payment"),
    /**
     * P-5: part of a personal receipt paid otherwise — "cash" or "cibus" — and its amount; the rest by `payment`.
     * Both null when paid by one source.
     */
    otherPayment: text("other_payment"),
    otherAmount: money("other_amount"),
    /** Third-party receipt: who paid. */
    payer: text("payer"),
    note: text("note"),
    /** How it was captured. */
    source: text("source").$type<"manual" | "photo" | "text" | "legacy">().notNull().default("manual"),
    /** Client-generated key: the same submission twice creates one receipt. */
    clientKey: uuid("client_key"),
    finalizedAt: ts("finalized_at"),
    revision: integer("revision").notNull().default(1),
  },
  (t) => [
    unique("receipts_owner_id_uq").on(t.ownerId, t.id),
    // lets transactions reference (receipt, kind): an external receipt cannot be referenced
    unique("receipts_owner_id_kind_uq").on(t.ownerId, t.id, t.kind),
    uniqueIndex("receipts_client_key_uq").on(t.ownerId, t.clientKey).where(sql`${t.clientKey} IS NOT NULL`),
    foreignKey({ columns: [t.ownerId, t.storeId, t.merchantId], foreignColumns: [stores.ownerId, stores.id, stores.merchantId], name: "receipts_store_merchant_fk" }).onUpdate("cascade"),
    foreignKey({ columns: [t.ownerId, t.defaultCategoryId], foreignColumns: [categories.ownerId, categories.id], name: "receipts_category_fk" }),
    check("receipts_kind_ck", sql`${t.kind} IN ('personal','third_party','external')`),
    check("receipts_status_ck", sql`${t.status} IN ('draft','final')`),
    check("receipts_source_ck", sql`${t.source} IN ('manual','photo','text','legacy')`),
    check("receipts_store_ck", sql`(${t.storeId} IS NULL) = (${t.merchantId} IS NULL)`),
    // a final receipt always names a real store and a date (spec §17.3)
    check("receipts_final_ck", sql`${t.status} = 'draft' OR (${t.storeId} IS NOT NULL AND ${t.date} IS NOT NULL AND ${t.finalizedAt} IS NOT NULL)`),
    check("receipts_amounts_ck", sql`(${t.declaredTotal} IS NULL OR ${t.declaredTotal} BETWEEN -100000000 AND 100000000) AND ${t.globalDiscount} BETWEEN 0 AND 100000000`),
    check("receipts_note_ck", sql`${t.note} IS NULL OR char_length(${t.note}) <= 500`),
    check("receipts_payer_ck", sql`${t.payer} IS NULL OR char_length(${t.payer}) BETWEEN 1 AND 120`),
    check(
      "receipts_other_payment_ck",
      sql`(${t.otherPayment} IS NULL AND ${t.otherAmount} IS NULL) OR (${t.kind} = 'personal' AND ${t.otherPayment} IN ('cash','cibus') AND ${t.otherAmount} > 0 AND ${t.otherAmount} <= 100000000)`,
    ),
    index("receipts_owner_date_idx").on(t.ownerId, t.date),
    index("receipts_owner_store_idx").on(t.ownerId, t.storeId),
  ],
);

export const receiptItems = fin.table(
  "receipt_items",
  {
    ...ownedColumns(),
    receiptId: uuid("receipt_id").notNull(),
    position: smallint("position").notNull(),
    kind: text("kind").$type<"item" | "adjustment">().notNull().default("item"),
    productId: uuid("product_id"),
    barcode: text("barcode"),
    /** As printed. */
    label: text("label").notNull(),
    unit: text("unit").$type<"unit" | "kg">().notNull().default("unit"),
    quantityMilli: integer("quantity_milli").notNull(),
    unitPrice: money("unit_price").notNull(),
    discount: money("discount").notNull().default(0),
    deposit: money("deposit").notNull().default(0),
    /** Chosen category (null = inherit); frozen to the resolved one when finalised. */
    categoryId: uuid("category_id"),
    regularPrice: money("regular_price"),
    promoNote: text("promo_note"),
    promoCondition: text("promo_condition").$type<"none" | "min_quantity" | "unknown">(),
    promoMinQuantityMilli: integer("promo_min_quantity_milli"),
    promoEndDate: day("promo_end_date"),
    /** Read from a photo and not confirmed yet. */
    uncertain: boolean("uncertain").notNull().default(false),
    /** Finalised: what the line cost (line discount, deposit and its share of the global discount). */
    paid: money("paid"),
    /** Finalised: `paid` per piece / kg — the price observation. */
    effectivePrice: money("effective_price"),
  },
  (t) => [
    unique("receipt_items_owner_id_uq").on(t.ownerId, t.id),
    unique("receipt_items_position_uq").on(t.ownerId, t.receiptId, t.position),
    foreignKey({ columns: [t.ownerId, t.receiptId], foreignColumns: [receipts.ownerId, receipts.id], name: "receipt_items_receipt_fk" }).onDelete("cascade"),
    foreignKey({ columns: [t.ownerId, t.productId], foreignColumns: [products.ownerId, products.id], name: "receipt_items_product_fk" }),
    foreignKey({ columns: [t.ownerId, t.categoryId], foreignColumns: [categories.ownerId, categories.id], name: "receipt_items_category_fk" }),
    check("receipt_items_kind_ck", sql`${t.kind} IN ('item','adjustment')`),
    check("receipt_items_unit_ck", sql`${t.unit} IN ('unit','kg')`),
    check("receipt_items_label_ck", sql`char_length(${t.label}) BETWEEN 1 AND 120`),
    check("receipt_items_quantity_ck", sql`${t.quantityMilli} > 0 AND ${t.quantityMilli} <= 10000000`),
    check(
      "receipt_items_amounts_ck",
      sql`${t.unitPrice} BETWEEN -100000000 AND 100000000 AND ${t.discount} BETWEEN 0 AND 100000000 AND ${t.deposit} BETWEEN 0 AND 100000000
          AND (${t.kind} = 'adjustment' OR ${t.unitPrice} >= 0) AND (${t.regularPrice} IS NULL OR ${t.regularPrice} BETWEEN 0 AND 100000000)`,
    ),
    check("receipt_items_adjustment_ck", sql`${t.kind} = 'item' OR (${t.productId} IS NULL AND ${t.discount} = 0 AND ${t.deposit} = 0)`),
    check(
      "receipt_items_promo_ck",
      sql`(${t.promoNote} IS NULL AND ${t.promoCondition} IS NULL AND ${t.promoMinQuantityMilli} IS NULL AND ${t.promoEndDate} IS NULL)
          OR (${t.promoNote} IS NOT NULL AND char_length(${t.promoNote}) BETWEEN 1 AND 120 AND ${t.promoCondition} IN ('none','min_quantity','unknown')
              AND ((${t.promoCondition} = 'min_quantity') = (${t.promoMinQuantityMilli} IS NOT NULL)))`,
    ),
    index("receipt_items_product_idx").on(t.ownerId, t.productId),
  ],
);

/** The shopping list: a product, or a group of equivalents in its measure. */
export const shoppingItems = fin.table(
  "shopping_items",
  {
    ...ownedColumns(),
    productId: uuid("product_id"),
    groupId: uuid("group_id"),
    quantityMilli: integer("quantity_milli").notNull().default(1000),
    checked: boolean("checked").notNull().default(false),
    position: integer("position").notNull().default(0),
  },
  (t) => [
    unique("shopping_items_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.productId], foreignColumns: [products.ownerId, products.id], name: "shopping_items_product_fk" }).onDelete("cascade"),
    foreignKey({ columns: [t.ownerId, t.groupId], foreignColumns: [equivalenceGroups.ownerId, equivalenceGroups.id], name: "shopping_items_group_fk" }).onDelete("cascade"),
    check("shopping_items_target_ck", sql`(${t.productId} IS NULL) <> (${t.groupId} IS NULL)`),
    check("shopping_items_quantity_ck", sql`${t.quantityMilli} > 0 AND ${t.quantityMilli} <= 10000000`),
    uniqueIndex("shopping_items_product_uq").on(t.ownerId, t.productId).where(sql`${t.productId} IS NOT NULL`),
    uniqueIndex("shopping_items_group_uq").on(t.ownerId, t.groupId).where(sql`${t.groupId} IS NOT NULL`),
  ],
);
