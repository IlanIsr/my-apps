/**
 * Custom analysis and breakdowns (spec §23, IMPL_REF §2, O-002). Client-safe, pure.
 *
 * One dimension × one measure over the facts of a period, with filters — no
 * formulas, no SQL (ST-CA-04). The same grouping backs every breakdown of the
 * Statistics screens, so a figure never differs between a screen and an
 * analysis. Groups use the transaction's stored attributes (design U8).
 */

import { type IsoDate, isoWeekday } from "../dates";
import { type Fact, factDate, inRange } from "./facts";
import type { Perspective } from "./periods";

export const DIMENSIONS = ["category", "subcategory", "merchant", "store", "payment", "account", "card", "type", "nature", "recurrence", "week", "weekday"] as const;
export type Dimension = (typeof DIMENSIONS)[number];
export const MEASURES = ["sum", "avg", "count", "pct", "evo"] as const;
export type AnalysisMeasure = (typeof MEASURES)[number];
export const VISUALS = ["bar", "line", "donut", "table"] as const;
export type Visual = (typeof VISUALS)[number];

/** A dimension is time-based for `evo` (grouped by week whatever the dimension) and for week / weekday. */
export function timeBased(dimension: Dimension, measure: AnalysisMeasure): boolean {
  return measure === "evo" || dimension === "week" || dimension === "weekday";
}

/** `vizOK` of the design: line only when time-based; donut only when not time-based and sum / %. */
export function visualAllowed(dimension: Dimension, measure: AnalysisMeasure, visual: Visual): boolean {
  if (visual === "line") return timeBased(dimension, measure);
  if (visual === "donut") return !timeBased(dimension, measure) && (measure === "sum" || measure === "pct");
  return true;
}

/** The visual to show: `evo` switches to a line; an invalid one falls back to bars (`replaced` = say so). */
export function effectiveVisual(dimension: Dimension, measure: AnalysisMeasure, visual: Visual): { visual: Visual; replaced: boolean } {
  if (measure === "evo" && visual !== "table") return { visual: "line", replaced: false };
  if (visualAllowed(dimension, measure, visual)) return { visual, replaced: false };
  return { visual: "bar", replaced: true };
}

export interface CategoryTree {
  /** The parent of a sub-category; null for a top-level category. */
  parentOf(categoryId: string): string | null;
}

/** Monday of the fact's week. */
function monday(d: IsoDate): string {
  const n = isoWeekday(d);
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - (n - 1));
  return t.toISOString().slice(0, 10);
}

/**
 * The group of a fact. Keys are stable and typed by prefix so the UI can
 * label and link them: `cat:<id>` / `cat:none` / `reimbursement`,
 * `merchant:<id>`, `store:<id>`, `pay:<payment>`, `account:<id>`,
 * `card:<id>`, `type:<kind>`, `nature:fixed|variable|none`,
 * `rec:yes|no`, `week:<monday>`, `wd:<1..7>`; `none` = attribute not set.
 */
export function groupKey(f: Fact, dimension: Dimension, date: IsoDate, tree: CategoryTree): string {
  switch (dimension) {
    case "category":
      if (f.reimbursement) return "reimbursement";
      return f.categoryId ? `cat:${tree.parentOf(f.categoryId) ?? f.categoryId}` : "cat:none";
    case "subcategory":
      if (f.reimbursement) return "reimbursement";
      return f.categoryId ? `cat:${f.categoryId}` : "cat:none";
    case "merchant":
      return f.merchantId ? `merchant:${f.merchantId}` : "none";
    case "store":
      return f.storeId ? `store:${f.storeId}` : "none";
    case "payment":
      return f.payment ? `pay:${f.payment}` : "none";
    case "account":
      return f.accountId ? `account:${f.accountId}` : "none";
    case "card":
      return f.cardId ? `card:${f.cardId}` : "none";
    case "type":
      return `type:${f.kind}`;
    case "nature":
      return `nature:${f.fixedVariable ?? "none"}`;
    case "recurrence":
      return f.recurring ? "rec:yes" : "rec:no";
    case "week":
      return `week:${monday(date)}`;
    case "weekday":
      return `wd:${isoWeekday(date)}`;
  }
}

export interface AnalysisFilters {
  /** Category ids (a parent includes its sub-categories). */
  categories: string[];
  /** Payment keys (`cash`, `card:<id>` …). */
  payments: string[];
}

export interface AnalysisConfig {
  from: IsoDate;
  to: IsoDate;
  perspective: Perspective;
  dimension: Dimension;
  measure: AnalysisMeasure;
  filters: AnalysisFilters;
}

