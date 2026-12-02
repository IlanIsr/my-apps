/**
 * Statement coverage (spec §20.7, DECISIONS D-018). Client-safe, pure.
 *
 * A day is covered for a source (bank account or card) when a verified
 * statement period of that source includes it. A month is complete only when
 * every required source active that month is covered on each of its active
 * days. Days without transactions say nothing: coverage never comes from
 * the presence of operations, nor from the month being over.
 */

import { type IsoDate, type IsoMonth, addDays, monthEnd, monthStart } from "../dates";

export interface RequiredSource {
  key: string;
  /** First day the source is in use (opened / first required statement). */
  from: IsoDate;
  /** Last day (closed / archived); null = still in use. */
  to: IsoDate | null;
}

export interface CoveredPeriod {
  key: string;
  from: IsoDate;
  to: IsoDate;
}

export interface SourceCoverage {
  key: string;
  /** Days the source is required this month. */
  days: number;
  covered: number;
  /** Uncovered ranges, in order. */
  missing: { from: IsoDate; to: IsoDate }[];
}

export interface Coverage {
  month: IsoMonth;
  /** Every required source covered on every active day (false with no required source: unknown is not complete). */
  complete: boolean;
  /** Covered required days / required days; 0 when nothing is required. */
  ratio: number;
  sources: SourceCoverage[];
}

export function monthCoverage(month: IsoMonth, sources: readonly RequiredSource[], periods: readonly CoveredPeriod[]): Coverage {
  const start = monthStart(month);
  const end = monthEnd(month);
  const out: SourceCoverage[] = [];
  for (const s of sources) {
    const from = s.from > start ? s.from : start;
    const to = s.to !== null && s.to < end ? s.to : end;
    if (from > to) continue;
    const mine = periods.filter((p) => p.key === s.key);
    let daysN = 0;
    let covered = 0;
    const missing: { from: IsoDate; to: IsoDate }[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      daysN++;
      if (mine.some((p) => p.from <= d && d <= p.to)) covered++;
      else {
        const last = missing.at(-1);
        if (last && addDays(last.to, 1) === d) last.to = d;
        else missing.push({ from: d, to: d });
      }
    }
    out.push({ key: s.key, days: daysN, covered, missing });
  }
  const total = out.reduce((a, s) => a + s.days, 0);
  const cov = out.reduce((a, s) => a + s.covered, 0);
  return { month, complete: total > 0 && cov === total, ratio: total ? cov / total : 0, sources: out };
}
