/**
 * Envelopes (spec §14.3–14.4, DECISIONS D-002 / D-007). Pure, client-safe.
 *
 * An envelope allocates money to a purpose for a month: available =
 * allocation (version in force) + what the previous month's effective
 * closing carried in (positive: a carried surplus; negative: a carried
 * deficit). Spending is what was paid from it. The remainder can be
 * negative: overspending is shown as such, never as savings.
 *
 * Closing a month makes *virtual* allocations — no expense, no income, no
 * bank movement, no actual savings:
 * - surplus policy: `savings` (default; the remainder goes to the general
 *   savings allocation), `carry_over` (added to next month), `reset`
 *   (released, allocated nowhere);
 * - deficit policy: `record_only` (default; recorded, nothing else),
 *   `carry_deficit` (next month's available reduced), `deduct_from_savings`
 *   (taken from allocated savings — never below zero: an uncovered deficit
 *   needs an explicit resolution).
 * This month's surpluses reach savings before deficits are deducted, in
 * envelope order. Re-closing recomputes the rows; the caller keeps one
 * effective revision per month, so a correction replaces (450, not 950).
 */
import type { IsoMonth } from "./dates";

export const SURPLUS_POLICIES = ["savings", "carry_over", "reset"] as const;
export const DEFICIT_POLICIES = ["record_only", "carry_deficit", "deduct_from_savings"] as const;
export type SurplusPolicy = (typeof SURPLUS_POLICIES)[number];
export type DeficitPolicy = (typeof DEFICIT_POLICIES)[number];
/** When allocated savings cannot cover a `deduct_from_savings` deficit. */
export type Resolution = "deduct_available" | "carry_deficit" | "record_only";

export interface EnvelopeVersion {
  effectiveMonth: IsoMonth;
  allocation: number;
  surplus: SurplusPolicy;
  deficit: DeficitPolicy;
}

export function envelopeMonth(v: Pick<EnvelopeVersion, "allocation">, carriedIn: number, spent: number) {
  const available = v.allocation + carriedIn;
  return { allocation: v.allocation, carriedIn, available, spent, rest: available - spent };
}

export interface ClosingInput {
  month: IsoMonth;
  /** Allocated general savings before this closing (≥ 0). */
  savingsAvailable: number;
  resolutions: Record<string, Resolution>;
  envelopes: { id: string; position: number; version: Omit<EnvelopeVersion, "effectiveMonth"> & { effectiveMonth?: IsoMonth }; carriedIn: number; spent: number }[];
}

export interface EnvelopeClosingRow {
  envelopeId: string;
  allocation: number;
  carriedIn: number;
  spent: number;
  rest: number;
  surplus: SurplusPolicy;
  deficit: DeficitPolicy;
  /** Surplus allocated to general savings. */
  toSavings: number;
  /** Carried into next month: + surplus (carry_over), − deficit (carry_deficit). */
  carryOut: number;
  /** Surplus released (reset). */
  released: number;
  /** Overspending (≥ 0), always recorded. */
  overspent: number;
  /** Part of the deficit taken from allocated savings. */
  deducted: number;
  /** Part of the deficit only recorded. */
  recorded: number;
  resolution: Resolution | null;
}

export interface ClosingResult {
  rows: EnvelopeClosingRow[];
  /** Change of allocated savings made by this closing. */
  savingsDelta: number;
  /** Deductions that savings cannot cover without a resolution. */
  needsResolution: { envelopeId: string; deficit: number; available: number }[];
}

export function closeEnvelopes(input: ClosingInput): ClosingResult {
  const envs = [...input.envelopes].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const rows: EnvelopeClosingRow[] = envs.map((e) => {
    const m = envelopeMonth(e.version, e.carriedIn, e.spent);
    const surplus = Math.max(0, m.rest);
    const overspent = Math.max(0, -m.rest);
    return {
      envelopeId: e.id,
      allocation: m.allocation,
      carriedIn: m.carriedIn,
      spent: m.spent,
      rest: m.rest,
      surplus: e.version.surplus,
      deficit: e.version.deficit,
      toSavings: e.version.surplus === "savings" ? surplus : 0,
      carryOut: e.version.surplus === "carry_over" ? surplus : e.version.deficit === "carry_deficit" ? -overspent : 0,
      released: e.version.surplus === "reset" ? surplus : 0,
      overspent,
      deducted: 0,
      recorded: e.version.deficit === "record_only" ? overspent : 0,
      resolution: null,
    };
  });
  let available = input.savingsAvailable + rows.reduce((s, r) => s + r.toSavings, 0);
  const needsResolution: ClosingResult["needsResolution"] = [];
  for (const r of rows) {
    if (r.deficit !== "deduct_from_savings" || r.overspent === 0) continue;
    if (available >= r.overspent) {
      r.deducted = r.overspent;
      available -= r.overspent;
      continue;
    }
    const res = input.resolutions[r.envelopeId];
    r.resolution = res ?? null;
    if (!res) {
      needsResolution.push({ envelopeId: r.envelopeId, deficit: r.overspent, available });
      r.recorded = r.overspent;
    } else if (res === "deduct_available") {
      r.deducted = available;
      r.recorded = r.overspent - available;
      available = 0;
    } else if (res === "carry_deficit") {
      r.carryOut = -r.overspent;
    } else {
      r.recorded = r.overspent;
    }
  }
  const savingsDelta = rows.reduce((s, r) => s + r.toSavings - r.deducted, 0);
  return { rows, savingsDelta, needsResolution };
}

const KEY_FIELDS = ["allocation", "carriedIn", "spent", "rest", "surplus", "deficit", "toSavings", "carryOut", "released", "overspent", "deducted", "recorded", "resolution"] as const;

/** Two closings of a month allocate exactly the same (no new revision needed). */
export function sameClosing(a: readonly EnvelopeClosingRow[], b: readonly EnvelopeClosingRow[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((r) => [r.envelopeId, r]));
  return a.every((r) => {
    const o = byId.get(r.envelopeId);
    return !!o && KEY_FIELDS.every((k) => r[k] === o[k]);
  });
}

export interface ClosingBasis {
  envelopeId: string;
  carriedIn: number;
  allocation: number;
  spent: number;
  surplus: SurplusPolicy;
  deficit: DeficitPolicy;
}

/**
 * What changed since a stored closing was made (carried-in amount after an
 * earlier month's correction, allocation or policy version, spending): the
 * closing is to revalidate. Empty when it still holds.
 */
export function closingDrift(stored: readonly EnvelopeClosingRow[], now: readonly ClosingBasis[]): { envelopeId: string; fields: string[] }[] {
  const out: { envelopeId: string; fields: string[] }[] = [];
  const nowById = new Map(now.map((b) => [b.envelopeId, b]));
  for (const r of stored) {
    const b = nowById.get(r.envelopeId);
    if (!b) {
      out.push({ envelopeId: r.envelopeId, fields: ["removed"] });
      continue;
    }
    const fields = (["carriedIn", "allocation", "spent", "surplus", "deficit"] as const).filter((k) => r[k] !== b[k]);
    if (fields.length) out.push({ envelopeId: r.envelopeId, fields: [...fields] });
  }
  for (const b of now) if (!stored.some((r) => r.envelopeId === b.envelopeId)) out.push({ envelopeId: b.envelopeId, fields: ["added"] });
  return out.sort((x, y) => x.envelopeId.localeCompare(y.envelopeId));
}
