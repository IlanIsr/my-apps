/**
 * SET-06 — the budget of a category merge (client-safe, pure).
 *
 * Budgets are versioned by effective month. A merge takes effect from one
 * month M (the month of the merge): every version before M stays as it was,
 * for both categories (history kept). From M on:
 *
 * - only the target has an applicable budget → it is kept unchanged;
 * - only the source has one → the target takes it over (its version at M and
 *   every later one), unchanged;
 * - both have one → a conflict the user resolves explicitly (never
 *   preselected): combine (target + source at M and at every later change of
 *   either, so future-dated versions are carried, not lost), keep only the
 *   target's (the source's later versions are listed as not applied), or a
 *   custom amount from M (the target's later versions stay scheduled and are
 *   listed).
 *
 * The source's budget ends at M (archived, its versions kept for history).
 */
import type { BudgetVersion, Pace } from "./budgets";
import { versionAt } from "./config-history";
import type { IsoMonth } from "./dates";

export type BudgetSituation = "none" | "target_only" | "source_only" | "conflict";
export type BudgetChoice = { kind: "combine" } | { kind: "keep_target" } | { kind: "custom"; amount: number; pace: Pace };
export const BUDGET_CHOICES = ["combine", "keep_target", "custom"] as const;

/** A budget has an applicable configuration from `month` when it has an amount at `month` or a later version with one. */
export function applicableFrom(versions: readonly BudgetVersion[] | null, month: IsoMonth): boolean {
  if (!versions?.length) return false;
  if ((versionAt(versions, month)?.amount ?? null) !== null) return true;
  return versions.some((v) => v.effectiveMonth > month && v.amount !== null);
}

export function budgetSituation(source: readonly BudgetVersion[] | null, target: readonly BudgetVersion[] | null, month: IsoMonth): BudgetSituation {
  const s = applicableFrom(source, month);
  const t = applicableFrom(target, month);
  return s && t ? "conflict" : s ? "source_only" : t ? "target_only" : "none";
}

/** The versions of a budget that apply from `month` on: the one in force at `month` (re-dated to `month`) and the later ones. */
export function fromMonth(versions: readonly BudgetVersion[] | null, month: IsoMonth): BudgetVersion[] {
  if (!versions?.length) return [];
  const at = versionAt(versions, month);
  const later = versions.filter((v) => v.effectiveMonth > month).sort((a, b) => (a.effectiveMonth < b.effectiveMonth ? -1 : 1));
  return [...(at ? [{ ...at, effectiveMonth: month }] : []), ...later];
}

/** Consecutive versions with the same amount and pace say nothing new: keep the first. */
function collapse(vs: BudgetVersion[]): BudgetVersion[] {
  return vs.filter((v, i) => i === 0 || v.amount !== vs[i - 1]!.amount || v.pace !== vs[i - 1]!.pace);
}

export interface BudgetMergeResult {
  /** The target's budget from `month` on (what statistics and closings will read). */
  versions: BudgetVersion[];
  /** Later versions of the source not carried into the result (shown before confirmation). */
  notApplied: BudgetVersion[];
  /** Later versions of the target that still apply after a custom amount (shown before confirmation). */
  stillScheduled: BudgetVersion[];
}

/**
 * The target's resulting budget from `month`. `choice` is required for a
 * conflict and ignored otherwise (the single budget is kept).
 */
export function mergedBudget(source: readonly BudgetVersion[] | null, target: readonly BudgetVersion[] | null, month: IsoMonth, choice: BudgetChoice | null): BudgetMergeResult {
  const situation = budgetSituation(source, target, month);
  const s = fromMonth(source, month);
  const t = fromMonth(target, month);
  if (situation === "none") return { versions: [], notApplied: [], stillScheduled: [] };
  if (situation === "target_only") return { versions: t, notApplied: [], stillScheduled: [] };
  if (situation === "source_only") return { versions: s, notApplied: [], stillScheduled: [] };
  if (!choice) throw new Error("a budget conflict needs an explicit choice");
  if (choice.kind === "keep_target") return { versions: t, notApplied: s.filter((v) => v.effectiveMonth > month), stillScheduled: [] };
  if (choice.kind === "custom") {
    if (!Number.isSafeInteger(choice.amount) || choice.amount < 0) throw new Error("invalid custom amount");
    const later = t.filter((v) => v.effectiveMonth > month);
    return { versions: [{ effectiveMonth: month, amount: choice.amount, pace: choice.pace }, ...later], notApplied: s.filter((v) => v.effectiveMonth > month), stillScheduled: later };
  }
  // combine: at M and at every later change of either budget, the two amounts in force added up
  const points = [...new Set([month, ...s.map((v) => v.effectiveMonth), ...t.map((v) => v.effectiveMonth)])].filter((m) => m >= month).sort();
  const out = points.map((p): BudgetVersion => {
    const sv = versionAt(s, p);
    const tv = versionAt(t, p);
    const sa = sv?.amount ?? null;
    const ta = tv?.amount ?? null;
    const amount = sa === null && ta === null ? null : (sa ?? 0) + (ta ?? 0);
    const pace: Pace = ta !== null ? tv!.pace : sa !== null ? sv!.pace : (tv?.pace ?? sv?.pace ?? "linear");
    return { effectiveMonth: p, amount, pace };
  });
  return { versions: collapse(out), notApplied: [], stillScheduled: [] };
}

export type EnvelopeSituation = "none" | "same" | "target_only" | "source_only" | "conflict";
export type EnvelopeChoice = "keep_target" | "use_source" | "none";

/**
 * Envelope membership (not versioned: it applies to every month): the
 * merged purchases are funded by the target's envelope. A source envelope
 * the target does not share needs an explicit choice — the target joins it,
 * keeps its own, or stays outside envelopes — because any of them changes
 * what an envelope funds.
 */
export function envelopeSituation(source: string | null, target: string | null): EnvelopeSituation {
  if (!source && !target) return "none";
  if (source && target) return source === target ? "same" : "conflict";
  return source ? "source_only" : "target_only";
}

export function envelopeChoicesFor(s: EnvelopeSituation): EnvelopeChoice[] {
  return s === "conflict" ? ["keep_target", "use_source"] : s === "source_only" ? ["use_source", "none"] : [];
}

/** The target's envelope after the merge (null = none). */
export function mergedEnvelope(source: string | null, target: string | null, choice: EnvelopeChoice | null): string | null {
  const s = envelopeSituation(source, target);
  if (s === "none") return null;
  if (s === "same" || s === "target_only") return target;
  if (!choice || !envelopeChoicesFor(s).includes(choice)) throw new Error("an envelope difference needs an explicit choice");
  return choice === "use_source" ? source : choice === "keep_target" ? target : null;
}
