/**
 * Account balances (spec §11.2–11.3, IMPL_REF §6.4). Pure.
 *
 * - **Declared**: the latest active snapshot the user confirmed — the only
 *   authoritative balance; a correction supersedes a snapshot, never erases
 *   it, and nothing computed ever overwrites one.
 * - **Estimated**: declared + the account's *confirmed* movements (signed:
 *   debits, credits, transfers) dated strictly after the declaration up to
 *   today. A declaration is the end-of-day balance of its date: that day's
 *   movements are taken as included and listed as a « same-day » gap. Its gaps are listed, never assumed
 *   zero: movements with an unknown debit date, past-due debits still
 *   unconfirmed, an old declaration (statement coverage joins in Phase 7).
 *   Never declared → no estimate (null), not zero.
 * - **Projected**: estimated + future expected movements (debits, planned
 *   recurring occurrences) up to a date; unknown-dated ones are excluded and
 *   counted. An unconfirmed movement already due — today, or overdue since
 *   the declaration — is in neither the estimate nor the future: it is
 *   **carried** (once, keeping its own date); one dated on or before the
 *   declaration may or may not be in the declared balance — left out and
 *   counted, never assumed either way (QA-FINAL-01).
 * - **Historical**: snapshot at or before the date + confirmed movements
 *   after it; no snapshot → unknown (never today's balance).
 */
import { MoneySum } from "./money";
import { type IsoDate, compareDates, dayNumber, daysBetween, fromDay } from "./dates";

export interface Snapshot {
  id: string;
  date: IsoDate;
  /** Signed agorot. */
  amount: number;
  /** The correction that replaced this declaration, if any. */
  supersededBy: string | null;
}

export interface BalanceMovement {
  /** Debit / credit date; null = unknown. */
  date: IsoDate | null;
  /** Signed agorot (+ in, − out). */
  amount: number;
  certainty: "confirmed" | "expected" | "unknown";
  sourceId: string;
}

export interface Thresholds {
  attentionDays: number;
  unreliableDays: number;
}

export type FreshnessStatus = "recent" | "attention" | "old" | "never";

/** Latest active (not superseded) snapshot dated at or before `date`. */
export function snapshotAt(snaps: readonly Snapshot[], date: IsoDate): Snapshot | null {
  let best: Snapshot | null = null;
  for (const s of snaps) {
    if (s.supersededBy || compareDates(s.date, date) > 0) continue;
    if (!best || compareDates(s.date, best.date) > 0) best = s;
  }
  return best;
}

export function freshness(s: Snapshot | null, today: IsoDate, t: Thresholds): { status: FreshnessStatus; ageDays: number | null } {
  if (!s) return { status: "never", ageDays: null };
  const ageDays = daysBetween(s.date, today);
  return { status: ageDays > t.unreliableDays ? "old" : ageDays > t.attentionDays ? "attention" : "recent", ageDays };
}

export type GapKind = "same-day" | "unknown-date" | "unconfirmed" | "no-account" | "no-statement" | "coverage-ends" | "old-declaration" | "never-declared";

/** Gaps that may hide a movement of this account (≥ 2 → unreliable); the others only qualify the estimate. */
const WARNING_GAPS: readonly GapKind[] = ["unknown-date", "unconfirmed", "no-account"];

export interface EstimateOptions {
  /** Operations since the declaration whose account is unknown (counted on no account). */
  unassigned?: { count: number; amount: number };
  /**
   * Last day covered by an imported statement: null = none imported,
   * undefined = not tracked.
   */
  coverageEnd?: IsoDate | null;
}

export interface Estimate {
  declared: { amount: number; date: IsoDate } | null;
  estimated: number | null;
  /** Confirmed movements included after the declaration. */
  included: number;
  gaps: { kind: GapKind; count: number; amount: number; date?: IsoDate }[];
  reliability: "complete" | "partial" | "unreliable";
  freshness: { status: FreshnessStatus; ageDays: number | null };
}

