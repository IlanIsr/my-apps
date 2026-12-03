/**
 * The projection engine (Phase 9, spec §22.3, O-004, U2–U5). Client-safe,
 * pure and deterministic: `project(input)` depends only on its input — an
 * explicit reference date and dataset — so the screen, the reports, the CLI
 * and exports get the same result for the same data.
 *
 * Cash flow (liquidity) and accounting (potential savings) are projected
 * separately:
 * - **Cash**: starts from the liquid accounts' current estimates (latest
 *   declaration + confirmed movements since, applied once — never a
 *   declared balance modified), then applies every known future dated
 *   movement once (expected settlements: card bills and deferred card
 *   purchases, instalments, repayments; recurring occurrences not entered
 *   yet; commitment payments without a rule) and the estimated variable
 *   expenses spread day by day. Each day's balance gives the month's low
 *   point and negative periods (U2: computed, never a constant).
 * - **Accounting**: income and expenses recognised in the month (recurring
 *   income and expenses, variable expenses, loan interest and fees); card
 *   bills and instalment settlements are not expenses again (recognised at
 *   purchase) — potential savings = income − expenses (U5).
 *
 * Scenarios only move **estimates**: variable expenses and estimated
 * recurring expenses by `variable` %, estimated income by `incomeGrowth` %.
 * Known amounts, expected settlements of recorded transactions and
 * contractual payments never move. Nothing unknown becomes 0: an unknown
 * start or variable estimate makes the projected liquidity unknown, and
 * every gap is listed.
 *
 * Rows: the rest of the current month (after the reference day), then the
 * `horizon` following calendar months.
 */

import { largestRemainder } from "../allocation";
import { type IsoDate, type IsoMonth, addDays, compareDates, dayOfMonth, daysInMonth, monthEnd, monthOf, monthStart, shiftMonth } from "../dates";
import { type Agorot, mulDiv } from "../money";
import type { ProjectionSettings, Scenario } from "../projection-settings";
import { SCENARIOS } from "../projection-settings";
import type { VariableBase } from "./history";

export type FlowKind = "income" | "fixed" | "loan" | "debt" | "installment" | "card" | "receivable" | "other";

export interface Flow {
  /** Stable source key: a transaction / settlement id, `ruleId:dueDate`, `commitment:<id>:<date>`. */
  id: string;
  kind: FlowKind;
  /** Cash date (debit / credit day). */
  date: IsoDate;
  /** Signed agorot: + in, − out. */
  amount: Agorot;
  /** `known`: amount certain (recorded, fixed rule, contract); `estimated`: an estimate (variable-amount rule). */
  certainty: "known" | "estimated";
  /** Expected settlement of a recorded operation (never adjusted, already recognised) vs a planned one. */
  origin: "settlement" | "occurrence" | "commitment";
  /** Accounting effect in the month of `date` (planned operations only; settlements were recognised at purchase). */
  accounting: { income: Agorot; expense: Agorot } | null;
  /** Loan / debt this payment reduces, with its principal part when known. */
  commitmentId?: string | null;
  label: string;
}

export interface StartAccount {
  accountId: string;
  name: string;
  declared: { date: IsoDate; amount: Agorot } | null;
  /** Declared + confirmed movements since (each once); null when never declared. */
  estimated: Agorot | null;
  freshness: { status: "recent" | "attention" | "old" | "never"; ageDays: number | null };
  reliability: "complete" | "partial" | "unreliable";
}

export interface CommitmentInfo {
  id: string;
  name: string;
  type: "loan" | "debt" | "installment" | "receivable";
  /** Last expected payment (installment: last settlement; loan / debt: expected end). */
  endDate: IsoDate | null;
  monthly: Agorot | null;
  outstanding: Agorot | null;
  /** Annual rate in the commitments' scale per date (effective-dated), null when unknown. */
  rateAt: ((date: IsoDate) => number | null) | null;
  interestOf?: (outstanding: Agorot, rate: number | null) => Agorot | null;
}

