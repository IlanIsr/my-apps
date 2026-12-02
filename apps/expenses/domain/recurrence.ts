/**
 * Recurring operations (spec §13, design P13 / IMPL_REF §6.6): pure date
 * rules. A rule never creates a transaction; it produces expected
 * occurrences that the user confirms, matches or ignores.
 *
 * - Frequencies: w1 weekly, m1 monthly, m2 every 2 months, m3 quarterly,
 *   y1 yearly, custom (every N days / weeks / months).
 * - Month-based dates are always computed from the anchor (k × months,
 *   clamped to the month's last day), so the anchor day comes back after a
 *   shorter month (31 Jan → 28 Feb → 31 Mar).
 * - A rule changes through versions effective from a date: each version
 *   produces its dates from its own anchor inside [effective, next effective).
 */
import { type IsoDate, addDays, compareDates, dayOfMonth, daysInMonth, monthOf, shiftMonth } from "./dates";

export const FREQUENCIES = ["w1", "m1", "m2", "m3", "y1", "custom"] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export interface Schedule {
  frequency: Frequency;
  /** Start date: no occurrence before it. */
  anchor: IsoDate;
  /**
   * Month-based rules: the day of the month (1–31, clamped to shorter
   * months and restored after them); null = the start date's day.
   */
  day: number | null;
  /** Custom frequency: every `every` `unit`s. */
  every: number;
  unit: "day" | "week" | "month";
  /** Last possible due date (inclusive), or none. */
  end: IsoDate | null;
}

const MONTHS: Partial<Record<Frequency, number>> = { m1: 1, m2: 2, m3: 3, y1: 12 };

function monthStep(s: Schedule): number | null {
  const months = MONTHS[s.frequency];
  if (months) return months;
  if (s.frequency === "custom" && s.unit === "month") {
    if (!Number.isInteger(s.every) || s.every < 1) throw new RangeError("every");
    return s.every;
  }
  return null;
}

/** Month-based: the k-th candidate date counted from the start month (may precede the start for k = 0). */
function monthCandidate(s: Schedule, step: number, k: number): IsoDate {
  const day = s.day ?? dayOfMonth(s.anchor);
  if (!Number.isInteger(day) || day < 1 || day > 31) throw new RangeError("day");
  const month = shiftMonth(monthOf(s.anchor), k * step);
  return `${month}-${String(Math.min(day, daysInMonth(month))).padStart(2, "0")}`;
}

/** The k-th due date (k ≥ 0): month-based dates keep their day of the month whatever the month lengths. */
export function nthDate(s: Schedule, k: number): IsoDate {
  if (!Number.isInteger(k) || k < 0) throw new RangeError("k");
  const step = monthStep(s);
  if (step !== null) {
    const shift = compareDates(monthCandidate(s, step, 0), s.anchor) < 0 ? 1 : 0;
    return monthCandidate(s, step, k + shift);
  }
  if (s.frequency === "w1") return addDays(s.anchor, 7 * k);
  if (!Number.isInteger(s.every) || s.every < 1) throw new RangeError("every");
  return addDays(s.anchor, (s.unit === "week" ? 7 : 1) * s.every * k);
}

/** Due dates in [from, to] (inclusive), never before the anchor nor after the end date. */
export function datesBetween(s: Schedule, from: IsoDate, to: IsoDate): IsoDate[] {
  const out: IsoDate[] = [];
  const last = s.end && compareDates(s.end, to) < 0 ? s.end : to;
  for (let k = 0; k < 10_000; k++) {
    const d = nthDate(s, k);
    if (compareDates(d, last) > 0) break;
    if (compareDates(d, from) >= 0) out.push(d);
  }
  return out;
}

export interface VersionedSchedule {
  effectiveDate: IsoDate;
  schedule: Schedule;
}

/** Occurrence dates of a versioned rule in [from, to], with the version in force. */
export function occurrencesFor(versions: readonly VersionedSchedule[], from: IsoDate, to: IsoDate): { date: IsoDate; version: number }[] {
  const sorted = versions.map((v, i) => ({ v, i })).sort((a, b) => compareDates(a.v.effectiveDate, b.v.effectiveDate));
  const out: { date: IsoDate; version: number }[] = [];
  sorted.forEach(({ v, i }, n) => {
    const next = sorted[n + 1]?.v.effectiveDate;
    const lo = compareDates(v.effectiveDate, from) > 0 ? v.effectiveDate : from;
    const hi = next && compareDates(addDays(next, -1), to) < 0 ? addDays(next, -1) : to;
    if (compareDates(lo, hi) > 0) return;
    for (const date of datesBetween(v.schedule, lo, hi)) out.push({ date, version: i });
  });
  return out.sort((a, b) => compareDates(a.date, b.date));
}

export type OccurrenceState = "upcoming" | "awaiting" | "confirmed" | "ignored";

/** Upcoming until its due date, then awaiting confirmation until confirmed (or matched) or ignored. */
export function occurrenceState(o: { dueDate: IsoDate; resolution: "confirmed" | "ignored" | null }, today: IsoDate): OccurrenceState {
  if (o.resolution) return o.resolution;
  return compareDates(o.dueDate, today) > 0 ? "upcoming" : "awaiting";
}