export function estimateBalance(s: Snapshot | null, movements: readonly BalanceMovement[], today: IsoDate, t: Thresholds, opts: EstimateOptions = {}): Estimate {
  const fresh = freshness(s, today, t);
  if (!s) return { declared: null, estimated: null, included: 0, gaps: [{ kind: "never-declared", count: 1, amount: 0 }], reliability: "unreliable", freshness: fresh };
  const sum = new MoneySum().add(s.amount);
  let included = 0;
  const unknown = { count: 0, sum: new MoneySum() };
  const unconfirmed = { count: 0, sum: new MoneySum() };
  const sameDay = { count: 0, sum: new MoneySum() };
  for (const m of movements) {
    if (m.date === null) {
      if (m.certainty !== "confirmed") {
        unknown.count++;
        unknown.sum.add(m.amount);
      }
      continue;
    }
    // a declaration is the end-of-day balance: its own day's movements are in it — an assumption shown, not hidden
    if (m.date === s.date && m.certainty === "confirmed") {
      sameDay.count++;
      sameDay.sum.add(m.amount);
      continue;
    }
    if (compareDates(m.date, s.date) <= 0 || compareDates(m.date, today) > 0) continue;
    if (m.certainty === "confirmed") {
      sum.add(m.amount);
      included++;
    } else {
      unconfirmed.count++;
      unconfirmed.sum.add(m.amount);
    }
  }
  const gaps: Estimate["gaps"] = [];
  if (sameDay.count) gaps.push({ kind: "same-day", count: sameDay.count, amount: sameDay.sum.value() });
  if (unknown.count) gaps.push({ kind: "unknown-date", count: unknown.count, amount: unknown.sum.value() });
  if (unconfirmed.count) gaps.push({ kind: "unconfirmed", count: unconfirmed.count, amount: unconfirmed.sum.value() });
  if (opts.unassigned && opts.unassigned.count > 0) gaps.push({ kind: "no-account", count: opts.unassigned.count, amount: opts.unassigned.amount });
  if (opts.coverageEnd === null) gaps.push({ kind: "no-statement", count: 0, amount: 0 });
  else if (opts.coverageEnd !== undefined && compareDates(opts.coverageEnd, today) < 0) gaps.push({ kind: "coverage-ends", count: 0, amount: 0, date: opts.coverageEnd });
  if (fresh.status === "old") gaps.push({ kind: "old-declaration", count: 1, amount: 0 });
  const warnings = gaps.filter((g) => WARNING_GAPS.includes(g.kind)).length;
  const reliability = gaps.length === 0 ? "complete" : fresh.status === "old" || warnings >= 2 ? "unreliable" : "partial";
  return { declared: { amount: s.amount, date: s.date }, estimated: sum.value(), included, gaps, reliability, freshness: fresh };
}

export interface Projection {
  start: number | null;
  projected: number | null;
  /** Movements counted after the start: the future ones and the carried ones. */
  futureIn: number;
  futureOut: number;
  /** Future movements left out because their date is unknown. */
  unknownExcluded: number;
  /** Unconfirmed movements due today or overdue since the declaration: carried, once, keeping their dates. */
  carried: { count: number; amount: number };
  /** Unconfirmed movements dated on or before the declaration: the declared balance may hold them — left out, listed. */
  possiblyIncluded: { count: number; amount: number };
}

/**
 * Where an unconfirmed movement stands against its account's latest declaration and today (QA-FINAL-01):
 * `future` after today; `due` today; `overdue` after the declaration (or with none) and before today;
 * `maybe-included` on or before the declaration — the declared balance may or may not hold it; `undated`.
 */
export type PendingPosition = "future" | "due" | "overdue" | "maybe-included" | "undated";

export function pendingPosition(date: IsoDate | null, declaredOn: IsoDate | null, today: IsoDate): PendingPosition {
  if (date === null) return "undated";
  if (compareDates(date, today) > 0) return "future";
  if (declaredOn !== null && compareDates(date, declaredOn) <= 0) return "maybe-included";
  return date === today ? "due" : "overdue";
}

/**
 * Estimated balance + the movements still to come up to `until`: future ones (expected or confirmed) and unconfirmed
 * ones already due (carried). Confirmed movements up to today are in the estimate already — never counted again.
 */
export function projectBalance(e: Estimate, movements: readonly BalanceMovement[], today: IsoDate, until: IsoDate): Projection {
  const inn = new MoneySum();
  const out = new MoneySum();
  const carried = { count: 0, sum: new MoneySum() };
  const maybe = { count: 0, sum: new MoneySum() };
  let unknownExcluded = 0;
  for (const m of movements) {
    if (m.date === null) {
      unknownExcluded++;
      continue;
    }
    if (compareDates(m.date, until) > 0) continue;
    if (compareDates(m.date, today) <= 0) {
      if (m.certainty === "confirmed") continue;
      const at = pendingPosition(m.date, e.declared?.date ?? null, today);
      if (at === "maybe-included") {
        maybe.count++;
        maybe.sum.add(m.amount);
        continue;
      }
      carried.count++;
      carried.sum.add(m.amount);
    }
    if (m.amount >= 0) inn.add(m.amount);
    else out.add(m.amount);
  }
  const futureIn = inn.value();
  const futureOut = out.value();
  return {
    start: e.estimated,
    projected: e.estimated === null ? null : new MoneySum().add(e.estimated).add(futureIn).add(futureOut).value(),
    futureIn,
    futureOut,
    unknownExcluded,
    carried: { count: carried.count, amount: carried.sum.value() },
    possiblyIncluded: { count: maybe.count, amount: maybe.sum.value() },
  };
}

