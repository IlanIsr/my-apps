/**
 * Dashboard KPIs (spec §22, IMPL_REF §1, O-001). Client-safe, pure.
 *
 * Every KPI is assembled here from the canonical figures (`figures`), the
 * cash postings, budgets, balances, savings and commitments services — no
 * screen recomputes a formula. Each value says how far it can be trusted
 * (`quality`) and a missing value is `null` (shown as unknown, never 0).
 *
 * Distinct measures, never substituted for one another (U5, FD-07):
 * - `savings` (potential) = income − net expenses: an accounting surplus;
 * - `flow` = net external cash flow: money in − money out of the accounts,
 *   internal transfers excluded, loan principal included (spec §22.1);
 * - `allocated` = savings set aside by envelopes and manual allocations;
 * - `actual` = what the savings accounts hold (declared).
 */

import type { FreshnessStatus } from "../balances";
import type { IsoDate } from "../dates";
import type { Agorot } from "../money";
import { potentialSavings } from "../savings";
import type { Figures } from "./facts";
import type { ComparisonRange, Perspective, ResolvedPeriod } from "./periods";
import type { ComparisonQuality, FigureState, Tracking } from "./quality";
import { type RegisterDrill, registerHref, registerKinds } from "./drill";

export const KPI_KEYS = ["net", "income", "budget", "savings", "flow", "liquidity", "gross", "daily", "cash", "actual", "allocated", "debt", "commit"] as const;
export type KpiKey = (typeof KPI_KEYS)[number];
export const DEFAULT_KPIS: readonly KpiKey[] = ["net", "income", "budget", "savings", "flow", "liquidity"];

export interface DeclaredSum {
  /** Σ latest declared balances; null when none is declared. */
  declared: Agorot | null;
  /** Σ projected month-end balances (estimate); null when unknown. */
  projected: Agorot | null;
  accounts: number;
  /** Accounts never declared (their balance is unknown, not 0). */
  undeclared: number;
  /** Worst freshness among the declared balances. */
  freshness: FreshnessStatus | null;
  /** Age in days of the oldest declaration. */
  oldestDays: number | null;
  /**
   * Σ estimated balances (declared + known movements since), when every
   * account has one — a different figure from the sum of declarations.
   */
  estimated: Agorot | null;
  /** Worst estimate reliability (complete / partial / unreliable). */
  reliability: "complete" | "partial" | "unreliable" | null;
  /** The balances are as of this day (the period's end for a past period — never a later declaration). */
  asOf: IsoDate;
}

export interface KpiInputs {
  period: ResolvedPeriod;
  perspective: Perspective;
  state: FigureState;
  current: Figures;
  compare: { figures: Figures; quality: ComparisonQuality; range: ComparisonRange } | null;
  /** Net external cash of the period (settlement dated): confirmed, expected, unknown date. */
  flow: { confirmed: Agorot; expected: Agorot; unknown: Agorot };
  /** Σ budgets in force and spent, over the calendar months of the period (P26); null when no budget exists. */
  budget: { budgeted: Agorot; spent: Agorot; months: number } | null;
  liquidity: DeclaredSum;
  cash: DeclaredSum;
  savings: { allocated: Agorot | null; actual: DeclaredSum };
  commitments: { outstanding: Agorot | null; unknownOutstanding: number; monthly: Agorot | null; regularIncome: Agorot | null; repaidThisPeriod: Agorot };
  /** Pending refunds / reimbursements of the period (not in net, shown apart). */
  pending: Agorot;
  /** `none`: the period ends before the first recorded day — its figures are unknown, never 0. */
  tracking: Tracking;
}

export type KpiQuality = FigureState | "estimated" | "declared" | "unknown";

export interface Kpi {
  key: KpiKey;
  value: Agorot | null;
  quality: KpiQuality;
  /** Comparison with the equivalent period, when one applies. */
  compare: { value: Agorot | null; delta: Agorot | null; ratio: number | null; quality: ComparisonQuality; range: ComparisonRange } | null;
  /** Named figures for the meta line (labels in the UI). */
  meta: Record<string, number | string | null>;
  /** Where the tile leads (register with the period and filters, or a screen). */
  href: string | null;
}

function cmp(cur: Agorot, prev: Agorot, inputs: KpiInputs): Kpi["compare"] {
  const c = inputs.compare;
  if (!c) return null;
  const usable = c.quality.state !== "unavailable";
  return {
    value: usable ? prev : null,
    delta: usable ? cur - prev : null,
    ratio: usable && prev !== 0 ? (cur - prev) / Math.abs(prev) : null,
    quality: c.quality,
    range: c.range,
  };
}

function declaredQuality(s: DeclaredSum): KpiQuality {
  if (s.declared === null) return "unknown";
  if (s.undeclared > 0) return "incomplete";
  return "declared";
}

/** KPIs computed from the recorded operations (unknown before any record). */
const LEDGER_KPIS: ReadonlySet<KpiKey> = new Set(["net", "gross", "income", "savings", "flow", "daily", "budget"]);

