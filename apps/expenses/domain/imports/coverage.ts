/**
 * Statement coverage (spec §20.7, DECISIONS D-018 / D-019). Client-safe, pure.
 *
 * Statements of a source (bank account or card) are required during
 * explicit, effective-dated requirement periods (start date, optional end) —
 * never inferred from account opening or closing dates, never from
 * transactions. For each source and day:
 * - `not_applicable`: confirmed not required that day (an ended period, or
 *   before a start the user confirmed);
 * - `undetermined`: before a start that only records when the source was
 *   added to Expenses — not its opening date (D-021): whether statements
 *   were required then is unknown, never « not applicable »;
 * - `covered`: required and inside an active verified statement period;
 * - `missing`: required, elapsed (before today) and not covered;
 * - `unknown`: required but not elapsed yet (its statement cannot exist yet).
 * A month is `complete` (every required day covered), `incomplete` (a
 * missing day), `undetermined` (applicability unknown on some days),
 * `pending` (no missing day, some not elapsed) or `unknown` (nothing
 * required: coverage cannot be asserted).
 */

import { type IsoDate, type IsoMonth, addDays, monthEnd, monthStart } from "../dates";

export interface RequirementPeriod {
  key: string;
  from: IsoDate;
  /** Last required day; null = still required. */
  to: IsoDate | null;
  /**
   * false = `from` is only the day the source was added to Expenses (its
   * real start is unknown): earlier days are `undetermined`. Default true.
   */
  startConfirmed?: boolean;
}

export interface CoveredPeriod {
  key: string;
  from: IsoDate;
  to: IsoDate;
}

export type DayState = "covered" | "missing" | "unknown" | "not_applicable" | "undetermined";
type Range = { from: IsoDate; to: IsoDate };

export interface SourceCoverage {
  key: string;
  /** Required days this month. */
  applicable: number;
  covered: number;
  notApplicable: number;
  /** Days whose applicability is unknown (before an unconfirmed start). */
  undetermined: number;
  missing: Range[];
  unknown: Range[];
}

export type MonthCoverageStatus = "complete" | "incomplete" | "undetermined" | "pending" | "unknown";

export interface Coverage {
  month: IsoMonth;
  status: MonthCoverageStatus;
  /** Covered / required days; null when nothing is required. */
  ratio: number | null;
  sources: SourceCoverage[];
}

/** The first requirement period of a source, when its start is not confirmed (days before it are undetermined). */
function unconfirmedStart(key: string, requirements: readonly RequirementPeriod[]): IsoDate | null {
  const first = requirements.filter((r) => r.key === key).sort((a, b) => a.from.localeCompare(b.from))[0];
  return first && first.startConfirmed === false ? first.from : null;
}

export function dayState(key: string, d: IsoDate, requirements: readonly RequirementPeriod[], periods: readonly CoveredPeriod[], today: IsoDate): DayState {
  if (!requirements.some((r) => r.key === key && r.from <= d && (r.to === null || d <= r.to))) {
    const start = unconfirmedStart(key, requirements);
    return start && d < start ? "undetermined" : "not_applicable";
  }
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
  const keys = sourcesFor(start, end, requirements);
  const sources: SourceCoverage[] = keys.map((key) => {
    const s: SourceCoverage = { key, applicable: 0, covered: 0, notApplicable: 0, undetermined: 0, missing: [], unknown: [] };
    for (let d = start; d <= end; d = addDays(d, 1)) {
      const st = dayState(key, d, requirements, periods, today);
      if (st === "not_applicable") s.notApplicable++;
      else if (st === "undetermined") s.undetermined++;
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
  const undetermined = sources.reduce((a, s) => a + s.undetermined, 0);
  const status: MonthCoverageStatus = sources.some((s) => s.missing.length)
    ? "incomplete"
    : undetermined
      ? "undetermined"
      : applicable === 0
        ? "unknown"
        : sources.some((s) => s.unknown.length)
          ? "pending"
          : "complete";
  return { month, status, ratio: applicable ? covered / applicable : null, sources };
}

export type SourceStatus = Exclude<MonthCoverageStatus, "unknown"> | "not_applicable";

/**
 * One source's status over a month, in the month's own order (REAL-004): a missing day, then days whose requirement
 * is unknown, then days not elapsed yet. A row may never read « pending 4 % » under a month that reads undetermined.
 */
export function sourceStatus(s: SourceCoverage): SourceStatus {
  if (s.missing.length) return "incomplete";
  if (s.undetermined) return "undetermined";
  if (!s.applicable) return "not_applicable";
  return s.unknown.length ? "pending" : "complete";
}

/** Sources concerned by a range: a requirement overlapping it, or an unconfirmed start after its first day. */
function sourcesFor(from: IsoDate, to: IsoDate, requirements: readonly RequirementPeriod[]): string[] {
  const keys = new Set<string>();
  for (const r of requirements) {
    if (r.from <= to && (r.to === null || r.to >= from)) keys.add(r.key);
    const u = unconfirmedStart(r.key, requirements);
    if (u && from < u) keys.add(r.key);
  }
  return [...keys];
}

export interface RangeCoverage {
  /** Required source-days in the range (elapsed or not). */
  applicable: number;
  covered: number;
  missing: number;
  unknown: number;
  undetermined: number;
  /** Covered / required days; null when nothing is required (coverage cannot be asserted). */
  ratio: number | null;
  /** Covered / required **elapsed** days (days not elapsed yet left out); null when none. */
  elapsedRatio: number | null;
  status: MonthCoverageStatus;
}

/** Statement coverage of any range of days (statistics periods and their comparisons). */
export function rangeCoverage(from: IsoDate, to: IsoDate, requirements: readonly RequirementPeriod[], periods: readonly CoveredPeriod[], today: IsoDate): RangeCoverage {
  const keys = sourcesFor(from, to, requirements);
  let applicable = 0;
  let covered = 0;
  let missing = 0;
  let unknown = 0;
  let undetermined = 0;
  for (const key of keys) {
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const st = dayState(key, d, requirements, periods, today);
      if (st === "not_applicable") continue;
      if (st === "undetermined") {
        undetermined++;
        continue;
      }
      applicable++;
      if (st === "covered") covered++;
      else if (st === "missing") missing++;
      else unknown++;
    }
  }
  const status: MonthCoverageStatus = missing ? "incomplete" : undetermined ? "undetermined" : applicable === 0 ? "unknown" : unknown ? "pending" : "complete";
  return { applicable, covered, missing, unknown, undetermined, ratio: applicable ? covered / applicable : null, elapsedRatio: covered + missing ? covered / (covered + missing) : null, status };
}
