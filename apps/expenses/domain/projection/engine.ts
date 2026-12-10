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
  /**
   * A card purchase whose debit is expected but that no imported statement of its card confirms, although one covers
   * its day (REAL-018): counted as before, flagged — the documented card bill is a different thing.
   */
  unverified?: boolean;
  /** Expense categories of a planned or future-dated expense (budget fallback netting, D-022). */
  categories?: { categoryId: string | null; amount: Agorot }[];
  label: string;
  /**
   * QA-FINAL-01: an expected movement not confirmed although its date has come — `today` or `overdue` since its
   * account's declaration. Carried into the projection from its first day, once; its own `date` is kept (never a new one).
   */
  due?: "today" | "overdue";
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
  /**
   * Past occurrences still awaiting confirmation: not placed on a date, kept
   * visible as unresolved exposure (D-022). `cash` = the signed movement on a
   * liquid account when calculable, else null.
   */
  awaiting?: { count: number; amount: Agorot; items?: ExposureItem[] };
  /** Commitments whose payment day is assumed (their start's anniversary — no payment day configured). */
  assumedPaymentDays?: { id: string; name: string }[];
  /**
   * QA-FINAL-01: unconfirmed movements dated on or before their account's declaration — the declared balance may or
   * may not hold them: not added, listed (never assumed either way).
   */
  possiblyIncluded?: { count: number; amount: Agorot };
  commitments: CommitmentInfo[];
  /** Freshness thresholds (days). */
  thresholds: { attentionDays: number; unreliableDays: number };
  /** Income was recorded in the recent history (REAL-015): with no income planned, the projection says what it leaves out. */
  recentIncome?: boolean;
}

