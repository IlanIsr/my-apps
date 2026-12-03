/**
 * How far a figure or a comparison can be trusted (spec §22, DEC-13, DEC-17,
 * D-019). Client-safe, pure.
 *
 * Three distinct notions qualify statistics, never merged:
 * - **statement coverage** of the period (verified statement periods of the
 *   required sources — `rangeCoverage`);
 * - **reconciliation completeness** (imported lines still to process);
 * - **financial validation** (closing, Phase 10).
 *
 * A comparison is `comparable` when the compared period is covered at least
 * at `COMPARABLE_COVERAGE` (90 % of its required days, DEC-13), `unverified`
 * when no statement is required there (manual tracking: shown, labelled as
 * not verified by statements), and `unavailable` when its coverage is lower
 * or when it lies before the first recorded day (no history — never shown as
 * zero).
 */

import type { RangeCoverage } from "../imports/coverage";
import { type IsoDate, compareDates } from "../dates";

/** Share of required days that must be covered for a comparison (DEC-13). */
export const COMPARABLE_COVERAGE = 0.9;

export type ComparisonState = "comparable" | "unverified" | "unavailable";
export type UnavailableReason = "no-history" | "coverage";

export interface ComparisonQuality {
  state: ComparisonState;
  reason: UnavailableReason | null;
  /** Coverage of the compared period (null = nothing required). */
  coverage: number | null;
}

export function comparisonQuality(range: { from: IsoDate; to: IsoDate }, coverage: RangeCoverage, historyStart: IsoDate | null): ComparisonQuality {
  if (!historyStart || compareDates(range.from, historyStart) < 0) return { state: "unavailable", reason: "no-history", coverage: coverage.ratio };
  if (coverage.ratio === null) return { state: "unverified", reason: null, coverage: null };
  if (coverage.ratio < COMPARABLE_COVERAGE) return { state: "unavailable", reason: "coverage", coverage: coverage.ratio };
  return { state: "comparable", reason: null, coverage: coverage.ratio };
}

/**
 * The state of a period's own figures: `final` (complete, fully covered),
 * `provisional` (still running), `incomplete` (elapsed days not covered by
 * the required statements), `unverified` (no statement required — manual
 * tracking).
 */
export type FigureState = "final" | "provisional" | "incomplete" | "unverified";

/**
 * How much of a period is tracked: `none` = it ends before the first
 * recorded day (no figure can be asserted — unknown, never 0); `partial` =
 * it starts before (part of it untracked); `full`.
 */
export type Tracking = "none" | "partial" | "full";

export function trackingOf(from: IsoDate, through: IsoDate, historyStart: IsoDate | null): Tracking {
  if (!historyStart || compareDates(through, historyStart) < 0) return "none";
  return compareDates(from, historyStart) < 0 ? "partial" : "full";
}

export function periodState(complete: boolean, coverage: RangeCoverage, tracking: Tracking = "full"): FigureState {
  if (coverage.missing > 0 || tracking !== "full") return "incomplete";
  if (!complete) return "provisional";
  if (coverage.ratio === null) return "unverified";
  return "final";
}