export function buildKpi(key: KpiKey, i: KpiInputs): Kpi {
  if (i.tracking === "none" && LEDGER_KPIS.has(key)) return { key, value: null, quality: "unknown", compare: null, meta: {}, href: null };
  const f = i.current;
  const base: RegisterDrill = { from: i.period.from, to: i.period.through, perspective: i.perspective };
  const k = (value: Agorot | null, quality: KpiQuality, extra: Partial<Kpi> = {}): Kpi => ({ key, value, quality, compare: null, meta: {}, href: null, ...extra });
  switch (key) {
    case "net":
      return k(f.netExpense, i.state, {
        compare: i.compare ? cmp(f.netExpense, i.compare.figures.netExpense, i) : null,
        meta: { gross: f.grossExpense, refunds: f.refunds + f.reimbursements, unknownSettlement: i.perspective === "settlement" ? f.unknownSettlement.amount : null, unknownCount: f.unknownSettlement.transactions, expected: f.expectedExpense, pending: i.pending },
        href: registerHref({ ...base, kinds: registerKinds(["expense", "refund", "reimbursement", "repayment"]) }),
      });
    case "gross":
      return k(f.grossExpense, i.state, { compare: i.compare ? cmp(f.grossExpense, i.compare.figures.grossExpense, i) : null, meta: { refunds: f.refunds + f.reimbursements }, href: registerHref({ ...base, kinds: registerKinds(["expense"]) }) });
    case "income":
      return k(f.income, i.state, { compare: i.compare ? cmp(f.income, i.compare.figures.income, i) : null, href: registerHref({ ...base, kinds: registerKinds(["income"]) }) });
    case "budget":
      if (!i.budget) return k(null, "unknown", { meta: { configured: 0 }, href: "/statistics/budgets" });
      return k(i.budget.budgeted - i.budget.spent, i.period.complete ? i.state : "provisional", { meta: { budgeted: i.budget.budgeted, spent: i.budget.spent, months: i.budget.months, configured: 1 }, href: "/statistics/budgets" });
    case "savings": {
      const ps = potentialSavings(f.income, f.netExpense);
      return k(ps.amount, i.period.complete ? i.state : "provisional", {
        compare: i.compare ? cmp(ps.amount, potentialSavings(i.compare.figures.income, i.compare.figures.netExpense).amount, i) : null,
        meta: { rate: ps.rate },
      });
    }
    case "flow":
      return k(i.flow.confirmed, i.state, { meta: { expected: i.flow.expected, unknown: i.flow.unknown }, href: registerHref({ ...base, perspective: "settlement", kinds: registerKinds(["expense", "income", "refund", "reimbursement", "repayment", "borrowing", "lending", "collection", "card_settlement"]) }) });
    case "daily":
      return k(i.period.elapsedDays ? Math.round(f.netExpense / i.period.elapsedDays) : null, i.state, { meta: { days: i.period.elapsedDays, purchases: f.purchases, average: f.purchases ? Math.round(f.grossExpense / f.purchases) : null } });
    case "liquidity":
      return k(i.liquidity.declared, declaredQuality(i.liquidity), {
        meta: { estimated: i.liquidity.estimated, reliability: i.liquidity.reliability, projected: i.liquidity.projected, undeclared: i.liquidity.undeclared, freshness: i.liquidity.freshness, oldestDays: i.liquidity.oldestDays, asOf: i.liquidity.asOf },
        href: "/statistics/finances/accounts",
      });
    case "cash":
      return k(i.cash.declared, declaredQuality(i.cash), { meta: { undeclared: i.cash.undeclared, freshness: i.cash.freshness, oldestDays: i.cash.oldestDays }, href: "/statistics/finances/accounts" });
    case "actual":
      return k(i.savings.actual.declared, declaredQuality(i.savings.actual), { meta: { freshness: i.savings.actual.freshness, oldestDays: i.savings.actual.oldestDays, undeclared: i.savings.actual.undeclared }, href: "/statistics/finances/accounts" });
    case "allocated":
      // null = no allocation recorded yet: its own wording on the tile (`meta.none`), not an unknown figure
      return k(i.savings.allocated, i.savings.allocated === null ? "unknown" : "final", { meta: { none: i.savings.allocated === null ? 1 : 0 }, href: "/statistics/budgets" });
    case "debt":
      return k(i.commitments.outstanding, i.commitments.outstanding === null ? "unknown" : i.commitments.unknownOutstanding ? "incomplete" : "estimated", { meta: { repaid: i.commitments.repaidThisPeriod, unknown: i.commitments.unknownOutstanding }, href: "/statistics/finances/commitments" });
    case "commit":
      return k(i.commitments.monthly, i.commitments.monthly === null ? "unknown" : "declared", {
        meta: { ratio: debtServiceRatio(i.commitments.monthly, i.commitments.regularIncome) },
        href: "/statistics/finances/commitments",
      });
  }
}

export function buildKpis(keys: readonly KpiKey[], i: KpiInputs): Kpi[] {
  return keys.map((key) => buildKpi(key, i));
}

/** Months the regular income averages (debt-service ratio). */
export const REGULAR_INCOME_MONTHS = 3;

/**
 * Regular income for the debt-service ratio (D-020): the average income
 * (income facts only — never loans received, transfers or refunds) of the
 * last three complete months, each sufficiently reliable (fully tracked,
 * statement coverage sufficient). Unknown (null) when one of them is not
 * reliable or the average is zero or negative.
 */
export function regularIncome(months: readonly { income: Agorot; reliable: boolean }[]): Agorot | null {
  if (months.length < REGULAR_INCOME_MONTHS || months.some((m) => !m.reliable)) return null;
  const avg = Math.round(months.reduce((s, m) => s + m.income, 0) / months.length);
  return avg > 0 ? avg : null;
}

/** Debt payments ÷ regular income; null when either is unknown or the income is not positive. */
export function debtServiceRatio(monthly: Agorot | null, income: Agorot | null): number | null {
  return monthly === null || income === null || income <= 0 ? null : monthly / income;
}

