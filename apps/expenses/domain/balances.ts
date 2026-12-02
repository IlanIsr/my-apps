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
 *   counted.
 * - **Historical**: snapshot at or before the date + confirmed movements
 *   after it; no snapshot → unknown (never today's balance).
 */
import { MoneySum } from "./money";
import { type IsoDate, compareDates, daysBetween } from "./dates";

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
  futureIn: number;
  futureOut: number;
  /** Future movements left out because their date is unknown. */
  unknownExcluded: number;
}

/** Estimated balance + movements dated after today up to `until` (expected or confirmed). */
export function projectBalance(e: Estimate, movements: readonly BalanceMovement[], today: IsoDate, until: IsoDate): Projection {
  const inn = new MoneySum();
  const out = new MoneySum();
  let unknownExcluded = 0;
  for (const m of movements) {
    if (m.date === null) {
      unknownExcluded++;
      continue;
    }
    if (compareDates(m.date, today) <= 0 || compareDates(m.date, until) > 0) continue;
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
