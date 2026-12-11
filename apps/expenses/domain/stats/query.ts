/**
 * The statistics bar in the URL (ST-G-04): period, comparison and
 * perspective travel with every sub-tab link and drill-down; missing values
 * come from the user's last choice. Client-safe, pure.
 */

import { isIsoDate, isIsoMonth } from "../dates";
import { COMPARE_KEYS, type CompareKey, PERIOD_KEYS, PERSPECTIVES, type PeriodKey, type PeriodSpec, type Perspective } from "./periods";

export interface StatsQuery {
  period: PeriodSpec;
  compare: CompareKey;
  perspective: Perspective;
}

const is = <T extends string>(list: readonly T[], v: string | undefined): v is T => !!v && (list as readonly string[]).includes(v);

export function parseStatsQuery(sp: Record<string, string | string[] | undefined>, defaults: { period: PeriodKey; compare: CompareKey; perspective: Perspective }): StatsQuery {
  const one = (k: string) => {
    const v = sp[k];
    return Array.isArray(v) ? v[0] : v;
  };
  const p = one("period");
  const key: PeriodKey = is(PERIOD_KEYS, p) ? p : defaults.period;
  const month = one("month");
  const from = one("from");
  const to = one("to");
  const c = one("compare");
  const v = one("perspective");
  return {
    period: { key, month: month && isIsoMonth(month) ? month : null, from: from && isIsoDate(from) ? from : null, to: to && isIsoDate(to) ? to : null },
    compare: is(COMPARE_KEYS, c) ? c : defaults.compare,
    perspective: is(PERSPECTIVES, v) ? v : defaults.perspective,
  };
}

/** `?period=…&compare=…&perspective=…` (with the month or range when they apply). */
export function statsQueryString(q: StatsQuery): string {
  const s = new URLSearchParams();
  s.set("period", q.period.key);
  if (q.period.key === "pick" && q.period.month) s.set("month", q.period.month);
  if (q.period.key === "custom" && q.period.from && q.period.to) {
    s.set("from", q.period.from);
    s.set("to", q.period.to);
  }
  s.set("compare", q.compare);
  s.set("perspective", q.perspective);
  return `?${s.toString()}`;
}
