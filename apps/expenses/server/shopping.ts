/**
 * The shopping list and its optimised plans (spec §19). The list is the
 * owner's; pricing reads the price observations (every receipt kind, same
 * weight) through the chosen reference; a missing or stale price is never 0.
 */

import "server-only";

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { equivalenceGroups, merchants, products, shoppingItems, stores } from "@/db/fin";
import type { IsoDate } from "@/domain/dates";
import type { ProductMeasure } from "@/domain/prices";
import { type ItemQuote, type Plan, type ShoppingTarget, compareOnCommon, optimize, quoteItem, storeBaskets } from "@/domain/shopping";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { getPreferences } from "./preferences";
import { observations, priceThresholds } from "./prices";

export async function listShopping(db: Executor, ctx: Ctx) {
  return db
    .select({
      id: shoppingItems.id,
      productId: shoppingItems.productId,
      groupId: shoppingItems.groupId,
      quantityMilli: shoppingItems.quantityMilli,
      checked: shoppingItems.checked,
      position: shoppingItems.position,
      name: sql<string>`coalesce(${products.name}, ${equivalenceGroups.name})`,
      unit: products.unit,
      aisle: products.aisle,
      per: equivalenceGroups.per,
    })
    .from(shoppingItems)
    .leftJoin(products, and(eq(products.ownerId, shoppingItems.ownerId), eq(products.id, shoppingItems.productId)))
    .leftJoin(equivalenceGroups, and(eq(equivalenceGroups.ownerId, shoppingItems.ownerId), eq(equivalenceGroups.id, shoppingItems.groupId)))
    .where(eq(shoppingItems.ownerId, ctx.ownerId))
    .orderBy(asc(shoppingItems.position), asc(shoppingItems.createdAt));
}

export const shoppingAdd = z
  .object({ productId: z.uuid().nullable().default(null), groupId: z.uuid().nullable().default(null), quantityMilli: z.int().min(1).max(10_000_000).default(1000) })
  .strict()
  .refine((x) => (x.productId === null) !== (x.groupId === null), { message: "target" });

/** Adds a product or a group (already on the list: its quantity grows). */
export async function addToShopping(db: FinDb, ctx: Ctx, raw: z.input<typeof shoppingAdd>) {
  const x = shoppingAdd.parse(raw);
  return inTransaction(db, async (tx) => {
    const [max] = await tx.select({ p: sql<number>`coalesce(max(${shoppingItems.position}), 0)::int` }).from(shoppingItems).where(eq(shoppingItems.ownerId, ctx.ownerId));
    const target = x.productId ? { productId: x.productId } : { groupId: x.groupId! };
    const [existing] = await tx
      .select()
      .from(shoppingItems)
      .where(and(eq(shoppingItems.ownerId, ctx.ownerId), x.productId ? eq(shoppingItems.productId, x.productId) : eq(shoppingItems.groupId, x.groupId!)));
    if (existing) {
      await tx.update(shoppingItems).set({ quantityMilli: Math.min(10_000_000, existing.quantityMilli + x.quantityMilli), checked: false }).where(eq(shoppingItems.id, existing.id));
      return existing.id;
    }
    const [row] = await tx
      .insert(shoppingItems)
      .values({ ownerId: ctx.ownerId, ...target, quantityMilli: x.quantityMilli, position: max!.p + 1 })
      .returning({ id: shoppingItems.id });
    await audit(tx, ctx, { entity: "shopping_item", entityId: row!.id, action: "create", after: x });
    return row!.id;
  });
}

export async function updateShoppingItem(db: FinDb, ctx: Ctx, id: string, patch: { quantityMilli?: number; checked?: boolean }) {
  const p = z.object({ quantityMilli: z.int().min(1).max(10_000_000).optional(), checked: z.boolean().optional() }).strict().parse(patch);
  const [row] = await db.update(shoppingItems).set(p).where(and(eq(shoppingItems.ownerId, ctx.ownerId), eq(shoppingItems.id, id))).returning({ id: shoppingItems.id });
  if (!row) throw new ServiceError("not-found", "shopping-item");
}

export async function removeShoppingItems(db: FinDb, ctx: Ctx, ids: readonly string[] | "checked") {
  await inTransaction(db, async (tx) => {
    const where =
      ids === "checked" ? and(eq(shoppingItems.ownerId, ctx.ownerId), eq(shoppingItems.checked, true)) : and(eq(shoppingItems.ownerId, ctx.ownerId), inArray(shoppingItems.id, [...ids]));
    const gone = await tx.delete(shoppingItems).where(where).returning({ id: shoppingItems.id });
    for (const g of gone) await audit(tx, ctx, { entity: "shopping_item", entityId: g.id, action: "delete" });
  });
}

