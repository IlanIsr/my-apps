/**
 * Monthly closing (spec §34, DECISIONS D-024): the 18 steps, their states,
 * what blocks the confirmation and the warnings to acknowledge, the five
 * month states.
 *
 * - **Blocking** (confirmation impossible): a required statement source
 *   (deferred card, bank account) with missing days in the month,
 *   unresolved statement lines of the month, critical review items of the
 *   month, an envelope deficit without resolution, an unresolved dependency
 *   on an earlier month that was never closed (an envelope carry — surplus
 *   or deficit — or a deduction from savings whose available amount earlier
 *   closings still decide; D-025).
 * - **Warnings** (allowed once explicitly acknowledged — the closing is then
 *   « avec limites acquittées », never « entièrement rapproché »): days whose
 *   coverage is unknown, coverage below 100 %, transactions without a
 *   statement line, card-bill residuals, awaiting planned operations,
 *   accounts without a month-end balance (nothing declared on or before the
 *   last day), month-end balances that are only partial or unreliable
 *   estimates (an exact declaration or a complete estimate needs no
 *   acknowledgement, D-025), loans
 *   without a confirmed outstanding in the month, stale debts, warning
 *   review items of the month.
 * - Coverage, reconciliation completeness and financial validation are
 *   three separate indicators (`indicators`).
 *
 * An acknowledgement covers the exact content of a warning (`fingerprint`):
 * when the warning changes (another account missing, a different count), it
 * needs a new acknowledgement. Pure and client-safe.
 */
import type { Agorot } from "./money";
import type { QualityItem } from "./quality";

export const CLOSING_STEPS = [
  "cards",
  "banks",
  "coverage",
  "recon",
  "recurring",
  "balances",
  "commitments",
  "critical",
  "warnings",
  "budgets",
  "envelopes",
  "allocations",
  "savings",
  "summary",
  "notes",
  "confirm",
  "report",
  "email",
] as const;
export type StepKey = (typeof CLOSING_STEPS)[number];

/** Steps before the confirmation (they make the progress). */
export const PREPARATION_STEPS: readonly StepKey[] = CLOSING_STEPS.slice(0, 15);
/** Steps that need an explicit « revu ». */
export const REVIEW_STEPS = ["budgets", "envelopes", "allocations", "savings", "summary"] as const;
export type ReviewStep = (typeof REVIEW_STEPS)[number];

export type StepState = "done" | "auto" | "block" | "warn" | "ack" | "todo" | "opt" | "after" | "off" | "failed";

export type BlockKind = "missing-statement" | "unresolved-lines" | "critical-items" | "deficit-resolution" | "previous-month-open" | "blocking-steps" | "not-closable";

export type WarningKind =
  | "unknown-coverage"
  | "coverage-below"
  | "unreconciled"
  | "bill-residual"
  | "awaiting"
  | "missing-balance"
  | "balance-estimated"
  | "loan-unconfirmed"
  | "repayment-unallocated"
  | "debt-stale"
  | "review-warnings";

export interface ClosingWarning {
  /** `<step>:<kind>` — what an acknowledgement refers to. */
  key: string;
  step: StepKey;
  kind: WarningKind;
  /** Names concerned (accounts, sources, rules) — for the wording and the report. */
  names: string[];
  count: number;
  amount: Agorot | null;
  percent: number | null;
  fingerprint: string;
}

export interface ClosingAckRef {
  key: string;
  fingerprint: string;
  at: string;
}

export interface SourceFact {
  key: string;
  name: string;
  kind: "card" | "bank";
  deferred: boolean;
  /** Days of the month: required and missing / unknown (undetermined requirement start included). */
  missing: number;
  unknown: number;
  required: boolean;
}

export type MonthStatus = "open" | "in_progress" | "closed" | "revalidate";
export type ClosingKind = "open" | "progress" | "closed" | "closed_lim" | "revalidate";

