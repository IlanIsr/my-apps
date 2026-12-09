/**
 * General savings and goals (spec §14.5, §15). Pure, client-safe.
 *
 * Three indicators, never added together:
 * - potential savings: recognised income − net expenses of a month (a
 *   budget surplus, not necessarily cash);
 * - allocated savings: virtual allocations — envelope surpluses at closing,
 *   minus deficits deducted from savings, plus manual allocations — never
 *   below zero, never an extra asset;
 * - actual savings: what declared savings accounts hold (unknown when none
 *   is declared, never 0).
 *
 * Goals are objectives, not reservations: a monthly spending goal (total or
 * a payment method, as in the legacy app), a savings target, a debt to
 * reduce. The legacy derived cash savings goal is kept as is.
 */
import { type IsoDate, type IsoMonth, dayOfMonth, daysInMonth, monthOf } from "./dates";
import { mulDiv } from "./money";

export function allocatedSavings(entries: readonly { month: IsoMonth; amount: number }[], upTo: IsoMonth): number {
  return entries.filter((e) => e.month <= upTo).reduce((s, e) => s + e.amount, 0);
}

/**
 * The allocated savings as every screen shows them (REAL-010 / REAL-021): the balance of the allocations recorded up
 * to the month, or null when none has been recorded yet — « no allocation recorded » is its own state, never
 * « unknown » and never a zero figure. A balance of 0 after allocations (all released) is a known zero.
 */
export function allocatedAt(entries: readonly { month: IsoMonth; amount: number }[], upTo: IsoMonth): number | null {
  return entries.some((e) => e.month <= upTo) ? allocatedSavings(entries, upTo) : null;
}

/**
 * Potential savings of a period (canonical, D-027): the amount is income −
 * net expenses and is always known once both are; the rate (amount ÷ income)
 * is only defined with positive income — with no income it is not
 * applicable, which never makes the amount unknown.
 */
export function potentialSavings(income: number, netExpense: number): { amount: number; rate: number | null } {
  const amount = income - netExpense;
  return { amount, rate: income > 0 ? amount / income : null };
}

export function savingsIndicators(i: { income: number; netExpense: number; allocated: number; actual: number | null }) {
  return { potential: potentialSavings(i.income, i.netExpense).amount, allocated: i.allocated, actual: i.actual };
}

export interface CashSavingsGoal {
  cash: number;
  planned: number;
  target: number;
  saved: number;
  toReturn: number;
}

/**
 * Legacy `savingsGoal`: with a cash goal for the month (the cash taken out
 * at its start), the savings it should leave once every category budget is
 * funded. Saved so far = cash goal − cash spent − what the budgets still
 * leave to spend (current or future month; a past month's unspent budget is
 * saved) − card purchases whose cash goes back to the account.
 */
export function cashSavingsGoal(i: { cashGoal: number | null; budgets: readonly { amount: number; spent: number }[]; cashSpent: number; toReturn: number; past: boolean }): CashSavingsGoal | null {
  if (i.cashGoal === null) return null;
  const planned = i.budgets.reduce((s, b) => s + b.amount, 0);
  const stillPlanned = i.past ? 0 : i.budgets.reduce((s, b) => s + Math.max(0, b.amount - b.spent), 0);
  return { cash: i.cashGoal, planned, target: i.cashGoal - planned, saved: i.cashGoal - i.cashSpent - stillPlanned - i.toReturn, toReturn: i.toReturn };
}

export function spendingGoalProgress(i: { amount: number; spent: number; month: IsoMonth; today: IsoDate }) {
  const current = monthOf(i.today) === i.month;
  const days = daysInMonth(i.month);
  const day = dayOfMonth(i.today);
  const remaining = i.amount - i.spent;
  const daysLeft = current ? days - day + 1 : null;
  const state = i.spent > i.amount ? "over" : i.spent * 100 >= i.amount * 85 ? "warn" : "ok";
  return {
    spent: i.spent,
    remaining,
    daysLeft,
    perDay: daysLeft === null ? null : Math.max(0, Math.floor(remaining / daysLeft)),
    projection: current && i.spent > 0 ? mulDiv(i.spent, days, day) : null,
    state: state as "ok" | "warn" | "over",
  };
}

/** Share of the way from the starting outstanding to the target (0…1); null when the outstanding is unknown. */
export function debtGoalProgress(i: { start: number; current: number | null; target: number }): number | null {
  if (i.current === null || i.start <= i.target) return null;
  const done = (i.start - i.current) / (i.start - i.target);
  return Math.max(0, Math.min(1, Math.round(done * 1000) / 1000));
}