export interface Group {
  key: string;
  /** Σ signed agorot of the group. */
  sum: number;
  /** Distinct transactions. */
  count: number;
  /** The measure's value: agorot (sum, avg, evo), a count, or a ratio (pct, 0..1). */
  value: number;
}

export interface AnalysisResult {
  groups: Group[];
  /** Σ of every filtered fact (the base of `pct`). */
  total: number;
  transactions: number;
  /** Settlement perspective: matching facts with no known settlement date (never placed on a date). */
  unknown: { sum: number; transactions: number };
  /** The dimension actually used (`evo` groups by week). */
  dimension: Dimension;
}

function matchesFilters(f: Fact, filters: AnalysisFilters, tree: CategoryTree): boolean {
  if (filters.categories.length) {
    if (!f.categoryId) return false;
    const parent = tree.parentOf(f.categoryId);
    if (!filters.categories.includes(f.categoryId) && !(parent && filters.categories.includes(parent))) return false;
  }
  if (filters.payments.length && !(f.payment && filters.payments.includes(f.payment))) return false;
  return true;
}

/**
 * Runs an analysis on personal expense facts (the net expense: purchases,
 * refunds in their month, reimbursements, loan interest — never transfers,
 * loan principal or third-party purchases). Sorted chronologically for
 * time-based dimensions, by value (descending) otherwise.
 */
export function analyse(all: readonly Fact[], cfg: AnalysisConfig, tree: CategoryTree): AnalysisResult {
  const dimension: Dimension = cfg.measure === "evo" ? "week" : cfg.dimension;
  const by = new Map<string, { sum: number; tx: Set<string> }>();
  let total = 0;
  const txs = new Set<string>();
  const unknown = { sum: 0, tx: new Set<string>() };
  for (const f of all) {
    if (f.measure !== "expense" || !f.personal || !matchesFilters(f, cfg.filters, tree)) continue;
    const d = factDate(f, cfg.perspective);
    if (d === null) {
      if (inRange(f.purchaseDate, cfg.from, cfg.to)) {
        unknown.sum += f.amount;
        unknown.tx.add(f.txId);
      }
      continue;
    }
    if (!inRange(d, cfg.from, cfg.to)) continue;
    const key = groupKey(f, dimension, d, tree);
    const g = by.get(key) ?? { sum: 0, tx: new Set<string>() };
    g.sum += f.amount;
    g.tx.add(f.txId);
    by.set(key, g);
    total += f.amount;
    txs.add(f.txId);
  }
  const groups: Group[] = [...by].map(([key, g]) => {
    const count = g.tx.size;
    const value =
      cfg.measure === "count" ? count : cfg.measure === "avg" ? (count ? Math.round(g.sum / count) : 0) : cfg.measure === "pct" ? (total !== 0 ? g.sum / total : 0) : g.sum;
    return { key, sum: g.sum, count, value };
  });
  if (dimension === "week" || dimension === "weekday") {
    groups.sort((a, b) => (dimension === "weekday" ? Number(a.key.slice(3)) - Number(b.key.slice(3)) : a.key.localeCompare(b.key)));
  } else groups.sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
  return { groups, total, transactions: txs.size, unknown: { sum: unknown.sum, transactions: unknown.tx.size }, dimension };
}

/** Top `n` groups and the rest merged into « Others (k) » — the rest stays listable (DEC-06). */
export function topWithOthers<T extends { value: number; sum: number; count: number }>(groups: readonly T[], n: number): { top: T[]; others: { groups: T[]; value: number; sum: number; count: number } | null } {
  if (groups.length <= n) return { top: [...groups], others: null };
  const rest = groups.slice(n);
  return { top: groups.slice(0, n), others: { groups: rest, value: rest.reduce((s, g) => s + g.value, 0), sum: rest.reduce((s, g) => s + g.sum, 0), count: rest.reduce((s, g) => s + g.count, 0) } };
}

/** Daily net expense of a period (heatmap and cumulative curve), every day present (0 = a day without expense, not unknown). */
export function dailyNet(all: readonly Fact[], perspective: Perspective, from: IsoDate, to: IsoDate): { date: IsoDate; sum: number }[] {
  const by = new Map<string, number>();
  for (const f of all) {
    if (f.measure !== "expense" || !f.personal) continue;
    const d = factDate(f, perspective);
    if (!inRange(d, from, to)) continue;
    by.set(d!, (by.get(d!) ?? 0) + f.amount);
  }
  const out: { date: IsoDate; sum: number }[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) {
    const k = d.toISOString().slice(0, 10);
    out.push({ date: k, sum: by.get(k) ?? 0 });
  }
  return out;
}