export interface ExposureItem {
  id: string;
  name: string;
  dueDate: IsoDate;
  /** Signed cash on a liquid account (+ in, − out), or null when its account or amount is not known. */
  cash: Agorot | null;
  href: string;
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
  /**
   * Known liquidity at the month's end (declared accounts only — see
   * `start.complete`); null when the start or the variable estimate is unknown.
   */
  liquidityEnd: Agorot | null;
  /** The same if every calculable overdue planned operation were settled now (exposure), else null. */
  liquidityIfSettled: Agorot | null;
  /** Estimated lowest daily balance of the month and its day (uniform daily variable expenses, V1). */
  low: { amount: Agorot; date: IsoDate } | null;
  /** Days with a negative projected balance, as ranges. */
  negative: { from: IsoDate; to: IsoDate }[];
  /**
   * Whether the month's daily balance was computed (start and variable
   * expenses known): when false, `negative` being empty proves nothing — the
   * month's negative periods are unknown (D-027).
   */
  negativeKnown: boolean;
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
  | { kind: "assumed-payment-day"; name: string }
  /** A loan paid in the horizon whose rate is not known on a payment date: neither its interest nor its principal part can be estimated. */
  | { kind: "loan-rate-unknown"; name: string }
  /** No income is planned over the horizon — not an expectation of zero income. `recentIncome`: some was recorded recently. */
  | { kind: "no-planned-income"; recentIncome: boolean }
  /** Expected card debits absent from the card's own imported statement: included, not documented. */
  | { kind: "unverified-card-debits"; count: number; amount: Agorot }
  /** Expected movements past their date, not confirmed yet: carried into the projection (amount, absolute). */
  | { kind: "overdue-movements"; count: number; amount: Agorot }
  /** Unconfirmed movements the declared balance may already hold: not added (amount, absolute). */
  | { kind: "possibly-included"; count: number; amount: Agorot }
  | { kind: "irregular-income" };

export interface ProjectionResult {
  today: IsoDate;
  scenario: Scenario;
  horizon: number;
  /**
   * `amount` = known liquidity (the declared accounts' estimates); `complete`
   * = total liquidity, known only when every liquid account is declared —
   * a missing account never counts as 0 (D-022).
   */
  start: { amount: Agorot | null; complete: Agorot | null; accounts: StartAccount[]; undeclared: { accountId: string; name: string }[] };
  rows: MonthRow[];
  /** Month-end liquidity of each scenario (the chart's three lines). */
  scenarios: Record<Scenario, (Agorot | null)[]>;
  /** Commitments ending within the horizon: from the next month, their payment is freed. */
  endings: { id: string; name: string; type: CommitmentInfo["type"]; endDate: IsoDate; freed: Agorot | null; within: boolean }[];
  /** Outstanding principal of loans and debts at each month end (estimate). */
  debt: { id: string; name: string; values: (Agorot | null)[] }[];
  missing: MissingInput[];
  /** false = no income is planned over the horizon: the income rows are « not configured », never an expected zero. */
  incomePlanned: boolean;
  reliability: Reliability;
  /** First day with a negative projected balance, if any. */
  firstNegative: IsoDate | null;
  /** Negative periods over the horizon: none, some, unknown or partly unknown — never « none » when not calculable (D-027). */
  outlook: NegativeOutlook;
  /** Overdue planned operations awaiting confirmation: unresolved exposure, outside the main projection. */
  exposure: { count: number; calculable: Agorot; uncalculable: number; items: ExposureItem[] };
  /** QA-FINAL-01: expected movements due today or overdue, carried from the first projected day (flow ids). */
  carried: { count: number; amount: Agorot; overdue: number; items: string[] };
  assumptions: {
    method: ProjectionSettings["method"];
    variablePct: number;
    incomePct: number;
    variable: VariableBase;
    excludeOneOff: boolean;
    oneOffThreshold: Agorot;
    /** V1 simplifications and exclusions, always disclosed (D-022). */
    limitations: ("uniform-daily" | "immediate-settlement" | "irregular-income" | "envelope-allocations")[];
  };
}

/**
 * What the projection establishes about negative periods (D-027):
 * - `some`: at least one negative day (`months`; other months may be unknown);
 * - `none`: every month computed, none negative;
 * - `partial`: none among the computed months, others not calculable;
 * - `unknown`: no month computed (unknown start or variable expenses).
 */
export interface NegativeOutlook {
  status: "none" | "some" | "partial" | "unknown";
  first: IsoDate | null;
  months: IsoMonth[];
  unknownMonths: IsoMonth[];
}

export function negativeOutlook(rows: readonly Pick<MonthRow, "month" | "negative" | "negativeKnown">[]): NegativeOutlook {
  const months = rows.filter((r) => r.negative.length > 0).map((r) => r.month);
  const unknownMonths = rows.filter((r) => !r.negativeKnown).map((r) => r.month);
  const first = rows.flatMap((r) => r.negative)[0]?.from ?? null;
  const status = months.length ? "some" : !rows.length || unknownMonths.length === rows.length ? "unknown" : unknownMonths.length ? "partial" : "none";
  return { status, first, months, unknownMonths };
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
function exposureOf(input: ProjectionInput): ProjectionResult["exposure"] {
  const items = input.awaiting?.items ?? [];
  return {
    count: input.awaiting?.count ?? 0,
    calculable: items.reduce((s, x) => s + (x.cash ?? 0), 0),
    uncalculable: items.filter((x) => x.cash === null).length,
    items,
  };
}

function run(input: ProjectionInput, scenario: Scenario) {
  const exposure = exposureOf(input);
  const varPct = input.settings.variable[scenario];
  const incPct = input.settings.incomeGrowth[scenario];
  const months = projectionMonths(input.today, input.horizon);
  const end = months.at(-1)?.to ?? input.today;
  const startAmount = input.start.length && input.start.every((a) => a.estimated !== null) ? input.start.reduce((s, a) => s + a.estimated!, 0) : null;
  const variableMonthly = input.variable.monthly === null ? null : adjust(input.variable.monthly, varPct);

  // scenario-adjusted dated flows (only estimates move); a movement due or overdue counts from the first projected day
  const first = months[0]?.from ?? addDays(input.today, 1);
  const at = (f: Flow) => (f.due ? first : f.date);
  const flows = input.flows
    .filter((f) => !!f.due || (compareDates(f.date, input.today) > 0 && compareDates(f.date, end) <= 0))
    .map((f) => {
      if (f.certainty !== "estimated" || f.origin === "settlement") return f;
      const pct = f.amount > 0 ? incPct : varPct;
      const amount = adjust(f.amount, pct);
      return { ...f, amount, accounting: f.accounting ? { income: f.amount > 0 ? amount : f.accounting.income, expense: f.amount < 0 ? -amount : f.accounting.expense } : null };
    });
  const byDay = new Map<IsoDate, Agorot>();
  for (const f of flows) byDay.set(at(f), (byDay.get(at(f)) ?? 0) + f.amount);

  let balance = startAmount;
  let firstNegative: IsoDate | null = null;
  const rows: MonthRow[] = months.map((m) => {
    const inMonth = flows.filter((f) => compareDates(at(f), m.from) >= 0 && compareDates(at(f), m.to) <= 0);
    const sum = (pred: (f: Flow) => boolean) => inMonth.filter(pred).reduce((s, f) => s + f.amount, 0);
    const ids = (pred: (f: Flow) => boolean) => inMonth.filter(pred).map((f) => f.id);
    const days = dayOfMonth(m.to) - dayOfMonth(m.from) + 1;
    // variable expenses of the month (the remaining days of the current month only), spread by day in exact agorot
    // budget fallback: per month, already net of what is planned there (and of the current month's spending)
    const budgetMonth = input.variable.byMonth ? (input.variable.byMonth[m.month] ?? null) : undefined;
    const monthVariable =
      budgetMonth !== undefined
        ? budgetMonth === null
          ? null
          : adjust(budgetMonth, varPct)
        : variableMonthly === null
          ? null
          : m.partial
            ? mulDiv(variableMonthly, days, daysInMonth(m.month))
            : variableMonthly;
    const perDay = monthVariable === null ? null : largestRemainder(monthVariable, Array.from({ length: days }, () => 1));
    let low: MonthRow["low"] = null;
    const negative: MonthRow["negative"] = [];
    const known = balance !== null && perDay !== null;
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
    // a month that cannot be computed leaves every later balance unknown (never carried over as if it were spent-free)
    if (!known) balance = null;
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
      liquidityIfSettled: balance === null || perDay === null || !exposure.items.some((x) => x.cash !== null) ? null : balance + exposure.calculable,
      low,
      negative,
      negativeKnown: known,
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

/**
 * The interest part of one projected payment: estimated on the remaining principal at the rate of its date. A loan
 * whose rate is not known that day has an unknown split (null) — never « no interest », which would turn the whole
 * payment into principal. A personal debt bears no interest.
 */
function interestPart(c: CommitmentInfo, outstanding: Agorot, date: IsoDate): Agorot | null {
  if (c.type !== "loan") return 0;
  const rate = c.rateAt ? c.rateAt(date) : null;
  if (rate === null || !c.interestOf) return null;
  return c.interestOf(outstanding, rate);
}

/** The remaining principal after a payment (null = unknown from here on). */
function afterPayment(c: CommitmentInfo, outstanding: Agorot | null, f: Flow): Agorot | null {
  if (outstanding === null) return null;
  const interest = interestPart(c, outstanding, f.date);
  return interest === null ? null : Math.max(0, outstanding - Math.max(0, -f.amount - interest));
}

const repays = (f: Flow) => (f.kind === "loan" || f.kind === "debt") && f.amount < 0;

/** Outstanding principal at each row's end: repayments reduce it by their principal part (payment − estimated interest). */
function debtPath(input: ProjectionInput, rows: MonthRow[], flows: Flow[]) {
  return input.commitments
    .filter((c) => c.type === "loan" || c.type === "debt")
    .map((c) => {
      let o = c.outstanding;
      const values = rows.map((r) => {
        // a payment carried as due or overdue reduces the principal from the first projected day, like the balance
        const when = (x: Flow) => (x.due ? (rows[0]?.from ?? x.date) : x.date);
        for (const f of flows.filter((x) => x.commitmentId === c.id && repays(x) && compareDates(when(x), r.from) >= 0 && compareDates(when(x), r.to) <= 0)) o = afterPayment(c, o, f);
        return o;
      });
      return { id: c.id, name: c.name, values };
    });
}

/** Loans paid in the horizon on a date when their rate is unknown. */
function unknownRates(input: ProjectionInput, flows: Flow[]) {
  return input.commitments.filter((c) => c.type === "loan" && flows.some((f) => f.commitmentId === c.id && repays(f) && (c.rateAt ? c.rateAt(f.date) : null) === null));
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
  if (input.awaiting?.count) missing.push({ kind: "awaiting", count: input.awaiting.count, amount: input.awaiting.amount });
  for (const c of input.assumedPaymentDays ?? []) missing.push({ kind: "assumed-payment-day", name: c.name });
  const noRate = unknownRates(input, main.flows);
  for (const c of noRate) missing.push({ kind: "loan-rate-unknown", name: c.name });
  const carried = main.flows.filter((f) => f.due);
  const late = carried.filter((f) => f.due === "overdue");
  if (late.length) missing.push({ kind: "overdue-movements", count: late.length, amount: Math.abs(late.reduce((s, f) => s + f.amount, 0)) });
  if (input.possiblyIncluded?.count) missing.push({ kind: "possibly-included", count: input.possiblyIncluded.count, amount: Math.abs(input.possiblyIncluded.amount) });
  const stray = main.flows.filter((f) => f.unverified);
  if (stray.length) missing.push({ kind: "unverified-card-debits", count: stray.length, amount: -stray.reduce((s, f) => s + f.amount, 0) });
  const incomePlanned = main.flows.some((f) => f.kind === "income" && f.amount > 0);
  const incomeLeftOut = !incomePlanned && !!input.recentIncome;
  if (!incomePlanned) missing.push({ kind: "no-planned-income", recentIncome: !!input.recentIncome });
  missing.push({ kind: "irregular-income" });

  const old = input.start.some((a) => a.freshness.status === "old");
  const reliability: Reliability =
    // the most severe applicable level; every contributing limitation stays listed in `missing`
    main.startAmount === null || input.variable.source === "none" || old
      ? "unreliable"
      : input.undeclared.length ||
          input.variable.source === "budget" ||
          input.start.some((a) => a.freshness.status === "attention" || a.reliability !== "complete") ||
          estimated ||
          input.awaiting?.count ||
          input.assumedPaymentDays?.length ||
          noRate.length ||
          stray.length ||
          late.length ||
          input.possiblyIncluded?.count ||
          incomeLeftOut ||
          input.undated.count ||
          input.probable.count
        ? "reduced"
        : "reliable";

  return {
    today: input.today,
    scenario,
    horizon: input.horizon,
    start: { amount: main.startAmount, complete: input.undeclared.length ? null : main.startAmount, accounts: input.start, undeclared: input.undeclared },
    rows: main.rows,
    scenarios,
    incomePlanned,
    endings: input.commitments
      .filter((c) => c.endDate && compareDates(c.endDate, input.today) > 0)
      .map((c) => ({ id: c.id, name: c.name, type: c.type, endDate: c.endDate!, freed: c.monthly, within: compareDates(c.endDate!, end) <= 0 }))
      .sort((a, b) => a.endDate.localeCompare(b.endDate)),
    debt: debtPath(input, main.rows, main.flows),
    missing,
    reliability,
    firstNegative: main.firstNegative,
    outlook: negativeOutlook(main.rows),
    exposure: exposureOf(input),
    carried: { count: carried.length, amount: carried.reduce((s, f) => s + f.amount, 0), overdue: late.length, items: carried.map((f) => f.id).sort() },
    assumptions: {
      method: input.settings.method,
      variablePct: main.varPct,
      incomePct: main.incPct,
      variable: input.variable,
      excludeOneOff: input.settings.excludeOneOff,
      oneOffThreshold: input.settings.oneOffThreshold,
      limitations: ["uniform-daily", "immediate-settlement", "irregular-income", "envelope-allocations"],
    },
  };
}

/**
 * Loan / debt interest of projected payments (D-022): each payment's interest
 * is estimated on the **projected remaining principal** at that payment
 * (outstanding − principal parts of the earlier projected payments), at the
 * rate in force on its date; its principal part = payment − interest. A loan
 * whose rate is unknown that day has no estimated split (REAL-016). Sets
 * the flows' accounting expense (interest) for planned payments; recorded
 * repayments keep their recorded split. Not an amortization engine: no
 * schedule is invented, only the payments already projected are split.
 */
export function applyLoanInterest(flows: readonly Flow[], commitments: readonly CommitmentInfo[]): Flow[] {
  const outstanding = new Map(commitments.map((c) => [c.id, c.outstanding]));
  const sorted = [...flows].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const byId = new Map<string, Flow>();
  for (const f of sorted) {
    const c = f.commitmentId ? commitments.find((x) => x.id === f.commitmentId) : undefined;
    if (!c || (f.kind !== "loan" && f.kind !== "debt") || f.amount >= 0) {
      byId.set(f.id, f);
      continue;
    }
    const o = outstanding.get(c.id) ?? null;
    // an unknown split asserts no interest expense (the gap is listed: `loan-rate-unknown`), and leaves the principal unknown
    const interest = o === null ? null : interestPart(c, o, f.date);
    outstanding.set(c.id, afterPayment(c, o, f));
    byId.set(f.id, f.origin === "settlement" ? f : { ...f, accounting: { income: 0, expense: interest ?? 0 } });
  }
  return flows.map((f) => byId.get(f.id)!);
}