export interface ShoppingPlanView {
  items: Awaited<ReturnType<typeof listShopping>>;
  /** Unchecked items, in list order, as priced. */
  priced: { itemId: string; quotes: ItemQuote[] }[];
  stores: { id: string; name: string; merchant: string; favorite: boolean }[];
  plans: Record<"single" | "balanced" | "lowest", Plan>;
  common: { items: number[]; costs: number[] };
  baskets: ReturnType<typeof storeBaskets>;
  config: Awaited<ReturnType<typeof getPreferences>>["shopping"];
}

/** Prices the unchecked list at every candidate store and computes the three plans. */
export async function shoppingPlan(db: Executor, ctx: Ctx, today: IsoDate): Promise<ShoppingPlanView> {
  const [items, prefs, thresholds] = await Promise.all([listShopping(db, ctx), getPreferences(db, ctx), priceThresholds(db, ctx)]);
  const cfg = prefs.shopping;
  const open = items.filter((i) => !i.checked);
  const groups = open.some((i) => i.groupId)
    ? await db
        .select({ id: products.id, groupId: products.groupId })
        .from(products)
        .where(and(eq(products.ownerId, ctx.ownerId), inArray(products.groupId, open.flatMap((i) => (i.groupId ? [i.groupId] : []))), isNull(products.mergedIntoId), isNull(products.archivedAt)))
    : [];
  const targets: ShoppingTarget[] = open.map((i) =>
    i.productId ? { kind: "product", productId: i.productId, quantityMilli: i.quantityMilli } : { kind: "group", productIds: groups.filter((g) => g.groupId === i.groupId).map((g) => g.id).sort(), per: i.per!, quantityMilli: i.quantityMilli },
  );
  const ids = [...new Set(targets.flatMap((t) => (t.kind === "product" ? [t.productId] : t.productIds)))];
  const [obs, measures, storeRows] = await Promise.all([
    observations(db, ctx, ids),
    ids.length ? db.select({ id: products.id, unit: products.unit, contentMilli: products.contentMilli, contentUnit: products.contentUnit }).from(products).where(and(eq(products.ownerId, ctx.ownerId), inArray(products.id, ids))) : [],
    db
      .select({ id: stores.id, name: stores.name, merchant: merchants.name })
      .from(stores)
      .innerJoin(merchants, and(eq(merchants.ownerId, stores.ownerId), eq(merchants.id, stores.merchantId)))
      .where(and(eq(stores.ownerId, ctx.ownerId), isNull(stores.archivedAt), isNull(stores.mergedIntoId)))
      .orderBy(asc(merchants.nameKey), asc(stores.nameKey)),
  ]);
  const measureOf = new Map<string, ProductMeasure>(measures.map((m) => [m.id, m]));
  // candidates: stores not excluded that priced something on the list
  const seen = new Set(obs.map((o) => o.storeId));
  const candidates = storeRows.filter((s) => !cfg.excluded.includes(s.id) && seen.has(s.id));
  const refCfg = { ref: cfg.ref, maxAgeDays: cfg.maxAgeDays, usePromos: cfg.usePromos, today, freshness: thresholds };
  const quotes = targets.map((t) => candidates.map((s) => quoteItem(t, obs.filter((o) => o.storeId === s.id), measureOf, refCfg)));
  const input = {
    stores: candidates.map((s) => s.id),
    quotes: quotes.map((row) => row.map((q) => (q.cost === null ? null : { cost: q.cost }))),
    maxStores: cfg.maxStores,
    minSaving: cfg.minSaving,
    favorites: cfg.favorites,
  };
  const plans = {
    single: optimize({ ...input, mode: "single" }),
    balanced: optimize({ ...input, mode: "balanced" }),
    lowest: optimize({ ...input, mode: "lowest" }),
  };
  const c = compareOnCommon([plans.single, plans.balanced, plans.lowest]);
  return {
    items,
    priced: open.map((i, k) => ({ itemId: i.id, quotes: quotes[k]! })),
    stores: candidates.map((s) => ({ ...s, favorite: cfg.favorites.includes(s.id) })),
    plans,
    common: { items: c.common, costs: c.costs },
    baskets: storeBaskets({ ...input, mode: "single" }),
    config: cfg,
  };
}
