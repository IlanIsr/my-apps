/**
 * Statistics periods and comparisons (spec §22, P1, DEC-02 / DEC-13).
 * Client-safe, pure.
 *
 * Periods are calendar based: the current month (incomplete until its last
 * day), the previous month, a chosen month, the last 3 / 6 / 12 calendar
 * months (current one included), the current year, all history, or a custom
 * range. A period is *incomplete* while today falls inside it; its figures
 * then run to today (`through`).
 *
 * Comparisons are always made with an **equivalent elapsed period**: an
 * incomplete month is compared day for day (1–18 Nov ↔ 1–18 Oct), never with
 * a complete month. `prev` shifts the period back by its own length (in
 * months for calendar periods, in days for a custom range); `yoy` shifts it
 * back twelve months. `all` has no comparison.
 */

import { type IsoDate, type IsoMonth, addDays, addMonthsClamped, compareDates, dayNumber, monthEnd, monthOf, monthStart, shiftMonth } from "../dates";

export const PERIOD_KEYS = ["month", "prev_month", "pick", "last3", "last6", "last12", "ytd", "all", "custom"] as const;
export type PeriodKey = (typeof PERIOD_KEYS)[number];
export const COMPARE_KEYS = ["prev", "yoy", "none"] as const;
export type CompareKey = (typeof COMPARE_KEYS)[number];
export const PERSPECTIVES = ["purchase", "settlement"] as const;
/** `purchase` = recognition (purchase) date; `settlement` = debit / payment date. */
export type Perspective = (typeof PERSPECTIVES)[number];

export interface PeriodSpec {
  key: PeriodKey;
  /** `pick`: the chosen month. */
  month?: IsoMonth | null;
  /** `custom`: the range (inclusive). */
  from?: IsoDate | null;
  to?: IsoDate | null;
}

export interface ResolvedPeriod {
  key: PeriodKey;
  from: IsoDate;
  to: IsoDate;
  /** Last day with figures: `to`, or today while the period is running. */
  through: IsoDate;
  /** Calendar months touched (budgets are evaluated per calendar month). */
  months: IsoMonth[];
  /** today > to: every day has elapsed. */
  complete: boolean;
  /** Days from `from` to `through` (elapsed days). */
  elapsedDays: number;
  /** Days from `from` to `to`. */
  days: number;
  /** How a comparison shifts it: by whole months (calendar periods) or by days (custom range). */
  shift: { months: number } | { days: number } | null;
}

const diffDays = (a: IsoDate, b: IsoDate) => dayNumber(b) - dayNumber(a);
const minDate = (a: IsoDate, b: IsoDate) => (compareDates(a, b) <= 0 ? a : b);

export function monthsIn(from: IsoDate, to: IsoDate): IsoMonth[] {
  const out: IsoMonth[] = [];
  for (let m = monthOf(from); m <= monthOf(to); m = shiftMonth(m, 1)) out.push(m);
  return out;
}

function make(key: PeriodKey, from: IsoDate, to: IsoDate, today: IsoDate, shift: ResolvedPeriod["shift"]): ResolvedPeriod {
  const through = minDate(to, today);
  const complete = compareDates(today, to) > 0;
  return {
    key,
    from,
    to,
    through: compareDates(through, from) < 0 ? from : through,
    months: monthsIn(from, to),
    complete,
    elapsedDays: Math.max(0, diffDays(from, minDate(to, today)) + 1),
    days: diffDays(from, to) + 1,
    shift,
  };
}

/**
 * The period for today. `historyStart` = the first recorded day (for `all`);
 * an invalid `pick` / `custom` falls back to the current month.
 */
export function resolvePeriod(spec: PeriodSpec, today: IsoDate, historyStart: IsoDate | null): ResolvedPeriod {
  const cur = monthOf(today);
  const calendar = (n: number) => make(spec.key, monthStart(shiftMonth(cur, 1 - n)), monthEnd(cur), today, { months: n });
  switch (spec.key) {
    case "prev_month": {
      const m = shiftMonth(cur, -1);
      return make("prev_month", monthStart(m), monthEnd(m), today, { months: 1 });
    }
    case "pick":
      if (spec.month && spec.month <= cur) return make("pick", monthStart(spec.month), monthEnd(spec.month), today, { months: 1 });
      return calendar(1);
    case "last3":
      return calendar(3);
    case "last6":
      return calendar(6);
    case "last12":
      return calendar(12);
    case "ytd":
      return make("ytd", `${today.slice(0, 4)}-01-01`, `${today.slice(0, 4)}-12-31`, today, { months: 12 });
    case "all": {
      const start = historyStart && compareDates(historyStart, today) <= 0 ? historyStart : monthStart(cur);
      return make("all", start, today, today, null);
    }
    case "custom":
      if (spec.from && spec.to && compareDates(spec.from, spec.to) <= 0) return make("custom", spec.from, spec.to, today, { days: diffDays(spec.from, spec.to) + 1 });
      return { ...calendar(1), key: "month" };
    default:
      return { ...calendar(1), key: "month" };
  }
}

export interface ComparisonRange {
  key: Exclude<CompareKey, "none">;
  from: IsoDate;
  /** Last day compared: the equivalent of `through` (day for day when the period is incomplete). */
  to: IsoDate;
  /** The equivalent of the whole period (for complete-period labels). */
  fullTo: IsoDate;
  /** The compared period is cut at the same elapsed point. */
  dayForDay: boolean;
}

/** Shifts a date back by whole months, clamping to the month's last day (31 Mar − 1 month = 28/29 Feb). */
function back(d: IsoDate, months: number): IsoDate {
  return addMonthsClamped(d, -months);
}

/**
 * The equivalent period to compare with, or null (`none`, `all`). When the
 * period is still running, the comparison stops at the same point: same day
 * of month for calendar periods, same number of days for a custom range. A
 * month-end `through` maps to the compared month's end.
 */
export function comparisonRange(p: ResolvedPeriod, cmp: CompareKey): ComparisonRange | null {
  if (cmp === "none" || !p.shift) return null;
  const dayForDay = !p.complete;
  if (cmp === "yoy" || "months" in p.shift) {
    const n = cmp === "yoy" ? 12 : (p.shift as { months: number }).months;
    const from = back(p.from, n);
    const fullTo = monthOf(p.to) === monthOf(addDays(p.to, 1)) ? back(p.to, n) : monthEnd(shiftMonth(monthOf(p.to), -n));
    const throughEnd = p.through === monthEnd(monthOf(p.through));
    const to = !dayForDay ? fullTo : throughEnd ? monthEnd(shiftMonth(monthOf(p.through), -n)) : back(p.through, n);
    return { key: cmp, from, to, fullTo, dayForDay };
  }
  const len = p.shift.days;
  const from = addDays(p.from, -len);
  const fullTo = addDays(p.to, -len);
  return { key: "prev", from, to: dayForDay ? addDays(p.through, -len) : fullTo, fullTo, dayForDay };
}
