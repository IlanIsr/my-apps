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

/** Share of required elapsed days that must be covered, in **both** periods, for a comparison (DEC-13, D-020). */
export const COMPARABLE_COVERAGE = 0.9;

/**
 * `comparable`: both periods ≥ 90 % covered, no reconciliation gap;
 * `limited`: covered but with reconciliation gaps (statement lines to
 * process, unreconciled card-bill residual) — shown, qualified;
 * `unverified`: no statement required (or applicability undetermined) in
 * one of them — shown as such, never as financially validated;
 * `unavailable`: a period below the threshold, or before the history — no
 * delta, never 0.
 */
export type ComparisonState = "comparable" | "limited" | "unverified" | "unavailable";
export type UnavailableReason = "no-history" | "coverage-current" | "coverage-compared";

/** What qualifies one period's figures for a comparison. */
export interface PeriodReliability {
  coverage: RangeCoverage;
  /** Applied statement lines still « later » in the period. */
  pendingLines: number;
  /** Card-bill debits not explained by linked operations (agorot, absolute). */
  unreconciled: number;
}

export interface ComparisonQuality {
  state: ComparisonState;
  reason: UnavailableReason | null;
  /** Covered share of the required elapsed days (null = nothing required). */
  coverage: { current: number | null; compared: number | null };
  gaps: { pendingLines: number; unreconciled: number };
}

/** A period's coverage is enough for a comparison: nothing required, or ≥ the threshold of its elapsed required days. */
export function sufficientCoverage(c: RangeCoverage): boolean {
  return c.elapsedRatio === null || c.elapsedRatio >= COMPARABLE_COVERAGE;
}

export function comparisonQuality(range: { from: IsoDate; to: IsoDate }, current: PeriodReliability, compared: PeriodReliability, historyStart: IsoDate | null): ComparisonQuality {
  const coverage = { current: current.coverage.elapsedRatio, compared: compared.coverage.elapsedRatio };
  const gaps = { pendingLines: current.pendingLines + compared.pendingLines, unreconciled: current.unreconciled + compared.unreconciled };
  const q = (state: ComparisonState, reason: UnavailableReason | null = null): ComparisonQuality => ({ state, reason, coverage, gaps });
  if (!historyStart || compareDates(range.from, historyStart) < 0) return q("unavailable", "no-history");
  if (!sufficientCoverage(current.coverage)) return q("unavailable", "coverage-current");
  if (!sufficientCoverage(compared.coverage)) return q("unavailable", "coverage-compared");
  const verified = (c: RangeCoverage) => c.ratio !== null && c.undetermined === 0;
  if (!verified(current.coverage) || !verified(compared.coverage)) return q("unverified");
  if (gaps.pendingLines > 0 || gaps.unreconciled !== 0) return q("limited");
  return q("comparable");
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
  if (coverage.ratio === null || coverage.undetermined > 0) return "unverified";
  return "final";
}
