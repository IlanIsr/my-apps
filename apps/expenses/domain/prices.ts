/**
 * Price observations and metrics (spec §18, DECISIONS D-016). Client-safe, pure.
 *
 * A price is a historical observation (product, store, date, quantity, unit,
 * promotion, receipt). Personal and external receipts weigh exactly the same
 * (§18.1). Unknown stays unknown: no function here ever returns 0 for a
 * missing or stale price (§19.3).
 *
 * Promotional observations are used by a reference price only when the
 * promotion is *eligible* for the intended purchase: known end date not
 * passed and a known condition that the quantity meets (§18.3).
 */

import { type IsoDate, type IsoMonth, daysBetween, monthOf } from "./dates";
import { type Agorot, mulDiv } from "./money";
import type { LineUnit, PriceObservation, Promo } from "./receipts";

export interface Observation extends Omit<PriceObservation, "storeId" | "date"> {
  storeId: string;
  date: IsoDate;
  receiptId: string;
}

export interface FreshnessThresholds {
  /** Up to this many days old: recent. */
  recentDays: number;
  /** Up to this many days old: to verify; beyond: old. */
  verifyDays: number;
}
export const DEFAULT_FRESHNESS: FreshnessThresholds = { recentDays: 30, verifyDays: 90 };

export type Freshness = "recent" | "verify" | "old" | "unknown";

export function freshness(date: IsoDate | null, today: IsoDate, t: FreshnessThresholds = DEFAULT_FRESHNESS): Freshness {
  if (!date) return "unknown";
  const age = daysBetween(date, today);
  return age <= t.recentDays ? "recent" : age <= t.verifyDays ? "verify" : "old";
}

export interface ProductMeasure {
  unit: LineUnit;
  /** What one piece holds, milli-units of `contentUnit` (1.5 L = 1500). */
  contentMilli: number | null;
  contentUnit: "l" | "kg" | null;
}

export type PricePer = "unit" | "kg" | "l";

/** Price per kg (weighed), per L / kg from the package content, else per piece. */
export function normalizedPrice(p: ProductMeasure, unitPrice: Agorot): { price: Agorot; per: PricePer } {
  if (p.unit === "kg") return { price: unitPrice, per: "kg" };
  if (p.contentMilli && p.contentUnit) return { price: mulDiv(unitPrice, 1000, p.contentMilli), per: p.contentUnit };
  return { price: unitPrice, per: "unit" };
}

export type PromoExclusion = "no-end-date" | "expired" | "condition-unknown" | "min-quantity";

export function promoEligibility(o: Pick<Observation, "promo">, quantityMilli: number, today: IsoDate): { ok: true } | { ok: false; reason: PromoExclusion } {
  const p: Promo | null = o.promo;
  if (!p) return { ok: false, reason: "condition-unknown" };
  if (!p.endDate) return { ok: false, reason: "no-end-date" };
  if (p.endDate < today) return { ok: false, reason: "expired" };
  if (p.condition === "unknown") return { ok: false, reason: "condition-unknown" };
  if (p.condition === "min_quantity" && (p.minQuantityMilli === null || quantityMilli < p.minQuantityMilli)) return { ok: false, reason: "min-quantity" };
  return { ok: true };
}

export const PRICE_REFS = ["regular", "latest", "avg"] as const;
export type PriceRef = (typeof PRICE_REFS)[number];

export interface ReferenceConfig {
  ref: PriceRef;
  /** Older observations are not used (the price becomes unknown, never 0). */
  maxAgeDays: number;
  usePromos: boolean;
  today: IsoDate;
  /** Intended quantity, to check promotion conditions. */
  quantityMilli: number;
  freshness?: FreshnessThresholds;
}

export type ReferencePrice =
  | {
      unitPrice: Agorot;
      source: PriceRef | "promo";
      date: IsoDate;
      receiptId: string;
      freshness: Freshness;
      /** avg: number of observations averaged. */
      count?: number;
      promo?: Promo;
      /** Why a promotion seen at this store was not used. */
      promoSkipped?: PromoExclusion;
    }
  | { unitPrice: null; reason: "never-seen" | "stale" | "no-regular-price"; lastSeen: IsoDate | null };

const byDateDesc = (a: Observation, b: Observation) => b.date.localeCompare(a.date) || a.storeId.localeCompare(b.storeId) || a.receiptId.localeCompare(b.receiptId);