export interface ClosingFacts {
  month: string;
  /** `historical`: a month before active tracking began (D-048) — reviewed, never closed. */
  closable: { ok: true } | { ok: false; reason: "not-over" | "before-history" | "partial-history" | "historical" };
  status: MonthStatus;
  sources: SourceFact[];
  coverage: { ratio: number | null; missing: number; unknown: number };
  unresolvedLines: number;
  unreconciled: { count: number; amount: Agorot };
  billResiduals: { count: number; amount: Agorot };
  awaiting: { names: string[]; count: number; amount: Agorot };
  /** Liquid accounts with nothing declared on or before the month end (balance unknown). */
  missingBalances: string[];
  /** Liquid accounts whose month-end balance is an estimate that is not complete (D-025). */
  estimatedBalances: { name: string; reliability: "partial" | "unreliable" }[];
  unconfirmedLoans: string[];
  /**
   * Loan payments of the month recorded without their split (D-046): identified, reconciled, in the cash flow — only
   * their allocation is unknown. A limitation to acknowledge, never a block: nothing remains to be found.
   */
  unallocatedRepayments: { names: string[]; count: number; amount: Agorot };
  staleDebts: string[];
  review: { critical: QualityItem[]; warnings: QualityItem[] };
  /**
   * `carryPending`: an envelope's carry (surplus or deficit) depends on the
   * previous month's closing, not done yet; `savingsPending`: the month
   * deducts from savings while an earlier month with envelopes is not
   * closed (the savings available are not known yet).
   */
  envelopes: { count: number; needsResolution: string[]; carryPending: boolean; savingsPending: boolean };
  budgets: { count: number };
  reviewed: Partial<Record<ReviewStep, string>>;
  acks: readonly ClosingAckRef[];
  notes: string | null;
  report: { status: "queued" | "ready" | "failed" } | null;
  email: { auto: boolean; state: "none" | "pending" | "sent" | "failed" | "blocked" } | null;
}

export interface Step {
  key: StepKey;
  state: StepState;
  blocks: BlockKind[];
  warnings: ClosingWarning[];
}

function warning(step: StepKey, kind: WarningKind, parts: { names?: string[]; count?: number; amount?: Agorot | null; percent?: number | null; detail?: string }): ClosingWarning {
  const names = [...(parts.names ?? [])].sort();
  const count = parts.count ?? names.length;
  const amount = parts.amount ?? null;
  const percent = parts.percent ?? null;
  const fp = [kind, names.join(","), count, amount ?? "", percent ?? ""];
  // (a detail that changes what is acknowledged, e.g. an estimate's reliability)
  if (parts.detail) fp.push(parts.detail);
  return { key: `${step}:${kind}`, step, kind, names, count, amount, percent, fingerprint: fp.join("|") };
}

/** A warning is acknowledged when an acknowledgement of the same content exists. */
export function isAcknowledged(w: ClosingWarning, acks: readonly ClosingAckRef[]): boolean {
  return acks.some((a) => a.key === w.key && a.fingerprint === w.fingerprint);
}

