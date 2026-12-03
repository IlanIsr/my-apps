/**
 * Product analytics (ST-TR-02/03, spec §19, §22). Client-safe, pure.
 *
 * Personal quantities and prices come from the user's own receipts (personal
 * and third-party-paid — what was consumed); external receipts never count
 * here (they only enrich price observations). Units are never mixed: a
 * product's average paid price = Σ paid ÷ Σ quantity for its own unit.
 *
 * Personal inflation compares the same basket over two periods: for every
 * product bought in both, the current quantities priced at each period's
 * average paid price (a Paasche index). Products bought in only one period
 * are left out and counted; with no common product it is unknown (null).
 */

import { type IsoDate, compareDates } from "../dates";
import { mulDiv } from "../money";

export interface ItemRow {
  productId: string | null;
  date: IsoDate;
  unit: "unit" | "kg";
  quantityMilli: number;
  /** Agorot actually paid for the line. */
  paid: number;
}

export interface ProductFigures {
  productId: string;
  unit: "unit" | "kg";
  quantityMilli: number;
  paid: number;
  /** Agorot per unit or per kg (Σ paid ÷ Σ quantity). */
  averagePrice: number | null;
  lines: number;
}

export function productFigures(items: readonly ItemRow[], from: IsoDate, to: IsoDate): ProductFigures[] {
  const by = new Map<string, ProductFigures>();
  for (const i of items) {
    if (!i.productId || i.quantityMilli <= 0 || compareDates(i.date, from) < 0 || compareDates(i.date, to) > 0) continue;
    const key = `${i.productId}|${i.unit}`;
    const p = by.get(key) ?? { productId: i.productId, unit: i.unit, quantityMilli: 0, paid: 0, averagePrice: null, lines: 0 };
    p.quantityMilli += i.quantityMilli;
    p.paid += i.paid;
    p.lines++;
    by.set(key, p);
  }
  return [...by.values()].map((p) => ({ ...p, averagePrice: p.quantityMilli > 0 ? mulDiv(p.paid, 1000, p.quantityMilli) : null })).sort((a, b) => b.paid - a.paid || a.productId.localeCompare(b.productId));
}

/** A common basket is representative from this many products … */
export const INFLATION_MIN_PRODUCTS = 3;
/** … covering at least this share of the current basket's spending (D-020). */
export const INFLATION_MIN_SHARE = 0.5;

export interface Inflation {
  /** (current basket at current prices ÷ at base prices) − 1; null without a common product. */
  rate: number | null;
  /** Products in both periods (the basket). */
  common: number;
  /** Products bought in only one of the two periods (left out). */
  excluded: number;
  current: number;
  base: number;
  /** Share of the current basket's spending (paid) the common products represent. */
  share: number | null;
  /** Enough products and spending in common to stand for the whole basket; else shown as partial, never as representative. */
  representative: boolean;
}

export function personalInflation(current: readonly ProductFigures[], base: readonly ProductFigures[]): Inflation {
  const b = new Map(base.map((p) => [`${p.productId}|${p.unit}`, p]));
  let cur = 0;
  let old = 0;
  let common = 0;
  let commonPaid = 0;
  const totalPaid = current.reduce((s, p) => s + p.paid, 0);
  for (const p of current) {
    const q = b.get(`${p.productId}|${p.unit}`);
    if (!q || q.averagePrice === null || p.averagePrice === null) continue;
    common++;
    commonPaid += p.paid;
    cur += mulDiv(p.averagePrice, p.quantityMilli, 1000);
    old += mulDiv(q.averagePrice, p.quantityMilli, 1000);
  }
  const keys = new Set([...current, ...base].map((p) => `${p.productId}|${p.unit}`));
  const share = totalPaid > 0 ? commonPaid / totalPaid : null;
  return {
    rate: common && old > 0 ? cur / old - 1 : null,
    common,
    excluded: keys.size - common,
    current: cur,
    base: old,
    share,
    representative: common >= INFLATION_MIN_PRODUCTS && share !== null && share >= INFLATION_MIN_SHARE,
  };
}
