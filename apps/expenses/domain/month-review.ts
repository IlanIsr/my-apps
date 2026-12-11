/**
 * « Reviewed — incomplete history » (D-048). A month before active tracking began is never closed: its history is
 * useful and incomplete, and nothing can complete it (cash paid, a meal card, statements nobody has). The user may
 * state, explicitly, that what is available was looked at; the statement keeps — as it stood — what was known to be
 * missing. It closes nothing, reconciles nothing, produces no report, no email, no envelope movement.
 *
 * Pure and client-safe.
 */
import type { Agorot } from "./money";

export interface MonthReviewFacts {
  month: string;
  /** Statement lines of the month still waiting for a decision, by source and by the nature read from the statement. */
  pendingLines: { count: number; amount: Agorot; groups: { source: "bank" | "card"; kind: string; count: number; amount: Agorot }[] };
  /** Operations paid from a source that requires statements, with no statement line. */
  unreconciled: { count: number; amount: Agorot };
  /** Card debits not fully explained by their linked operations. */
  billResiduals: { count: number; amount: Agorot };
  /** Loan payments recorded without their split. */
  unallocatedRepayments: { count: number; amount: Agorot };
  /** Days of the required statements: missing, and of unknown requirement. */
  coverage: { ratio: number | null; missing: number; unknown: number };
  /** Accounts no statement is required for (cash, a meal card…): nothing vouches for what went through them. */
  outsideStatements: string[];
  /** Accounts whose month-end balance is unknown / only an incomplete estimate. */
  unknownBalances: string[];
  estimatedBalances: string[];
}

const sorted = (xs: readonly string[]) => [...xs].sort((a, b) => a.localeCompare(b));

/** What a review acknowledged: the same facts give the same text, whatever their order. */
export function reviewFingerprint(f: MonthReviewFacts): string {
  const groups = [...f.pendingLines.groups].sort((a, b) => a.source.localeCompare(b.source) || a.kind.localeCompare(b.kind)).map((g) => [g.source, g.kind, g.count, g.amount]);
  return JSON.stringify([
    f.month,
    [f.pendingLines.count, f.pendingLines.amount, groups],
    [f.unreconciled.count, f.unreconciled.amount],
    [f.billResiduals.count, f.billResiduals.amount],
    [f.unallocatedRepayments.count, f.unallocatedRepayments.amount],
    [f.coverage.ratio, f.coverage.missing, f.coverage.unknown],
    sorted(f.outsideStatements),
    sorted(f.unknownBalances),
    sorted(f.estimatedBalances),
  ]);
}

export type MonthReviewState = "not-reviewed" | "reviewed" | "outdated";

/** A review covers what it acknowledged: when the month's situation is another, it is outdated — never silently kept. */
export function monthReviewState(latest: { fingerprint: string } | null, facts: MonthReviewFacts): MonthReviewState {
  if (!latest) return "not-reviewed";
  return latest.fingerprint === reviewFingerprint(facts) ? "reviewed" : "outdated";
}

/** A month before active tracking began (`activeFrom`, YYYY-MM; null = every month is actively tracked). */
export const isHistoricalMonth = (month: string, activeFrom: string | null): boolean => activeFrom !== null && month < activeFrom;
