/**
 * Financial configuration versioned by effective month (spec §14.6,
 * design §12, P26). Client-safe, pure.
 *
 * A configuration (budget amount, envelope policy, card debit day…) is a
 * list of versions, each effective from a month (`YYYY-MM`) until the next
 * one. A month reads the version in force *in that month*: a past month
 * never uses the current value, and a month before the first version has no
 * configuration at all (unknown — never borrowed from later).
 *
 * A change is applied from the current month by default, from next month,
 * or from a chosen month. A change effective in the past rewrites the
 * figures of the months until the next version: those months are returned
 * so the caller can require an impact preview and mark closed months for
 * revalidation.
 */

import { type IsoDate, type IsoMonth, financialToday, isIsoMonth, monthOf, monthsBetween, shiftMonth } from "./dates";

export class ConfigHistoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigHistoryError";
  }
}

export interface Versioned {
  effectiveMonth: IsoMonth;
}

function sorted<T extends Versioned>(versions: readonly T[]): T[] {
  const out = [...versions].sort((a, b) => (a.effectiveMonth < b.effectiveMonth ? -1 : a.effectiveMonth > b.effectiveMonth ? 1 : 0));
  for (let i = 1; i < out.length; i++) {
    if (out[i]!.effectiveMonth === out[i - 1]!.effectiveMonth) {
      throw new ConfigHistoryError(`two versions effective in ${out[i]!.effectiveMonth}`);
    }
  }
  return out;
}

/** The version in force during `month`, or null if none was in force yet. */
export function versionAt<T extends Versioned>(versions: readonly T[], month: IsoMonth): T | null {
  let found: T | null = null;
  for (const v of sorted(versions)) {
    if (v.effectiveMonth <= month) found = v;
    else break;
  }
  return found;
}

export type EffectiveFrom = { mode: "current" } | { mode: "next" } | { mode: "custom"; month: IsoMonth };

/** The month a change takes effect from, given today's business date. */
export function effectiveMonthFor(from: EffectiveFrom, today: IsoDate): IsoMonth {
  const current = monthOf(today);
  switch (from.mode) {
    case "current":
      return current;
    case "next":
      return shiftMonth(current, 1);
    case "custom":
      if (!isIsoMonth(from.month)) throw new ConfigHistoryError("not a month");
      return from.month;
  }
}

export interface VersionChangePlan {
  effectiveMonth: IsoMonth;
  /** The existing version with the same effective month, replaced rather than duplicated. */
  replaces: IsoMonth | null;
  /** Past months (before the current one) whose configuration this change modifies. */
  affectedPastMonths: IsoMonth[];
}

/**
 * What a new version effective from `effectiveMonth` changes, seen from the
 * current month `currentMonth`.
 */
export function planVersionChange<T extends Versioned>(
  versions: readonly T[],
  effectiveMonth: IsoMonth,
  currentMonth: IsoMonth,
): VersionChangePlan {
  if (!isIsoMonth(effectiveMonth) || !isIsoMonth(currentMonth)) throw new ConfigHistoryError("not a month");
  const all = sorted(versions);
  const replaces = all.some((v) => v.effectiveMonth === effectiveMonth) ? effectiveMonth : null;
  const next = all.find((v) => v.effectiveMonth > effectiveMonth)?.effectiveMonth;
  const affected: IsoMonth[] = [];
  const end = next && next < currentMonth ? next : currentMonth; // exclusive
  for (let m = effectiveMonth, i = 0; m < end && i <= monthsBetween(effectiveMonth, end); m = shiftMonth(m, 1), i++) {
    affected.push(m);
  }
  return { effectiveMonth, replaces, affectedPastMonths: affected };
}

// ───────────────────── archiving never rewrites history ─────────────────────
//
// Archiving hides a configuration from now on; the months before it keep
// it (DECISIONS D-025). Two kinds of things are archived:
//
// - a **plan** (budget, envelope, goal) is monthly: archived during month X,
//   it no longer applies from X (like ending it from the current month) and
//   still applies to every month before X;
// - a **real object** (account, card, loan, debt, receivable) existed during
//   the month it was archived in: it still counts for X and the months
//   before, and from X + 1 on it is gone.

/** The month (financial calendar) an archive happened in, or null when not archived. */
export function archiveMonth(archivedAt: Date | string | null | undefined): IsoMonth | null {
  if (!archivedAt) return null;
  return monthOf(financialToday(typeof archivedAt === "string" ? new Date(archivedAt) : archivedAt));
}

/** A plan (budget, envelope, goal) applies in `month` unless it was archived in that month or before. */
export function planActiveIn(archivedAt: Date | string | null | undefined, month: IsoMonth): boolean {
  const a = archiveMonth(archivedAt);
  return a === null || month < a;
}

/** A real object (account, card, commitment) still exists in `month` unless it was archived before that month. */
export function objectActiveIn(archivedAt: Date | string | null | undefined, month: IsoMonth): boolean {
  const a = archiveMonth(archivedAt);
  return a === null || month <= a;
}
