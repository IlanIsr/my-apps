/**
 * Read-only views over receipt items (migration 0020): the canonical price
 * observations (final receipts of every kind) and the user's own purchases
 * (external receipts left out by construction).
 */
import { bigint, date, integer, text, uuid } from "drizzle-orm/pg-core";

import { fin } from "./core";

export const priceObservationsView = fin
  .view("price_observations", {
    ownerId: text("owner_id").notNull(),
    itemId: uuid("item_id").notNull(),
    receiptId: uuid("receipt_id").notNull(),
    productId: uuid("product_id").notNull(),
    storeId: uuid("store_id").notNull(),
    merchantId: uuid("merchant_id").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    receiptKind: text("receipt_kind").$type<"personal" | "third_party" | "external">().notNull(),
    unit: text("unit").$type<"unit" | "kg">().notNull(),
    quantityMilli: integer("quantity_milli").notNull(),
    listedPrice: bigint("listed_price", { mode: "number" }).notNull(),
    regularPrice: bigint("regular_price", { mode: "number" }),
    effectivePrice: bigint("effective_price", { mode: "number" }).notNull(),
    paid: bigint("paid", { mode: "number" }).notNull(),
    promoNote: text("promo_note"),
    promoCondition: text("promo_condition").$type<"none" | "min_quantity" | "unknown">(),
    promoMinQuantityMilli: integer("promo_min_quantity_milli"),
    promoEndDate: date("promo_end_date", { mode: "string" }),
  })
  .existing();

export const personalReceiptItemsView = fin
  .view("personal_receipt_items", {
    ownerId: text("owner_id").notNull(),
    itemId: uuid("item_id").notNull(),
    receiptId: uuid("receipt_id").notNull(),
    productId: uuid("product_id"),
    storeId: uuid("store_id").notNull(),
    merchantId: uuid("merchant_id").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    receiptKind: text("receipt_kind").$type<"personal" | "third_party">().notNull(),
    unit: text("unit").$type<"unit" | "kg">().notNull(),
    quantityMilli: integer("quantity_milli").notNull(),
    paid: bigint("paid", { mode: "number" }).notNull(),
    categoryId: uuid("category_id"),
  })
  .existing();