export interface ProjectionInput {
  today: IsoDate;
  /** Months after the current one (3 / 6 / 12 in the settings). */
  horizon: number;
  settings: ProjectionSettings;
  start: StartAccount[];
  /** Liquid accounts never declared: not included (never 0). */
  undeclared: { accountId: string; name: string }[];
  flows: Flow[];
  variable: VariableBase;
  /** Variable expenses already recorded this month (for the accounting view of the current month). */
  currentMonth: { income: Agorot; expense: Agorot };
  /** Settlements with no known date in the horizon: left out, listed. */
  undated: { count: number; amount: Agorot };
  /** Planned occurrences that may already be entered (probable match): left out to avoid double counting, listed. */
  probable: { count: number; amount: Agorot };
  /** Past occurrences still awaiting confirmation: not placed on a date, listed. */
  awaiting?: { count: number; amount: Agorot };
  commitments: CommitmentInfo[];
  /** Freshness thresholds (days). */
  thresholds: { attentionDays: number; unreliableDays: number };
}

export interface MonthRow {
  month: IsoMonth;
  /** The current month: only the days after the reference day. */
  partial: boolean;
  from: IsoDate;
  to: IsoDate;
  income: { known: Agorot; estimated: Agorot };
  fixed: { known: Agorot; estimated: Agorot };
  variable: Agorot | null;
  loans: Agorot;
  installments: Agorot;
  cards: Agorot;
  receivables: Agorot;
  other: Agorot;
  /** Net cash flow of the month (null when the variable estimate is unknown). */
  net: Agorot | null;
  /** Net of the known and estimated dated movements only (without variable expenses). */
  datedNet: Agorot;
  /** Liquidity at the month's end (null when the start or the variable estimate is unknown). */
  liquidityEnd: Agorot | null;
  /** Lowest daily balance of the month and its day. */
  low: { amount: Agorot; date: IsoDate } | null;
  /** Days with a negative projected balance, as ranges. */
  negative: { from: IsoDate; to: IsoDate }[];
  /** Accounting projection: income and expenses recognised in the month; potential savings. */
  accounting: { income: Agorot; expense: Agorot | null; potentialSavings: Agorot | null };
  /** Flow ids behind each row (drill-down). */
  sources: Record<"income" | "fixed" | "loans" | "installments" | "cards" | "receivables" | "other", string[]>;
}

export type Reliability = "reliable" | "reduced" | "unreliable";

export type MissingInput =
  | { kind: "undeclared-account"; name: string }
  | { kind: "old-balance"; name: string; ageDays: number }
  | { kind: "stale-balance"; name: string; ageDays: number }
  | { kind: "history"; usable: number; minMonths: number; fallback: "budget" | "none" }
  | { kind: "estimated-amounts"; count: number }
  | { kind: "undated"; count: number; amount: Agorot }
  | { kind: "probable"; count: number; amount: Agorot }
  | { kind: "awaiting"; count: number; amount: Agorot }
  | { kind: "irregular-income" };

export interface ProjectionResult {
  today: IsoDate;
  scenario: Scenario;
  horizon: number;
  start: { amount: Agorot | null; accounts: StartAccount[]; undeclared: { accountId: string; name: string }[] };
  rows: MonthRow[];
  /** Month-end liquidity of each scenario (the chart's three lines). */
  scenarios: Record<Scenario, (Agorot | null)[]>;
  /** Commitments ending within the horizon: from the next month, their payment is freed. */
  endings: { id: string; name: string; type: CommitmentInfo["type"]; endDate: IsoDate; freed: Agorot | null; within: boolean }[];
  /** Outstanding principal of loans and debts at each month end (estimate). */
  debt: { id: string; name: string; values: (Agorot | null)[] }[];
  missing: MissingInput[];
  reliability: Reliability;
  /** First day with a negative projected balance, if any. */
  firstNegative: IsoDate | null;
  assumptions: {
    method: ProjectionSettings["method"];
    variablePct: number;
    incomePct: number;
    variable: VariableBase;
    excludeOneOff: boolean;
    oneOffThreshold: Agorot;
  };
}

const neg = (x: Agorot) => (x === 0 ? 0 : -x);
const adjust = (amount: Agorot, pct: number) => (pct === 0 ? amount : mulDiv(amount, 100 + pct, 100));

/** Rows' date ranges: rest of the current month, then `horizon` months. */
export function projectionMonths(today: IsoDate, horizon: number): { month: IsoMonth; from: IsoDate; to: IsoDate; partial: boolean }[] {
  const cur = monthOf(today);
  const out = [{ month: cur, from: addDays(today, 1), to: monthEnd(cur), partial: true }];
  for (let i = 1; i <= horizon; i++) {
    const m = shiftMonth(cur, i);
    out.push({ month: m, from: monthStart(m), to: monthEnd(m), partial: false });
  }
  // the reference day is a month's last day: the current month has no day left
  return out.filter((r) => compareDates(r.from, r.to) <= 0);
}

