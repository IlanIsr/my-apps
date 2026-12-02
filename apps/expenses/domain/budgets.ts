/**
 * Budgets (spec §14.1–14.2, P26): a monthly spending limit per category or
 * sub-category, versioned by effective month. Pure, client-safe.
 *
 * - Spending is the `budget` measure of the ledger: purchases on their
 *   purchase date, refunds in the month they are received, nothing paid by
 *   someone else (Phase 1 postings).
 * - A parent budget covers its own and its children's spending; a child
 *   budget only its own. Totals never count a child twice: a child budget
 *   enters the total only when its parent has no budget.
 * - Pace: linear (spent ÷ elapsed days × days of the month), scheduled
 *   (spent + known and estimated remaining bills), irregular (spent + the
 *   average spent after the same day in the last three months), none.
 *   Unknown projections are null with a reason, never 0.
 */
import { type IsoDate, type IsoMonth, dayOfMonth, daysInMonth, monthOf, monthStart, shiftMonth } from "./dates";
import { mulDiv } from "./money";
import { versionAt } from "./config-history";

export const PACES = ["linear", "scheduled", "irregular", "none"] as const;
export type Pace = (typeof PACES)[number];

export interface BudgetVersion {
  effectiveMonth: IsoMonth;
  /** null = no budget from this month on (the budget is ended, history kept). */
  amount: number | null;
  pace: Pace;
}

export interface BudgetDef {
  id: string;
  categoryId: string;
  versions: BudgetVersion[];
}

export interface BudgetLine {
  budgetId: string;
  categoryId: string;
  amount: number;
  pace: Pace;
  spent: number;
  /** Budgets of this category's children (when this is a parent). */
  children: string[];
  /** The sum of the children's budgets exceeds this one. */
  childrenOverParent: boolean;
  /** The parent category's budget, when there is one this month. */
  parentBudgetId: string | null;
}

export function budgetLines(defs: readonly BudgetDef[], cats: readonly { id: string; parentId: string | null }[], month: IsoMonth, spentByCategory: ReadonlyMap<string, number>): BudgetLine[] {
  const active = defs.flatMap((d) => {
    const v = versionAt(d.versions, month);
    return v && v.amount !== null ? [{ d, v }] : [];
  });
  const parentOf = new Map(cats.map((c) => [c.id, c.parentId]));
  const spentOf = (categoryId: string) => {
    let s = spentByCategory.get(categoryId) ?? 0;
    for (const c of cats) if (c.parentId === categoryId) s += spentByCategory.get(c.id) ?? 0;
    return s;
  };
  return active.map(({ d, v }) => {
    const kids = active.filter((x) => parentOf.get(x.d.categoryId) === d.categoryId);
    const parent = active.find((x) => x.d.categoryId === parentOf.get(d.categoryId));
    return {
      budgetId: d.id,
      categoryId: d.categoryId,
      amount: v.amount!,
      pace: v.pace,
      spent: spentOf(d.categoryId),
      children: kids.map((k) => k.d.id),
      childrenOverParent: kids.reduce((s, k) => s + k.v.amount!, 0) > v.amount!,
      parentBudgetId: parent?.d.id ?? null,
    };
  });
}

/** Budgeted and spent over the top-level lines only (a child under a budgeted parent is inside its parent). */
export function budgetTotals(lines: readonly BudgetLine[]): { budgeted: number; spent: number; over: number } {
  const top = lines.filter((l) => !l.parentBudgetId);
  return {
    budgeted: top.reduce((s, l) => s + l.amount, 0),
    spent: top.reduce((s, l) => s + l.spent, 0),
    over: lines.filter((l) => l.spent > l.amount).length,
  };
}

export type BudgetState = "ok" | "warn" | "over";

/** Over 100 %; warn from 85 % or when the projection exceeds the budget by more than 3 %. */
export function budgetState(amount: number, spent: number, projection: number | null): BudgetState {
  if (spent > amount) return "over";
  if (spent * 100 >= amount * 85 || (projection !== null && projection * 100 > amount * 103)) return "warn";
  return "ok";
}

export interface ProjectionInput {
  pace: Pace;
  amount: number;
  spent: number;
  month: IsoMonth;
  today: IsoDate;
  /** Scheduled: remaining bills of the month, known amounts and estimates (variable ones). */
  upcoming: { known: number; estimated: number };
  /** Irregular: previous complete months, newest first — total and the amount spent up to the same day. */
  history: readonly { total: number; toDate: number }[];
}

export interface BudgetProjection {
  method: "linear" | "scheduled" | "irregular" | "none" | "final";
  value: number | null;
  estimated: boolean;
  /** Linear only: share of the month elapsed (the pace marker). */
  paceRatio: number | null;
  /** Linear only: what can still be spent per day, today included. */
  perDay: number | null;
  final: boolean;
  reason?: "too-early" | "history" | "future";
}

/** Linear projections wait for this many days of the month. */
export const LINEAR_MIN_DAYS = 3;
/** Irregular projections need this many comparable months. */
export const IRREGULAR_MONTHS = 3;

export function projectBudget(i: ProjectionInput): BudgetProjection {
  const current = monthOf(i.today);
  const none = (method: BudgetProjection["method"], reason?: BudgetProjection["reason"]): BudgetProjection => ({
    method,
    value: null,
    estimated: true,
    paceRatio: null,
    perDay: null,
    final: false,
    ...(reason ? { reason } : {}),
  });
  if (i.month < current) return { method: "final", value: i.spent, estimated: false, paceRatio: null, perDay: null, final: true };
  if (i.month > current) return none(i.pace === "none" ? "none" : i.pace, "future");
  const days = daysInMonth(i.month);
  const day = dayOfMonth(i.today);
  switch (i.pace) {
    case "linear": {
      const left = days - day + 1;
      const perDay = Math.max(0, Math.floor((i.amount - i.spent) / left));
      if (day < LINEAR_MIN_DAYS) return { ...none("linear", "too-early"), paceRatio: day / days, perDay };
      return { method: "linear", value: mulDiv(i.spent, days, day), estimated: true, paceRatio: day / days, perDay, final: false };
    }
    case "scheduled":
      return { method: "scheduled", value: i.spent + i.upcoming.known + i.upcoming.estimated, estimated: i.upcoming.estimated > 0, paceRatio: null, perDay: null, final: false };
    case "irregular": {
      const h = i.history.slice(0, IRREGULAR_MONTHS);
      if (h.length < IRREGULAR_MONTHS) return none("none", "history");
      const rest = h.reduce((s, x) => s + Math.max(0, x.total - x.toDate), 0);
      return { method: "irregular", value: i.spent + Math.round(rest / h.length), estimated: true, paceRatio: null, perDay: null, final: false };
    }
    default:
      return none("none");
  }
}

/**
 * The previous months usable as history for `month` (newest first, at most
 * `IRREGULAR_MONTHS`): only months the tracked period covers entirely —
 * from the first day the ledger is complete (`trackingStart`), not merely
 * months that happen to contain a transaction. null = nothing tracked yet.
 */
export function usableHistoryMonths(month: IsoMonth, trackingStart: IsoDate | null, count = IRREGULAR_MONTHS): IsoMonth[] {
  if (!trackingStart) return [];
  const out: IsoMonth[] = [];
  for (let k = 1; k <= count; k++) {
    const m = shiftMonth(month, -k);
    if (monthStart(m) >= trackingStart) out.push(m);
  }
  return out;
}
