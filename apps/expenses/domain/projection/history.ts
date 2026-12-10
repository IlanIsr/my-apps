/**
 * The variable-expense estimate of the projection (O-004, spec §22.3).
 * Client-safe, pure.
 *
 * Only **usable** complete months count: fully tracked (after the first
 * recorded day) with sufficient statement coverage (the coverage-based
 * fallback approved for budgets, D-014 / D-020). Methods: `avg3` / `avg6`
 * (average of the last 3 / 6 usable months), `med3` (median of the last 3).
 * The base is the personal net expense of each month **without** what the
 * projection already knows (recurring operations, instalment settlements)
 * and, only when the user turns `excludeOneOff` on (off by default, D-022),
 * without non-recurring purchases above the threshold — listed, never
 * silent. Fewer usable months than `minMonths` → the history is not
 * enough: the budgets in force are the fallback (estimated), else the
 * estimate is unknown — never 0.
 */

import type { IsoMonth } from "../dates";
import type { Agorot } from "../money";
import type { ProjectionSettings } from "../projection-settings";

export interface HistoryMonth {
  month: IsoMonth;
  /** Complete, fully tracked, coverage sufficient. */
  usable: boolean;
  /** Personal net expense of the month not already projected otherwise (recurring and instalments left out). */
  variable: Agorot;
  /** Non-recurring purchases above the one-off threshold (excluded when `excludeOneOff`). */
  oneOffs: Agorot;
  /** Statement coverage of the month, for the explanation of the estimate (REAL-018). */
  coverage?: "complete" | "incomplete" | "undetermined" | "pending" | "unknown";
}

export interface VariableBase {
  /**
   * P-4: accounts no statement covered during the months the history estimate used (cash, a meal card…): what was
   * spent through them is known only as far as it was entered — the estimate may be low, never completed.
   */
  outsideStatements?: string[];
  /** Monthly variable expense before scenario; null = unknown. */
  monthly: Agorot | null;
  source: "history" | "budget" | "none";
  /** The months the history estimate used (newest first). */
  months: IsoMonth[];
  method: ProjectionSettings["method"];
  /** One-offs left out of those months. */
  oneOffsExcluded: Agorot;
  /** Usable months found vs the minimum asked. */
  usable: number;
  minMonths: number;
  /**
   * Budget fallback per projected month (D-022): what the budgets in force
   * leave once the month's recurring, planned and already-recorded expenses
   * of their categories are taken out — never counted twice. Set by the
   * service when `source` is `budget`; the current month's value is already
   * its remainder (not prorated).
   */
  byMonth?: Record<IsoMonth, Agorot> | null;
  /** The non-recurring purchases left out as one-offs (transparent, D-022). */
  oneOffItems?: { txId: string; date: string; amount: Agorot }[];
  /** REAL-018: each month the estimate used, the amount it counted for it and that month's statement coverage. */
  detail?: { month: IsoMonth; amount: Agorot; coverage: NonNullable<HistoryMonth["coverage"]> | null }[];
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};

/**
 * `history` = complete months before the reference month, newest first;
 * `budgetFallback` = Σ variable budgets in force (null = none).
 */
export function variableBase(history: readonly HistoryMonth[], settings: ProjectionSettings, budgetFallback: Agorot | null, current?: { variable: Agorot; elapsedDays: number; days: number } | null): VariableBase {
  const n = settings.method === "avg6" ? 6 : 3;
  const usable = history.filter((m) => m.usable);
  const values = usable.slice(0, n).map((m) => m.variable - (settings.excludeOneOff ? m.oneOffs : 0));
  // prorata: the running month scaled to a whole month counts too (≥ 3 elapsed days)
  if (settings.history.partial === "prorata" && current && current.elapsedDays >= 3) values.unshift(Math.round((current.variable * current.days) / current.elapsedDays));
  const base = { method: settings.method, usable: usable.length, minMonths: settings.history.minMonths, months: usable.slice(0, n).map((m) => m.month), detail: usable.slice(0, n).map((m) => ({ month: m.month, amount: m.variable - (settings.excludeOneOff ? m.oneOffs : 0), coverage: m.coverage ?? null })), oneOffsExcluded: settings.excludeOneOff ? usable.slice(0, n).reduce((s, m) => s + m.oneOffs, 0) : 0 };
  if (usable.length >= settings.history.minMonths && values.length) {
    const take = values.slice(0, n);
    const monthly = settings.method === "med3" ? median(take) : Math.round(take.reduce((s, v) => s + v, 0) / take.length);
    return { ...base, monthly: Math.max(0, monthly), source: "history" };
  }
  if (budgetFallback !== null) return { ...base, monthly: budgetFallback, source: "budget" };
  return { ...base, monthly: null, source: "none" };
}