/** One scenario's projection. */
function run(input: ProjectionInput, scenario: Scenario) {
  const varPct = input.settings.variable[scenario];
  const incPct = input.settings.incomeGrowth[scenario];
  const months = projectionMonths(input.today, input.horizon);
  const end = months.at(-1)?.to ?? input.today;
  const startAmount = input.start.length && input.start.every((a) => a.estimated !== null) ? input.start.reduce((s, a) => s + a.estimated!, 0) : null;
  const variableMonthly = input.variable.monthly === null ? null : adjust(input.variable.monthly, varPct);

  // scenario-adjusted dated flows (only estimates move)
  const flows = input.flows
    .filter((f) => compareDates(f.date, input.today) > 0 && compareDates(f.date, end) <= 0)
    .map((f) => {
      if (f.certainty !== "estimated" || f.origin === "settlement") return f;
      const pct = f.amount > 0 ? incPct : varPct;
      const amount = adjust(f.amount, pct);
      return { ...f, amount, accounting: f.accounting ? { income: f.amount > 0 ? amount : f.accounting.income, expense: f.amount < 0 ? -amount : f.accounting.expense } : null };
    });
  const byDay = new Map<IsoDate, Agorot>();
  for (const f of flows) byDay.set(f.date, (byDay.get(f.date) ?? 0) + f.amount);

  let balance = startAmount;
  let firstNegative: IsoDate | null = null;
  const rows: MonthRow[] = months.map((m) => {
    const inMonth = flows.filter((f) => compareDates(f.date, m.from) >= 0 && compareDates(f.date, m.to) <= 0);
    const sum = (pred: (f: Flow) => boolean) => inMonth.filter(pred).reduce((s, f) => s + f.amount, 0);
    const ids = (pred: (f: Flow) => boolean) => inMonth.filter(pred).map((f) => f.id);
    const days = dayOfMonth(m.to) - dayOfMonth(m.from) + 1;
    // variable expenses of the month (the remaining days of the current month only), spread by day in exact agorot
    const monthVariable = variableMonthly === null ? null : m.partial ? mulDiv(variableMonthly, days, daysInMonth(m.month)) : variableMonthly;
    const perDay = monthVariable === null ? null : largestRemainder(monthVariable, Array.from({ length: days }, () => 1));
    let low: MonthRow["low"] = null;
    const negative: MonthRow["negative"] = [];
    for (let i = 0, d = m.from; i < days; i++, d = addDays(d, 1)) {
      if (balance === null || perDay === null) break;
      balance += (byDay.get(d) ?? 0) - perDay[i]!;
      if (!low || balance < low.amount) low = { amount: balance, date: d };
      if (balance < 0) {
        firstNegative ??= d;
        const last = negative.at(-1);
        if (last && addDays(last.to, 1) === d) last.to = d;
        else negative.push({ from: d, to: d });
      }
    }
    const datedNet = inMonth.reduce((s, f) => s + f.amount, 0);
    const accIncome = inMonth.reduce((s, f) => s + (f.accounting?.income ?? 0), 0) + (m.partial ? input.currentMonth.income : 0);
    const accExpenseKnown = inMonth.reduce((s, f) => s + (f.accounting?.expense ?? 0), 0) + (m.partial ? input.currentMonth.expense : 0);
    const accExpense = monthVariable === null ? null : accExpenseKnown + monthVariable;
    return {
      month: m.month,
      partial: m.partial,
      from: m.from,
      to: m.to,
      income: { known: sum((f) => f.kind === "income" && f.certainty === "known"), estimated: sum((f) => f.kind === "income" && f.certainty === "estimated") },
      fixed: { known: neg(sum((f) => f.kind === "fixed" && f.certainty === "known")), estimated: neg(sum((f) => f.kind === "fixed" && f.certainty === "estimated")) },
      variable: monthVariable,
      loans: neg(sum((f) => f.kind === "loan" || f.kind === "debt")),
      installments: neg(sum((f) => f.kind === "installment")),
      cards: neg(sum((f) => f.kind === "card")),
      receivables: sum((f) => f.kind === "receivable"),
      other: sum((f) => f.kind === "other"),
      net: monthVariable === null ? null : datedNet - monthVariable,
      datedNet,
      liquidityEnd: balance === null || perDay === null ? null : balance,
      low,
      negative,
      accounting: { income: accIncome, expense: accExpense, potentialSavings: accExpense === null ? null : accIncome - accExpense },
      sources: {
        income: ids((f) => f.kind === "income"),
        fixed: ids((f) => f.kind === "fixed"),
        loans: ids((f) => f.kind === "loan" || f.kind === "debt"),
        installments: ids((f) => f.kind === "installment"),
        cards: ids((f) => f.kind === "card"),
        receivables: ids((f) => f.kind === "receivable"),
        other: ids((f) => f.kind === "other"),
      },
    };
  });
  return { rows, startAmount, firstNegative, flows, varPct, incPct };
}