/** The 18 steps as the data stands. */
export function closingSteps(f: ClosingFacts): Step[] {
  const out: Step[] = [];
  const closed = f.status === "closed";
  const acked = (ws: ClosingWarning[]) => ws.every((w) => isAcknowledged(w, f.acks));
  const push = (key: StepKey, state: StepState, blocks: BlockKind[] = [], warnings: ClosingWarning[] = []) => out.push({ key, state, blocks, warnings });
  const withWarnings = (key: StepKey, blocks: BlockKind[], warnings: ClosingWarning[], whenClean: StepState) =>
    push(key, blocks.length ? "block" : warnings.length ? (acked(warnings) ? "ack" : "warn") : whenClean, blocks, warnings);

  // 1–2 statements of the required sources
  const unknownCoverage: ClosingWarning[] = [];
  for (const kind of ["card", "bank"] as const) {
    const key: StepKey = kind === "card" ? "cards" : "banks";
    const srcs = f.sources.filter((s) => s.kind === kind && s.required && (kind === "bank" || s.deferred));
    const missing = srcs.filter((s) => s.missing > 0);
    const unknown = srcs.filter((s) => s.missing === 0 && s.unknown > 0);
    const ws = unknown.length ? [warning(key, "unknown-coverage", { names: unknown.map((s) => s.name), count: unknown.reduce((a, s) => a + s.unknown, 0) })] : [];
    unknownCoverage.push(...ws);
    withWarnings(key, missing.length ? ["missing-statement"] : [], ws, srcs.length ? "done" : "auto");
  }
  // 3 coverage — no ratio means nothing is known to be required; when days of unknown requirement remain, that is not
  // « nothing to do » (REAL-047): the step waits with the statement steps' warnings, which are the ones to acknowledge
  const pct = f.coverage.ratio === null ? null : Math.floor(f.coverage.ratio * 100);
  const undetermined = pct === null && unknownCoverage.length > 0;
  withWarnings(
    "coverage",
    [],
    pct !== null && pct < 100 ? [warning("coverage", "coverage-below", { percent: pct, count: f.coverage.missing + f.coverage.unknown })] : [],
    undetermined ? (acked(unknownCoverage) ? "ack" : "warn") : pct === null ? "auto" : "done",
  );
  // 4 reconciliation
  withWarnings(
    "recon",
    f.unresolvedLines > 0 ? ["unresolved-lines"] : [],
    [
      ...(f.unreconciled.count ? [warning("recon", "unreconciled", { count: f.unreconciled.count, amount: f.unreconciled.amount })] : []),
      ...(f.billResiduals.count ? [warning("recon", "bill-residual", { count: f.billResiduals.count, amount: f.billResiduals.amount })] : []),
    ],
    "done",
  );
  // 5 planned operations
  withWarnings("recurring", [], f.awaiting.count ? [warning("recurring", "awaiting", { names: f.awaiting.names, count: f.awaiting.count, amount: f.awaiting.amount })] : [], "auto");
  // 6 month-end balances
  const estimated = [...f.estimatedBalances].sort((a, b) => a.name.localeCompare(b.name));
  withWarnings(
    "balances",
    [],
    [
      ...(f.missingBalances.length ? [warning("balances", "missing-balance", { names: f.missingBalances })] : []),
      ...(estimated.length ? [warning("balances", "balance-estimated", { names: estimated.map((e) => e.name), detail: estimated.map((e) => e.reliability).join(",") })] : []),
    ],
    "done",
  );
  // 7 loans, debts, receivables
  withWarnings(
    "commitments",
    [],
    [
      ...(f.unconfirmedLoans.length ? [warning("commitments", "loan-unconfirmed", { names: f.unconfirmedLoans })] : []),
      ...(f.unallocatedRepayments.count ? [warning("commitments", "repayment-unallocated", { names: f.unallocatedRepayments.names, count: f.unallocatedRepayments.count, amount: f.unallocatedRepayments.amount })] : []),
      ...(f.staleDebts.length ? [warning("commitments", "debt-stale", { names: f.staleDebts })] : []),
    ],
    "done",
  );
  // 8 critical inconsistencies
  push("critical", f.review.critical.length ? "block" : "done", f.review.critical.length ? ["critical-items"] : []);
  // 9 acknowledge the remaining warnings (everything above + warning review items)
  const reviewWarnings = f.review.warnings.length ? [warning("warnings", "review-warnings", { names: f.review.warnings.map((i) => i.key), count: f.review.warnings.length })] : [];
  const all = [...out.flatMap((s) => s.warnings), ...reviewWarnings];
  push("warnings", all.length ? (acked(all) ? "ack" : "warn") : "auto", [], reviewWarnings);
  // 10–14 reviews
  const review = (key: ReviewStep, applicable: boolean, blocks: BlockKind[] = []) => push(key, blocks.length ? "block" : !applicable ? "auto" : f.reviewed[key] ? "done" : "todo", blocks);
  review("budgets", f.budgets.count > 0);
  review("envelopes", f.envelopes.count > 0, f.envelopes.carryPending || f.envelopes.savingsPending ? ["previous-month-open"] : []);
  review("allocations", f.envelopes.count > 0, f.envelopes.needsResolution.length ? ["deficit-resolution"] : []);
  review("savings", true);
  review("summary", true);
  // 15 notes
  push("notes", f.notes && f.notes.trim() ? "done" : "opt");
  // 16 confirm
  const prep = out.filter((s) => (PREPARATION_STEPS as readonly StepKey[]).includes(s.key));
  const blocking = prep.filter((s) => s.state === "block");
  push("confirm", closed ? "done" : !f.closable.ok ? "block" : blocking.length ? "block" : "todo", !f.closable.ok ? ["not-closable"] : blocking.length ? ["blocking-steps"] : []);
  // 17 report, 18 email
  const confirmed = f.status === "closed";
  push("report", !confirmed || !f.report ? "after" : f.report.status === "ready" ? "done" : f.report.status === "failed" ? "failed" : "after");
  push(
    "email",
    !f.email || (!f.email.auto && f.email.state === "none") ? "off" : f.email.state === "sent" ? "done" : f.email.state === "failed" || f.email.state === "blocked" ? "failed" : "after",
  );
  return out;
}