/** Balance at the end of a past date: the snapshot in force then + confirmed movements after it; null when none. */
export function balanceAt(snaps: readonly Snapshot[], movements: readonly BalanceMovement[], date: IsoDate): number | null {
  const s = snapshotAt(snaps, date);
  if (!s) return null;
  const sum = new MoneySum().add(s.amount);
  for (const m of movements) {
    if (m.certainty !== "confirmed" || m.date === null) continue;
    if (compareDates(m.date, s.date) > 0 && compareDates(m.date, date) <= 0) sum.add(m.amount);
  }
  return sum.value();
}

// ───────────────────────────── month-end balances ─────────────────────────────
//
// D-025 (replaces D-024 (2)): the balance at the end of a month is a value
// *at* the last day of the month, whatever day it was typed in.
//
// - **Declared (exact)**: an active declaration whose effective date is the
//   last day of the month — possibly entered afterwards (retrospectively).
// - **Estimated**: the latest declaration before the month end + the
//   account's confirmed movements after it up to the month end; its gaps
//   (movements of unknown date, unconfirmed debits, days without an imported
//   statement, an old declaration) keep it partial or unreliable — never
//   presented as declared.
// - **Unknown**: nothing declared on or before the month end (never 0).
//
// The 5-day threshold only qualifies the freshness of the declaration an
// estimate starts from (`recent`); it never turns an estimate into a
// month-end declaration.

/** An estimate starting from a declaration at most this many days before the month end is « récent ». */
export const MONTH_END_FRESH_DAYS = 5;

export type MonthEndBasis = "declared" | "estimated" | "unknown";
export type MonthEndReliability = "exact" | "complete" | "partial" | "unreliable" | "unknown";

export interface MonthEndBalance {
  /** Balance at the end of the month's last day; null = unknown. */
  amount: number | null;
  basis: MonthEndBasis;
  reliability: MonthEndReliability;
  /** The declaration it rests on (its effective date and value). */
  base: { date: IsoDate; amount: number } | null;
  /** Days between that declaration and the month end (0 = declared for that day). */
  ageDays: number | null;
  /** The declaration is at most MONTH_END_FRESH_DAYS before the month end (freshness only). */
  recent: boolean;
  /** Confirmed movements added to the declaration. */
  included: number;
  gaps: Estimate["gaps"];
}

/** The last day of [from, to] reached without a gap by the periods (null: `from` itself is not covered; `to` when there is nothing to cover). */
export function coveredThrough(periods: readonly { from: IsoDate; to: IsoDate }[], from: IsoDate, to: IsoDate): IsoDate | null {
  if (compareDates(from, to) > 0) return to;
  let day = from;
  let reached: IsoDate | null = null;
  for (;;) {
    const p = periods.filter((x) => compareDates(x.from, day) <= 0 && compareDates(day, x.to) <= 0).sort((a, b) => compareDates(b.to, a.to))[0];
    if (!p) return reached;
    reached = compareDates(p.to, to) >= 0 ? to : p.to;
    if (compareDates(reached, to) >= 0) return to;
    day = fromDay(dayNumber(reached) + 1);
  }
}

export function monthEndBalance(snaps: readonly Snapshot[], movements: readonly BalanceMovement[], end: IsoDate, t: Thresholds, opts: EstimateOptions = {}): MonthEndBalance {
  const s = snapshotAt(snaps, end);
  if (!s) return { amount: null, basis: "unknown", reliability: "unknown", base: null, ageDays: null, recent: false, included: 0, gaps: [{ kind: "never-declared", count: 1, amount: 0 }] };
  const base = { date: s.date, amount: s.amount };
  if (s.date === end) return { amount: s.amount, basis: "declared", reliability: "exact", base, ageDays: 0, recent: true, included: 0, gaps: [] };
  const e = estimateBalance(s, movements, end, t, opts);
  const ageDays = daysBetween(s.date, end);
  return { amount: e.estimated, basis: "estimated", reliability: e.reliability, base, ageDays, recent: ageDays <= MONTH_END_FRESH_DAYS, included: e.included, gaps: e.gaps };
}
