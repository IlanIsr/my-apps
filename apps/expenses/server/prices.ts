/**
 * Price observations and metrics (spec §18). Reads the `fin.price_observations`
 * view: items of final receipts, personal and external alike, same weight;
 * provenance stays visible and filterable.
 */

import "server-only";

import { and, desc, eq, inArray } from "drizzle-orm";

import { merchants, priceObservationsView as po, stores } from "@/db/fin";
import { type FreshnessThresholds, type Observation, priceMetrics } from "@/domain/prices";

import { type Ctx, type Executor } from "./core";
import { getPreferences } from "./preferences";
import { getProduct } from "./products";

const toObservation = (r: typeof po.$inferSelect): Observation => ({
  productId: r.productId,
  storeId: r.storeId,
  receiptId: r.receiptId,
  date: r.date,
  kind: r.receiptKind,
  unit: r.unit,
  quantityMilli: r.quantityMilli,
  listedPrice: r.listedPrice,
  regularPrice: r.regularPrice,
  effectivePrice: r.effectivePrice,
  paid: r.paid,
  promo: r.promoNote ? { note: r.promoNote, condition: r.promoCondition!, minQuantityMilli: r.promoMinQuantityMilli, endDate: r.promoEndDate } : null,
});

export async function observations(db: Executor, ctx: Ctx, productIds?: readonly string[]): Promise<Observation[]> {
  if (productIds && productIds.length === 0) return [];
  const rows = await db
    .select()
    .from(po)
    .where(and(eq(po.ownerId, ctx.ownerId), productIds ? inArray(po.productId, [...productIds]) : undefined))
    .orderBy(desc(po.date), po.receiptId);
  return rows.map(toObservation);
}

export async function priceThresholds(db: Executor, ctx: Ctx): Promise<FreshnessThresholds> {
  const p = await getPreferences(db, ctx);
  return { recentDays: p.freshness.priceRecentDays, verifyDays: p.freshness.priceVerifyDays };
}

/** A product's detail: metrics, store and merchant comparisons, every observation with its source. */
export async function productPrices(db: Executor, ctx: Ctx, productId: string, today: string) {
  const [product, obs, thresholds, storeRows] = await Promise.all([
    getProduct(db, ctx, productId),
    observations(db, ctx, [productId]),
    priceThresholds(db, ctx),
    db
      .select({ id: stores.id, name: stores.name, merchantId: merchants.id, merchant: merchants.name })
      .from(stores)
      .innerJoin(merchants, and(eq(merchants.ownerId, stores.ownerId), eq(merchants.id, stores.merchantId)))
      .where(eq(stores.ownerId, ctx.ownerId)),
  ]);
  const metrics = priceMetrics(obs, product, today, thresholds);
  const storeOf = new Map(storeRows.map((s) => [s.id, s]));
  // merchant comparison: each merchant's latest store observation
  const byMerchant = new Map<string, { merchantId: string; merchant: string; unitPrice: number; date: string; storeId: string }>();
  for (const s of metrics.byStore) {
    const st = storeOf.get(s.storeId);
    if (!st || byMerchant.has(st.merchantId)) continue;
    byMerchant.set(st.merchantId, { merchantId: st.merchantId, merchant: st.merchant, unitPrice: s.unitPrice, date: s.date, storeId: s.storeId });
  }
  return { product, metrics, thresholds, observations: obs, stores: storeOf, byMerchant: [...byMerchant.values()] };
}