const COUNTS_AS_DONE: readonly StepState[] = ["done", "auto", "ack", "opt"];

export function closingProgress(steps: readonly Step[]): { done: number; total: number } {
  const prep = steps.filter((s) => (PREPARATION_STEPS as readonly StepKey[]).includes(s.key));
  return { done: prep.filter((s) => COUNTS_AS_DONE.includes(s.state)).length, total: prep.length };
}

/** Whether the month can be confirmed now, and why not. */
export function confirmability(steps: readonly Step[], closable: ClosingFacts["closable"]): { ok: boolean; blocking: StepKey[]; pending: StepKey[] } {
  const prep = steps.filter((s) => (PREPARATION_STEPS as readonly StepKey[]).includes(s.key));
  const blocking = prep.filter((s) => s.state === "block").map((s) => s.key);
  const pending = prep.filter((s) => s.state === "warn" || s.state === "todo").map((s) => s.key);
  return { ok: closable.ok && !blocking.length && !pending.length, blocking, pending };
}

/** Every warning of the closing (to acknowledge, then frozen in the snapshot). */
export function closingWarnings(steps: readonly Step[]): ClosingWarning[] {
  return steps.flatMap((s) => s.warnings);
}

/** « limited » as soon as one warning was acknowledged; otherwise fully reconciled. */
export function closingQuality(steps: readonly Step[]): "reconciled" | "limited" {
  return closingWarnings(steps).length ? "limited" : "reconciled";
}

/**
 * Statement applicability of a month (D-027), from its coverage indicator
 * (live or frozen) — the statement requirements the user set, never a new
 * requirement: `required` (some source had required days), `unknown` (days
 * whose requirement is undetermined — already a warning to acknowledge),
 * `none` (no statement was required: e.g. a cash-only month).
 */
export type StatementScope = "required" | "none" | "unknown";

export function statementScope(coverage: { ratio: number | null; unknown: number }): StatementScope {
  if (coverage.unknown > 0) return "unknown";
  return coverage.ratio === null ? "none" : "required";
}

/**
 * How a closed month is worded (the state keeps its five-state key, D-027):
 * « entièrement rapproché » only when statements were required and all of
 * them were imported and reconciled; with no statement required it is closed
 * « sans relevé requis » (nothing was reconciled, nothing is claimed);
 * acknowledged limitations stay « avec limites acquittées ».
 */
export type ClosedAs = "reconciled" | "no-statements" | "unverified" | "limited";

export function closedAs(quality: "reconciled" | "limited", scope: StatementScope): ClosedAs {
  if (quality === "limited") return "limited";
  return scope === "required" ? "reconciled" : scope === "none" ? "no-statements" : "unverified";
}

/** The five month states (design CLOSING_STATES). */
export function closingKind(status: MonthStatus, quality: "reconciled" | "limited" | null): ClosingKind {
  if (status === "open") return "open";
  if (status === "in_progress") return "progress";
  if (status === "revalidate") return "revalidate";
  return quality === "limited" ? "closed_lim" : "closed";
}

/** The structural mark of `fin.closing_touch` ('0000-01'): every closed month becomes dependent. */
export const STRUCTURAL_TOUCH = "0000-01";

/**
 * QA11-07 — what a change touching `touches` (months, as `fin.closing_touch`
 * receives them) does to the closed months, by the same rule as the database
 * (D-025): a closed month equal to a touched month is invalidated directly;
 * a later closed month becomes dependent (re-checked automatically, restored
 * if its validated content is unchanged). Previews use it so they announce
 * exactly what the triggers will do.
 */
export function closingTouchImpact(touches: readonly string[], closed: readonly string[]): { direct: string[]; dependent: string[] } {
  const ts = [...new Set(touches)];
  if (!ts.length) return { direct: [], dependent: [] };
  const first = ts.reduce((a, b) => (a < b ? a : b));
  const months = [...new Set(closed)].sort();
  const direct = months.filter((m) => ts.includes(m));
  return { direct, dependent: months.filter((m) => m > first && !direct.includes(m)) };
}
