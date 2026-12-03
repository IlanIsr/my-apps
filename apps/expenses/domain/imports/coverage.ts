/**
 * Statement coverage (spec §20.7, DECISIONS D-018 / D-019). Client-safe, pure.
 *
 * Statements of a source (bank account or card) are required during
 * explicit, effective-dated requirement periods (start date, optional end) —
 * never inferred from account opening or closing dates, never from
 * transactions. For each source and day:
 * - `not_applicable`: no requirement that day (a source added later never
 *   lowers earlier months);
 * - `covered`: required and inside an active verified statement period;
 * - `missing`: required, elapsed (before today) and not covered;
 * - `unknown`: required but not elapsed yet (its statement cannot exist yet).
 * A month is `complete` (every required day covered), `incomplete` (a
 * missing day), `pending` (no missing day, some unknown) or `unknown`
 * (nothing required: coverage cannot be asserted).
 */

import { type IsoDate, type IsoMonth, addDays, monthEnd, monthStart } from "../dates";

export interface RequirementPeriod {
  key: string;
  from: IsoDate;
  /** Last required day; null = still required. */
  to: IsoDate | null;
}

export interface CoveredPeriod {
  key: string;
  from: IsoDate;
  to: IsoDate;
}

export type DayState = "covered" | "missing" | "unknown" | "not_applicable";
type Range = { from: IsoDate; to: IsoDate };

export interface SourceCoverage {
  key: string;
  /** Required days this month. */
  applicable: number;
  covered: number;
  notApplicable: number;
  missing: Range[];
  unknown: Range[];
}

export type MonthCoverageStatus = "complete" | "incomplete" | "pending" | "unknown";

export interface Coverage {
  month: IsoMonth;
  status: MonthCoverageStatus;
  /** Covered / required days; null when nothing is required. */
  ratio: number | null;
  sources: SourceCoverage[];
}

export function dayState(key: string, d: IsoDate, requirements: readonly RequirementPeriod[], periods: readonly CoveredPeriod[], today: IsoDate): DayState {
  if (!requirements.some((r) => r.key === key && r.from <= d && (r.to === null || d <= r.to))) return "not_applicable";
  if (periods.some((p) => p.key === key && p.from <= d && d <= p.to)) return "covered";
  return d < today ? "missing" : "unknown";
}

function push(ranges: Range[], d: IsoDate) {
  const last = ranges.at(-1);
  if (last && addDays(last.to, 1) === d) last.to = d;
  else ranges.push({ from: d, to: d });
}

export function monthCoverage(month: IsoMonth, requirements: readonly RequirementPeriod[], periods: readonly CoveredPeriod[], today: IsoDate): Coverage {
  const start = monthStart(month);
  const end = monthEnd(month);
  const keys = [...new Set(requirements.filter((r) => r.from <= end && (r.to === null || r.to >= start)).map((r) => r.key))];
  const sources: SourceCoverage[] = keys.map((key) => {
    const s: SourceCoverage = { key, applicable: 0, covered: 0, notApplicable: 0, missing: [], unknown: [] };
    for (let d = start; d <= end; d = addDays(d, 1)) {
      const st = dayState(key, d, requirements, periods, today);
      if (st === "not_applicable") s.notApplicable++;
      else {
        s.applicable++;
        if (st === "covered") s.covered++;
        else push(st === "missing" ? s.missing : s.unknown, d);
      }
    }
    return s;
  });
  const applicable = sources.reduce((a, s) => a + s.applicable, 0);
  const covered = sources.reduce((a, s) => a + s.covered, 0);
  const status: MonthCoverageStatus = applicable === 0 ? "unknown" : sources.some((s) => s.missing.length) ? "incomplete" : sources.some((s) => s.unknown.length) ? "pending" : "complete";
  return { month, status, ratio: applicable ? covered / applicable : null, sources };
}

export interface RangeCoverage {
  /** Required source-days in the range (elapsed or not). */
  applicable: number;
  covered: number;
  missing: number;
  unknown: number;
  /** Covered / required days; null when nothing is required (coverage cannot be asserted). */
  ratio: number | null;
  status: MonthCoverageStatus;
}

/** Statement coverage of any range of days (statistics periods and their comparisons). */
export function rangeCoverage(from: IsoDate, to: IsoDate, requirements: readonly RequirementPeriod[], periods: readonly CoveredPeriod[], today: IsoDate): RangeCoverage {
  const keys = [...new Set(requirements.filter((r) => r.from <= to && (r.to === null || r.to >= from)).map((r) => r.key))];
  let applicable = 0;
  let covered = 0;
  let missing = 0;
  let unknown = 0;
  for (const key of keys) {
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const st = dayState(key, d, requirements, periods, today);
      if (st === "not_applicable") continue;
      applicable++;
      if (st === "covered") covered++;
      else if (st === "missing") missing++;
      else unknown++;
    }
  }
  const status: MonthCoverageStatus = applicable === 0 ? "unknown" : missing ? "incomplete" : unknown ? "pending" : "complete";
  return { applicable, covered, missing, unknown, ratio: applicable ? covered / applicable : null, status };
}