/** The price of one product at one store under the chosen reference (`obs` = that product at that store). */
export function referencePrice(obs: readonly Observation[], cfg: ReferenceConfig): ReferencePrice {
  if (obs.length === 0) return { unitPrice: null, reason: "never-seen", lastSeen: null };
  const sorted = [...obs].sort(byDateDesc);
  const fresh = sorted.filter((o) => daysBetween(o.date, cfg.today) <= cfg.maxAgeDays);
  if (fresh.length === 0) return { unitPrice: null, reason: "stale", lastSeen: sorted[0]!.date };
  const plain = fresh.filter((o) => !o.promo);
  const fr = (d: IsoDate) => freshness(d, cfg.today, cfg.freshness);
  let v: Extract<ReferencePrice, { source: string }> | null = null;
  if (cfg.ref === "regular") {
    const o = fresh.find((x) => x.regularPrice !== null);
    if (o) v = { unitPrice: o.regularPrice!, source: "regular", date: o.date, receiptId: o.receiptId, freshness: fr(o.date) };
  } else if (cfg.ref === "latest") {
    const o = plain[0];
    if (o) v = { unitPrice: o.effectivePrice, source: "latest", date: o.date, receiptId: o.receiptId, freshness: fr(o.date) };
  } else if (plain.length) {
    const q = plain.reduce((s, o) => s + o.quantityMilli, 0);
    const paid = plain.reduce((s, o) => s + o.paid, 0);
    if (q > 0) v = { unitPrice: mulDiv(paid, 1000, q), source: "avg", date: plain[0]!.date, receiptId: plain[0]!.receiptId, freshness: fr(plain[0]!.date), count: plain.length };
  }
  const promo = fresh.find((o) => o.promo);
  if (promo) {
    const e = promoEligibility(promo, cfg.quantityMilli, cfg.today);
    if (e.ok && cfg.usePromos && (!v || promo.effectivePrice < v.unitPrice)) {
      v = { unitPrice: promo.effectivePrice, source: "promo", date: promo.date, receiptId: promo.receiptId, freshness: fr(promo.date), promo: promo.promo! };
    } else if (v && !e.ok) v.promoSkipped = e.reason;
  }
  return v ?? { unitPrice: null, reason: "no-regular-price", lastSeen: sorted[0]!.date };
}

export interface PricePoint {
  unitPrice: Agorot;
  date: IsoDate;
  storeId: string;
  receiptId: string;
}

export interface PriceMetrics {
  per: PricePer;
  latestPaid: PricePoint | null;
  lastRegular: PricePoint | null;
  /** Cheapest effective price among the recent observations. */
  bestRecent: PricePoint | null;
  historicalMin: PricePoint | null;
  /** Total effective paid / total quantity (comparable unit only); null = nothing. */
  weightedAverage: Agorot | null;
  /** Latest observation per store, most recent first. */
  byStore: (PricePoint & { freshness: Freshness; promo: boolean })[];
  /** Weighted average paid per month, oldest first. */
  evolution: { month: IsoMonth; unitPrice: Agorot }[];
  count: number;
}

/** Every metric of one product (all stores, all receipt kinds alike). Prices per piece / kg; `per` tells how to normalise. */
export function priceMetrics(all: readonly Observation[], product: ProductMeasure, today: IsoDate, t: FreshnessThresholds = DEFAULT_FRESHNESS): PriceMetrics {
  // incompatible units are never averaged together
  const obs = all.filter((o) => o.unit === product.unit && o.quantityMilli > 0).sort(byDateDesc);
  const point = (o: Observation, price = o.effectivePrice): PricePoint => ({ unitPrice: price, date: o.date, storeId: o.storeId, receiptId: o.receiptId });
  const minOf = (xs: Observation[]) => xs.reduce<Observation | null>((m, o) => (!m || o.effectivePrice < m.effectivePrice ? o : m), null);
  const recent = obs.filter((o) => freshness(o.date, today, t) === "recent");
  const reg = obs.find((o) => o.regularPrice !== null);
  const avg = (xs: Observation[]) => {
    const q = xs.reduce((s, o) => s + o.quantityMilli, 0);
    return q > 0 ? mulDiv(xs.reduce((s, o) => s + o.paid, 0), 1000, q) : null;
  };
  const seen = new Set<string>();
  const byStore: PriceMetrics["byStore"] = [];
  for (const o of obs) {
    if (seen.has(o.storeId)) continue;
    seen.add(o.storeId);
    byStore.push({ ...point(o), freshness: freshness(o.date, today, t), promo: !!o.promo });
  }
  const months = new Map<IsoMonth, Observation[]>();
  for (const o of obs) months.set(monthOf(o.date), [...(months.get(monthOf(o.date)) ?? []), o]);
  const bestR = minOf(recent);
  const min = minOf(obs);
  return {
    per: normalizedPrice(product, 0).per,
    latestPaid: obs[0] ? point(obs[0]) : null,
    lastRegular: reg ? point(reg, reg.regularPrice!) : null,
    bestRecent: bestR ? point(bestR) : null,
    historicalMin: min ? point(min) : null,
    weightedAverage: avg(obs),
    byStore,
    evolution: [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, xs]) => ({ month, unitPrice: avg(xs)! })),
    count: obs.length,
  };
}