/** Outstanding principal at each row's end: repayments reduce it by their principal part (payment − estimated interest). */
function debtPath(input: ProjectionInput, rows: MonthRow[], flows: Flow[]) {
  return input.commitments
    .filter((c) => c.type === "loan" || c.type === "debt")
    .map((c) => {
      let o = c.outstanding;
      const values = rows.map((r) => {
        if (o === null) return null;
        for (const f of flows.filter((x) => x.commitmentId === c.id && compareDates(x.date, r.from) >= 0 && compareDates(x.date, r.to) <= 0)) {
          const rate = c.rateAt ? c.rateAt(f.date) : null;
          const interest = c.interestOf && rate !== null ? (c.interestOf(o, rate) ?? 0) : 0;
          o = Math.max(0, o - Math.max(0, -f.amount - interest));
        }
        return o;
      });
      return { id: c.id, name: c.name, values };
    });
}

export function project(input: ProjectionInput, scenario: Scenario = input.settings.scenario): ProjectionResult {
  const main = run(input, scenario);
  const scenarios = Object.fromEntries(SCENARIOS.map((s) => [s, (s === scenario ? main : run(input, s)).rows.map((r) => r.liquidityEnd)])) as Record<Scenario, (Agorot | null)[]>;
  const end = main.rows.at(-1)?.to ?? input.today;

  const missing: MissingInput[] = [];
  for (const u of input.undeclared) missing.push({ kind: "undeclared-account", name: u.name });
  for (const a of input.start) {
    if (a.freshness.status === "old") missing.push({ kind: "old-balance", name: a.name, ageDays: a.freshness.ageDays ?? 0 });
    else if (a.freshness.status === "attention") missing.push({ kind: "stale-balance", name: a.name, ageDays: a.freshness.ageDays ?? 0 });
  }
  if (input.variable.source !== "history") missing.push({ kind: "history", usable: input.variable.usable, minMonths: input.variable.minMonths, fallback: input.variable.source === "budget" ? "budget" : "none" });
  const estimated = main.flows.filter((f) => f.certainty === "estimated").length;
  if (estimated) missing.push({ kind: "estimated-amounts", count: estimated });
  if (input.undated.count) missing.push({ kind: "undated", ...input.undated });
  if (input.probable.count) missing.push({ kind: "probable", ...input.probable });
  if (input.awaiting?.count) missing.push({ kind: "awaiting", ...input.awaiting });
  missing.push({ kind: "irregular-income" });

  const old = input.start.some((a) => a.freshness.status === "old");
  const reliability: Reliability =
    main.startAmount === null || input.variable.source === "none" || old ? "unreliable" : input.undeclared.length || input.variable.source === "budget" || input.start.some((a) => a.freshness.status === "attention" || a.reliability !== "complete") || estimated ? "reduced" : "reliable";

  return {
    today: input.today,
    scenario,
    horizon: input.horizon,
    start: { amount: main.startAmount, accounts: input.start, undeclared: input.undeclared },
    rows: main.rows,
    scenarios,
    endings: input.commitments
      .filter((c) => c.endDate && compareDates(c.endDate, input.today) > 0)
      .map((c) => ({ id: c.id, name: c.name, type: c.type, endDate: c.endDate!, freed: c.monthly, within: compareDates(c.endDate!, end) <= 0 }))
      .sort((a, b) => a.endDate.localeCompare(b.endDate)),
    debt: debtPath(input, main.rows, main.flows),
    missing,
    reliability,
    firstNegative: main.firstNegative,
    assumptions: {
      method: input.settings.method,
      variablePct: main.varPct,
      incomePct: main.incPct,
      variable: input.variable,
      excludeOneOff: input.settings.excludeOneOff,
      oneOffThreshold: input.settings.oneOffThreshold,
    },
  };
}
