/**
 * Statistics service (Phase 8, spec §22–23): loads the ledger of a period
 * once, turns it into analytic facts, and serves every Statistics screen,
 * the dashboard, custom analyses and (later) reports and the CLI. The
 * formulas live in `domain/stats/*` and `domain/accounting.ts`; this module
 * only loads, scopes to the owner and composes. Aggregation happens here, on
 * the server: screens receive totals and groups, never the whole ledger.
 */
import "server-only";

import type { Locale } from "@/domain/format";
import { v1Dictionary } from "@/i18n/v1";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

import { accounts, cards, categories, merchants, monthClosings, monthReviews, paymentMethods, personalReceiptItemsView, products, stores, transactions } from "@/db/fin";
import { totals } from "@/domain/accounting";
import { budgetLines } from "@/domain/budgets";
import { objectActiveIn, planActiveIn } from "@/domain/config-history";
import { type IsoDate, type IsoMonth, addDays, compareDates, dayOfMonth, daysInMonth, monthEnd, monthOf, monthStart, shiftMonth } from "@/domain/dates";
import { rangeCoverage } from "@/domain/imports/coverage";
import { merchantStoreLabel } from "@/domain/format";
import { allocatedAt } from "@/domain/savings";
import { type AnalysisConfig, type CategoryTree, analyse, dailyNet } from "@/domain/stats/analysis";
import { type DashboardLayout, normalizeLayout } from "@/domain/stats/dashboard";
import { type Fact, type FactAttrs, factsOf, figures, periodFacts } from "@/domain/stats/facts";
import { type DeclaredSum, type KpiInputs, buildKpis, debtServiceRatio, regularIncome } from "@/domain/stats/kpis";
import { type ComparisonRange, type ResolvedPeriod, comparisonRange, resolvePeriod } from "@/domain/stats/periods";
import { type ComparisonQuality, type Tracking, comparisonQuality, periodState, sufficientCoverage, trackingOf } from "@/domain/stats/quality";
import { personalInflation, productFigures } from "@/domain/stats/products";
import type { StatsQuery } from "@/domain/stats/query";
import type { FreshnessStatus } from "@/domain/balances";

import { accountBalances } from "./balances";
import { loadBudgets } from "./budgets";
import { listCommitments, pendingAccountDebits } from "./commitments";
import type { Ctx, Executor } from "./core";
import { envelopeMonthView, savingsEntries, staleClosedMonths } from "./envelopes";
import { coverageInputs, pendingLines, pendingLinesBetween } from "./imports";
import { getPreferences } from "./preferences";
import { plannedOccurrences } from "./recurring";
import { postingsOfLedger, rangeLedger, toOperation } from "./transactions";

// ───────────────────────────── loading ─────────────────────────────

/** First recorded day (all history, and comparisons before it are « no history »). */
export async function historyStart(db: Executor, ctx: Ctx): Promise<IsoDate | null> {
  const [r] = await db.select({ d: sql<string | null>`min(${transactions.date})::text` }).from(transactions).where(eq(transactions.ownerId, ctx.ownerId));
  return r?.d ?? null;
}

export async function categoryTree(db: Executor, ctx: Ctx): Promise<CategoryTree & { rows: (typeof categories.$inferSelect)[] }> {
  const rows = await db.select().from(categories).where(eq(categories.ownerId, ctx.ownerId));
  const parent = new Map(rows.map((c) => [c.id, c.parentId]));
  return { rows, parentOf: (id) => parent.get(id) ?? null };
}

type Ledger = Awaited<ReturnType<typeof rangeLedger>>;

/** Payment key of a transaction (same as the register's). */
function paymentOf(t: { cardId: string | null; paymentMethodId: string | null; method: string | null }): string | null {
  if (t.cardId) return `card:${t.cardId}`;
  if (t.paymentMethodId) return `pm:${t.paymentMethodId}`;
  return t.method === "cash" || t.method === "cibus" || t.method === "bank" ? t.method : null;
}

/** The analytic facts of a ledger (every income and expense line, both dates). */
export function factsOfLedger(ledger: Ledger): Fact[] {
  const out: Fact[] = [];
  for (const v of ledger.views) {
    const t = v.transaction;
    const attrs: FactAttrs = {
      merchantId: t.merchantId,
      storeId: t.storeId,
      payment: paymentOf(t),
      accountId: t.accountId ?? v.settlements.find((s) => s.accountId)?.accountId ?? null,
      cardId: t.cardId,
      fixedVariable: t.fixedVariable,
      recurring: t.recurring,
    };
    out.push(...factsOf(toOperation(v), attrs));
  }
  return out;
}

export interface Frame {
  query: StatsQuery;
  period: ResolvedPeriod;
  comparison: ComparisonRange | null;
  quality: ComparisonQuality | null;
  /** Statement coverage of the elapsed part of the period (null ratio = nothing required). */
  coverage: { ratio: number | null; status: string; missing: number; undetermined: number };
  /**
   * Accounts no statement is required for at any day of the period (cash, a meal card…), by name: what the coverage
   * above says nothing about. « Statements covered » is never « everything is known » (D-045).
   */
  outsideStatements: string[];
  /** P-4: statement lines of the period still waiting for a decision. */
  pendingLines: number;
  /**
   * P-4 / D-048: a calendar month's own status — closed, not closed, or history before active tracking (reviewed or
   * not). Statement coverage says nothing of it: only a closing makes a month's figures definitive.
   */
  month: { status: "closed" | "not-closed" | "historical"; reviewedAt: string | null } | null;
  state: ReturnType<typeof periodState>;
  tracking: Tracking;
  historyStart: IsoDate | null;
  /** Every fact of the loaded range (period ∪ comparison). */
  facts: Fact[];
  current: { facts: Fact[]; unknown: Fact[] };
  compare: { facts: Fact[]; unknown: Fact[] } | null;
  ledger: Ledger;
  today: IsoDate;
}

/** A month's closing or review status (never inferred from its coverage). */
async function monthStatusOf(db: Executor, ctx: Ctx, m: IsoMonth, activeFrom: IsoMonth | null): Promise<NonNullable<Frame["month"]>> {
  if (activeFrom !== null && m < activeFrom) {
    const [r] = await db.select({ at: monthReviews.reviewedAt }).from(monthReviews).where(and(eq(monthReviews.ownerId, ctx.ownerId), eq(monthReviews.month, m))).orderBy(desc(monthReviews.revision)).limit(1);
    return { status: "historical", reviewedAt: r ? r.at.toISOString() : null };
  }
  const [c] = await db.select({ status: monthClosings.status }).from(monthClosings).where(and(eq(monthClosings.ownerId, ctx.ownerId), eq(monthClosings.month, m)));
  return { status: c?.status === "closed" ? "closed" : "not-closed", reviewedAt: null };
}

/** The period, its comparison and their facts — the base of every Statistics screen. */
export async function statsFrame(db: Executor, ctx: Ctx, query: StatsQuery, today: IsoDate): Promise<Frame> {
  // REAL-002: independent reads are asked together (the page waits for the slowest, not for their sum)
  const [start, cov, owned, prefs] = await Promise.all([
    historyStart(db, ctx),
    coverageInputs(db, ctx),
    db.select({ id: accounts.id, name: accounts.name, archivedAt: accounts.archivedAt }).from(accounts).where(eq(accounts.ownerId, ctx.ownerId)),
    getPreferences(db, ctx),
  ]);
  const period = resolvePeriod(query.period, today, start);
  const single = period.from === monthStart(monthOf(period.from)) && period.to === monthEnd(monthOf(period.from)) ? monthOf(period.from) : null;
  const [pendingInPeriod, monthStatus] = await Promise.all([pendingLinesBetween(db, ctx, period.from, period.through), single ? monthStatusOf(db, ctx, single, prefs.tracking.activeFrom) : Promise.resolve(null)]);
  const comparison = comparisonRange(period, query.compare);
  const from = comparison && compareDates(comparison.from, period.from) < 0 ? comparison.from : period.from;
  const ledger = await rangeLedger(db, ctx, from, period.to);
  const facts = factsOfLedger(ledger);
  const current = rangeCoverage(period.from, period.through, cov.requirements, cov.periods, today);
  const reliability = async (from: IsoDate, to: IsoDate, c: ReturnType<typeof rangeCoverage>) => ({
    coverage: c,
    pendingLines: await pendingLinesBetween(db, ctx, from, to),
    unreconciled: postingsOfLedger(ledger, from, to).postings.filter((p) => p.measure === "external_cash" && p.unreconciled).reduce((s, p) => s + Math.abs(p.amount), 0),
  });
  const quality = comparison
    ? comparisonQuality(comparison, ...(await Promise.all([reliability(period.from, period.through, current), reliability(comparison.from, comparison.to, rangeCoverage(comparison.from, comparison.to, cov.requirements, cov.periods, today))])), start)
    : null;
  const tracking = trackingOf(period.from, period.through, start);
  return {
    query,
    period,
    comparison,
    quality,
    coverage: { ratio: current.elapsedRatio, status: current.status, missing: current.missing, undetermined: current.undetermined },
    outsideStatements: owned
      .filter((a) => objectActiveIn(a.archivedAt, monthOf(period.through)) && !cov.requirements.some((q) => q.key === `acc:${a.id}` && compareDates(q.from, period.through) <= 0 && (q.to === null || compareDates(q.to, period.from) >= 0)))
      .map((a) => a.name)
      .sort((a, b) => a.localeCompare(b)),
    pendingLines: pendingInPeriod,
    month: monthStatus,
    state: periodState(period.complete, current, tracking),
    tracking,
    historyStart: start,
    facts,
    current: periodFacts(facts, query.perspective, period.from, period.through),
    compare: comparison ? periodFacts(facts, query.perspective, comparison.from, comparison.to) : null,
    ledger,
    today,
  };
}

// ───────────────────────────── shared figures ─────────────────────────────

function declaredSum(rows: Awaited<ReturnType<typeof accountBalances>>, asOf: IsoDate): DeclaredSum {
  const declared = rows.filter((r) => r.declared);
  const rank: Record<FreshnessStatus, number> = { recent: 0, attention: 1, old: 2, never: 3 };
  const worst = declared.reduce<FreshnessStatus | null>((w, r) => {
    const s = r.estimate.freshness.status;
    return w === null || rank[s] > rank[w] ? s : w;
  }, null);
  const projected = rows.every((r) => r.projection.projected !== null) && rows.length ? rows.reduce((s, r) => s + (r.projection.projected ?? 0), 0) : null;
  const relRank = { complete: 0, partial: 1, unreliable: 2 } as const;
  return {
    asOf,
    estimated: rows.length && rows.every((r) => r.estimate.estimated !== null) ? rows.reduce((s, r) => s + r.estimate.estimated!, 0) : null,
    reliability: rows.reduce<"complete" | "partial" | "unreliable" | null>((w, r) => (w === null || relRank[r.estimate.reliability] > relRank[w] ? r.estimate.reliability : w), null),
    declared: declared.length ? declared.reduce((s, r) => s + r.declared!.amount, 0) : null,
    projected,
    accounts: rows.length,
    undeclared: rows.length - declared.length,
    freshness: worst,
    oldestDays: declared.reduce<number | null>((m, r) => (r.estimate.freshness.ageDays !== null && (m === null || r.estimate.freshness.ageDays > m) ? r.estimate.freshness.ageDays : m), null),
  };
}

/** Spent per category per month (the budget measure: personal expense facts with a category, by purchase date). */
export function spentByMonth(facts: readonly Fact[]): Map<IsoMonth, Map<string, number>> {
  const out = new Map<IsoMonth, Map<string, number>>();
  for (const f of facts) {
    if (f.measure !== "expense" || !f.personal || f.reimbursement || !f.categoryId) continue;
    const m = monthOf(f.purchaseDate);
    const by = out.get(m) ?? new Map<string, number>();
    by.set(f.categoryId, (by.get(f.categoryId) ?? 0) + f.amount);
    out.set(m, by);
  }
  return out;
}

/** Budgets in force and spent per calendar month of the period (P26: each month its own version). */
async function budgetMonths(db: Executor, ctx: Ctx, frame: Frame, tree: Awaited<ReturnType<typeof categoryTree>>) {
  // each month with the budgets in force then: an archive never removes a past month's budget (D-025)
  const all = await loadBudgets(db, ctx);
  const defsIn = (m: IsoMonth) => all.filter((d) => planActiveIn(d.archivedAt, m));
  if (!all.length) return { months: [], budgeted: 0, spent: 0, any: false };
  const spent = spentByMonth(frame.facts);
  const cats = tree.rows.map((c) => ({ id: c.id, parentId: c.parentId }));
  const months = frame.period.months
    .filter((m) => m <= monthOf(frame.today))
    .map((m) => {
      const lines = budgetLines(defsIn(m), cats, m, spent.get(m) ?? new Map());
      // top-level lines only: a parent covers its children (no double counting)
      const top = lines.filter((l) => !l.parentBudgetId);
      return { month: m, lines, budgeted: top.reduce((s, l) => s + l.amount, 0), spent: top.reduce((s, l) => s + l.spent, 0), over: top.filter((l) => l.spent > l.amount).length };
    });
  return { months, budgeted: months.reduce((s, m) => s + m.budgeted, 0), spent: months.reduce((s, m) => s + m.spent, 0), any: months.some((m) => m.lines.length > 0) };
}

/**
 * A past (complete) period sees the commitments as they stood at its end:
 * outstanding then, those archived or closed later included (D-025); the
 * current period sees the commitments in force today.
 */
async function commitmentFigures(db: Executor, ctx: Ctx, frame: Frame) {
  const asOf = frame.period.complete ? frame.period.through : frame.today;
  const { commitments } = await listCommitments(db, ctx, asOf);
  const live = frame.period.complete
    ? commitments.filter((c) => objectActiveIn(c.archivedAt, monthOf(asOf)) && (!c.startDate || compareDates(c.startDate, asOf) <= 0))
    : commitments.filter((c) => !c.archived && !c.closed);
  const owed = live.filter((c) => c.type === "loan" || c.type === "debt" || c.type === "installment");
  const lent = live.filter((c) => c.type === "receivable");
  const known = owed.filter((c) => c.outstanding.amount !== null);
  const pos = frame.ledger.views.filter((v) => v.transaction.kind === "repayment" && compareDates(v.transaction.date, frame.period.from) >= 0 && compareDates(v.transaction.date, frame.period.through) <= 0);
  return {
    owed,
    lent,
    outstanding: owed.length ? (known.length ? known.reduce((s, c) => s + c.outstanding.amount!, 0) : null) : 0,
    unknownOutstanding: owed.length - known.length,
    receivable: lent.length ? lent.reduce<number | null>((s, c) => (s === null || c.outstanding.amount === null ? null : s + c.outstanding.amount), 0) : 0,
    monthly: owed.some((c) => c.monthlyPayment !== null) ? owed.reduce((s, c) => s + (c.monthlyPayment ?? 0), 0) : owed.length ? null : 0,
    // only the repayments whose split is known count in these two figures; the others are paid, their allocation unknown (D-046)
    principalRepaid: pos.reduce((s, v) => s + (v.transaction.principal ?? 0), 0),
    interestPaid: pos.reduce((s, v) => s + (v.transaction.interest ?? 0) + (v.transaction.fees ?? 0), 0),
    repaymentsRecorded: pos.filter((v) => v.transaction.principal !== null).length,
    unallocated: { count: pos.filter((v) => v.transaction.principal === null).length, amount: pos.filter((v) => v.transaction.principal === null).reduce((s, v) => s + v.transaction.amount, 0) },
    asOf,
  };
}

/** Regular income (D-020): the last three complete months, each fully tracked and covered enough; else unknown. */
async function regularIncomeOf(db: Executor, ctx: Ctx, today: IsoDate): Promise<number | null> {
  const months = [3, 2, 1].map((k) => shiftMonth(monthOf(today), -k));
  const [start, cov] = await Promise.all([historyStart(db, ctx), coverageInputs(db, ctx)]);
  const facts = factsOfLedger(await rangeLedger(db, ctx, monthStart(months[0]!), monthEnd(months[2]!)));
  return regularIncome(
    months.map((m) => ({
      income: facts.filter((f) => f.measure === "income" && monthOf(f.purchaseDate) === m).reduce((s, f) => s + f.amount, 0),
      reliable: trackingOf(monthStart(m), monthEnd(m), start) === "full" && sufficientCoverage(rangeCoverage(monthStart(m), monthEnd(m), cov.requirements, cov.periods, today)),
    })),
  );
}

// ───────────────────────────── overview ─────────────────────────────

export interface CriticalAlert {
  kind: "negative-projection" | "stale-closing" | "missing-statements";
  /** Account name, month list… (labels in the UI). */
  subject: string;
  amount: number | null;
  href: string;
}

export interface OverviewWidgets {
  categories?: { groups: { key: string; sum: number; count: number; value: number; previous: number | null }[]; total: number; unknown: { sum: number; transactions: number } };
  merchants?: { groups: { key: string; sum: number; count: number; value: number }[]; more: number; total: number };
  trend?: ReturnType<typeof trendSeries>;
  budgets?: { months: { month: IsoMonth; budgeted: number; spent: number; over: number; lines: { categoryId: string; amount: number; spent: number; pace: string }[] }[] };
  accounts?: { id: string; name: string; type: string; liquid: boolean; declared: { amount: number; date: IsoDate } | null; freshness: { status: FreshnessStatus; ageDays: number | null }; projected: number | null }[];
  envelopes?: { month: IsoMonth; rows: { id: string; name: string; allocation: number; carriedIn: number; available: number; spent: number; rest: number; toReturn: number; carryPending: boolean }[] };
  savings?: { potential: number; provisional: boolean; allocated: number | null; actual: number | null; actualFreshness: FreshnessStatus | null; actualAge: number | null };
  upcoming?: { ruleId: string; name: string; date: IsoDate; amount: number; amountKnown: boolean; kind: string; state: string }[];
  recent?: Awaited<ReturnType<typeof recentTransactions>>;
  debt?: { outstanding: number | null; receivable: number | null; monthly: number | null; items: { id: string; type: string; name: string; outstanding: number | null; monthly: number | null }[] };
  groceries?: ReturnType<typeof groceriesWidget>;
}

export async function overview(db: Executor, ctx: Ctx, query: StatsQuery, today: IsoDate, layout: DashboardLayout) {
  // independent reads in parallel (Part D): the frame, the category tree, the income history
  const [frame, tree, income] = await Promise.all([statsFrame(db, ctx, query, today), categoryTree(db, ctx), regularIncomeOf(db, ctx, today)]);
  const l = normalizeLayout(layout);
  // balances as of the period's end for a past period: never a later declaration (D-020)
  const asOf = frame.period.complete ? frame.period.through : today;
  const [balances, budgets, commitments, entries, stale, pend] = await Promise.all([
    accountBalances(db, ctx, asOf),
    budgetMonths(db, ctx, frame, tree),
    commitmentFigures(db, ctx, frame),
    savingsEntries(db, ctx),
    staleClosedMonths(db, ctx),
    pendingLines(db, ctx),
  ]);
  // (income: the history for the effort ratio, three complete months before today — read above)
  const live = balances.filter((b) => (frame.period.complete ? objectActiveIn(b.archivedAt, monthOf(asOf)) : !b.archived));
  const cur = figures(frame.current.facts, frame.current.unknown);
  const cmpFig = frame.compare ? figures(frame.compare.facts, frame.compare.unknown) : null;
  const posts = postingsOfLedger(frame.ledger, frame.period.from, frame.period.through);
  const t = totals(posts.postings);
  const pending = t.pendingRefunds + t.pendingReimbursements;
  const inputs: KpiInputs = {
    period: frame.period,
    perspective: query.perspective,
    state: frame.state,
    current: cur,
    compare: cmpFig && frame.quality && frame.comparison ? { figures: cmpFig, quality: frame.quality, range: frame.comparison } : null,
    flow: { confirmed: t.externalCash, expected: t.expectedExternalCash, unknown: posts.undated.filter((p) => p.measure === "external_cash").reduce((s, p) => s + p.amount, 0) },
    budget: budgets.any ? { budgeted: budgets.budgeted, spent: budgets.spent, months: budgets.months.length } : null,
    liquidity: declaredSum(live.filter((b) => b.liquid), asOf),
    cash: declaredSum(live.filter((b) => b.type === "cash"), asOf),
    savings: { allocated: allocatedAt(entries, monthOf(frame.period.through)), actual: declaredSum(live.filter((b) => b.type === "savings"), asOf) },
    commitments: { outstanding: commitments.outstanding, unknownOutstanding: commitments.unknownOutstanding, monthly: commitments.monthly, regularIncome: income, repaidThisPeriod: commitments.principalRepaid },
    pending,
    tracking: frame.tracking,
  };
  const kpis = buildKpis(l.kpis, inputs);

  // critical alerts: always shown, whatever the layout
  const alerts: CriticalAlert[] = [];
  // projected balances are about today: only for a running period
  for (const b of frame.period.complete ? [] : live) {
    if (b.liquid && b.projection.projected !== null && b.projection.projected < 0) alerts.push({ kind: "negative-projection", subject: b.name, amount: b.projection.projected, href: `/statistics/finances/accounts/${b.accountId}` });
  }
  const visible = new Set(l.order.filter((k) => !l.hidden.includes(k)));
  // REAL-002: the dashboard's remaining reads, asked together — each only when its widget is shown
  const [revalidateRows, ev, occ, recent] = await Promise.all([
    db.select({ month: monthClosings.month }).from(monthClosings).where(and(eq(monthClosings.ownerId, ctx.ownerId), eq(monthClosings.status, "revalidate"))),
    visible.has("envelopes") ? envelopeMonthView(db, ctx, monthOf(frame.period.through), today) : null,
    visible.has("upcoming") ? plannedOccurrences(db, ctx, today, addDays(today, 30), today) : null,
    visible.has("recent") ? recentTransactions(db, ctx, 5) : null,
  ]);
  // closings changed after confirmation (month closings, and envelope closings that drifted)
  const revalidate = [...new Set([...revalidateRows.map((r) => r.month), ...stale])].sort();
  if (revalidate.length) alerts.push({ kind: "stale-closing", subject: revalidate.join(", "), amount: null, href: `/statistics/closings/${revalidate[0]}` });
  if (frame.coverage.missing > 0) alerts.push({ kind: "missing-statements", subject: frame.period.from, amount: null, href: "/transactions/imports" });

  const widgets: OverviewWidgets = {};
  const catBreak = (facts: Frame["current"]) => analyse(facts.facts, { from: frame.period.from, to: frame.period.through, perspective: query.perspective, dimension: "category", measure: "sum", filters: { categories: [], payments: [] } }, tree);
  if (visible.has("categories")) {
    const c = catBreak(frame.current);
    const p = frame.compare && frame.comparison ? analyse(frame.compare.facts, { from: frame.comparison.from, to: frame.comparison.to, perspective: query.perspective, dimension: "category", measure: "sum", filters: { categories: [], payments: [] } }, tree) : null;
    widgets.categories = { groups: c.groups.map((g) => ({ ...g, previous: p?.groups.find((x) => x.key === g.key)?.sum ?? (p ? 0 : null) })), total: c.total, unknown: c.unknown };
  }
  if (visible.has("merchants")) {
    const m = analyse(frame.current.facts, { from: frame.period.from, to: frame.period.through, perspective: query.perspective, dimension: "merchant", measure: "sum", filters: { categories: [], payments: [] } }, tree);
    widgets.merchants = { groups: m.groups.slice(0, 6), more: Math.max(0, m.groups.length - 6), total: m.total };
  }
  if (visible.has("trend")) widgets.trend = trendSeries(frame);
  if (visible.has("budgets")) widgets.budgets = { months: budgets.months.map((m) => ({ month: m.month, budgeted: m.budgeted, spent: m.spent, over: m.over, lines: m.lines.filter((x) => !x.parentBudgetId).map((x) => ({ categoryId: x.categoryId, amount: x.amount, spent: x.spent, pace: x.pace })) })) };
  if (visible.has("accounts")) widgets.accounts = live.map((b) => ({ id: b.accountId, name: b.name, type: b.type, liquid: b.liquid, declared: b.declared ? { amount: b.declared.amount, date: b.declared.date } : null, freshness: b.estimate.freshness, projected: b.projection.projected }));
  if (ev) {
    widgets.envelopes = { month: ev.month, rows: ev.envelopes.filter((e) => !e.archived).map((e) => ({ id: e.id, name: e.name, allocation: e.allocation, carriedIn: e.carriedIn, available: e.available, spent: e.spent, rest: e.rest, toReturn: e.toReturn, carryPending: e.carryPending })) };
  }
  if (visible.has("savings")) {
    const actual = declaredSum(live.filter((b) => b.type === "savings"), asOf);
    widgets.savings = { potential: cur.income - cur.netExpense, provisional: !frame.period.complete, allocated: inputs.savings.allocated, actual: actual.declared, actualFreshness: actual.freshness, actualAge: actual.oldestDays };
  }
  if (occ) {
    widgets.upcoming = occ
      .filter((o) => o.state === "upcoming" || o.state === "awaiting")
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(0, 8)
      .map((o) => ({ ruleId: o.ruleId, name: o.ruleName, date: o.date, amount: o.amount, amountKnown: o.amountKnown, kind: o.kind, state: o.state }));
  }
  if (recent) widgets.recent = recent;
  if (visible.has("debt")) {
    widgets.debt = {
      outstanding: commitments.outstanding,
      receivable: commitments.receivable,
      monthly: commitments.monthly,
      items: [...commitments.owed, ...commitments.lent].slice(0, 6).map((c) => ({ id: c.id, type: c.type, name: c.name, outstanding: c.outstanding.amount, monthly: c.monthlyPayment })),
    };
  }
  if (visible.has("groceries")) widgets.groceries = groceriesWidget(frame, tree);
  return {
    frame: frameSummary(frame),
    kpis,
    alerts,
    layout: l,
    widgets,
    pendingLines: pend.filter((p) => frame.period.months.includes(p.month)).reduce((s, p) => s + p.n, 0),
  };
}

/** What a screen needs to know about the frame (never the facts themselves). */
export function frameSummary(frame: Frame) {
  return {
    query: frame.query,
    period: frame.period,
    comparison: frame.comparison,
    quality: frame.quality,
    coverage: frame.coverage,
    outsideStatements: frame.outsideStatements,
    pendingLines: frame.pendingLines,
    month: frame.month,
    state: frame.state,
    tracking: frame.tracking,
    historyStart: frame.historyStart,
    today: frame.today,
  };
}
export type FrameSummary = ReturnType<typeof frameSummary>;

/**
 * Cumulative net expense day by day (one month) with the comparison aligned
 * day for day, or net expense per month (longer periods; the running month
 * marked incomplete).
 */
export function trendSeries(frame: Frame) {
  const p = frame.period;
  if (p.months.length === 1) {
    const days = dailyNet(frame.current.facts, frame.query.perspective, p.from, p.through);
    let c = 0;
    const current = days.map((d) => (c += d.sum));
    let compare: number[] | null = null;
    if (frame.compare && frame.comparison && frame.quality?.state !== "unavailable") {
      const prev = dailyNet(frame.compare.facts, frame.query.perspective, frame.comparison.from, frame.comparison.fullTo);
      let s = 0;
      compare = prev.map((d) => (s += d.sum));
    }
    return { kind: "daily" as const, days: daysInMonth(p.months[0]!), elapsed: p.complete ? daysInMonth(p.months[0]!) : dayOfMonth(p.through), current, compare };
  }
  const by = new Map<IsoMonth, number>();
  for (const f of frame.current.facts) if (f.measure === "expense" && f.personal) {
    const d = frame.query.perspective === "purchase" ? f.purchaseDate : f.settlementDate!;
    by.set(monthOf(d), (by.get(monthOf(d)) ?? 0) + f.amount);
  }
  return { kind: "monthly" as const, months: p.months.filter((m) => m <= monthOf(frame.today)).map((m) => ({ month: m, net: by.get(m) ?? 0, incomplete: compareDates(monthEnd(m), frame.today) >= 0 })) };
}

async function recentTransactions(db: Executor, ctx: Ctx, n: number) {
  const rows = await db
    .select({ id: transactions.id, date: transactions.date, amount: transactions.amount, kind: transactions.kind, merchant: merchants.name, counterparty: transactions.counterparty, cardId: transactions.cardId, method: transactions.method, receiptId: transactions.receiptId })
    .from(transactions)
    .leftJoin(merchants, and(eq(merchants.ownerId, transactions.ownerId), eq(merchants.id, transactions.merchantId)))
    .where(and(eq(transactions.ownerId, ctx.ownerId), inArray(transactions.kind, ["expense", "refund", "income", "reimbursement"])))
    .orderBy(desc(transactions.date), desc(transactions.createdAt))
    .limit(n);
  return rows;
}

/** Groceries: spending of the Groceries category in the period, receipts and the average per visit. */
function groceriesWidget(frame: Frame, tree: Awaited<ReturnType<typeof categoryTree>>) {
  const groceries = tree.rows.find((c) => c.defaultKey === "groceries");
  if (!groceries) return null;
  const ids = new Set([groceries.id, ...tree.rows.filter((c) => c.parentId === groceries.id).map((c) => c.id)]);
  const fs = frame.current.facts.filter((f) => f.measure === "expense" && f.personal && f.categoryId && ids.has(f.categoryId));
  const visits = new Set(fs.filter((f) => f.kind === "expense").map((f) => f.txId)).size;
  const total = fs.reduce((s, f) => s + f.amount, 0);
  return { categoryId: groceries.id, total, visits, average: visits ? Math.round(total / visits) : null };
}

// ───────────────────────────── expenses ─────────────────────────────

const BREAKDOWNS = ["category", "subcategory", "merchant", "store", "payment", "account", "card", "nature", "recurrence"] as const;

export async function expensesView(db: Executor, ctx: Ctx, query: StatsQuery, today: IsoDate) {
  const frame = await statsFrame(db, ctx, query, today);
  const tree = await categoryTree(db, ctx);
  const cur = figures(frame.current.facts, frame.current.unknown);
  const cmp = frame.compare ? figures(frame.compare.facts, frame.compare.unknown) : null;
  const cfg = (dimension: AnalysisConfig["dimension"], from: IsoDate, to: IsoDate): AnalysisConfig => ({ from, to, perspective: query.perspective, dimension, measure: "sum", filters: { categories: [], payments: [] } });
  const breakdowns = Object.fromEntries(
    BREAKDOWNS.map((d) => {
      const c = analyse(frame.current.facts, cfg(d, frame.period.from, frame.period.through), tree);
      const p = frame.compare && frame.comparison && frame.quality?.state !== "unavailable" ? analyse(frame.compare.facts, cfg(d, frame.comparison.from, frame.comparison.to), tree) : null;
      return [d, { groups: c.groups.map((g) => ({ key: g.key, sum: g.sum, count: g.count, previous: p ? (p.groups.find((x) => x.key === g.key)?.sum ?? 0) : null })), total: c.total }];
    }),
  );
  // monthly evolution: the six calendar months ending with the period
  const end = monthOf(frame.period.through);
  const evoFrom = shiftMonth(end, -5);
  const evoFacts = factsOfLedger(await rangeLedger(db, ctx, monthStart(evoFrom), frame.period.through));
  const evolution = Array.from({ length: 6 }, (_, i) => shiftMonth(evoFrom, i)).map((m) => {
    const pf = periodFacts(evoFacts, query.perspective, monthStart(m), compareDates(monthEnd(m), today) < 0 ? monthEnd(m) : today);
    const fg = figures(pf.facts, pf.unknown);
    return { month: m, net: fg.netExpense, gross: fg.grossExpense, incomplete: compareDates(monthEnd(m), today) >= 0, beforeHistory: !frame.historyStart || compareDates(monthEnd(m), frame.historyStart) < 0 };
  });
  return {
    frame: frameSummary(frame),
    figures: cur,
    compare: cmp && frame.quality?.state !== "unavailable" ? cmp : null,
    breakdowns,
    heatmap: dailyNet(frame.current.facts, query.perspective, frame.period.from, frame.period.through),
    evolution,
    refunds: refundList(frame),
  };
}

/** Refunds and reimbursements of the period (their month), with their original purchase when linked. */
function refundList(frame: Frame) {
  return frame.ledger.views
    .filter((v) => (v.transaction.kind === "refund" || v.transaction.kind === "reimbursement") && compareDates(v.transaction.date, frame.period.from) >= 0 && compareDates(v.transaction.date, frame.period.through) <= 0)
    .map((v) => ({ id: v.transaction.id, kind: v.transaction.kind, date: v.transaction.date, amount: v.transaction.amount, status: v.transaction.status, original: v.links.find((l) => l.fromId === v.transaction.id)?.toId ?? null }))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 30);
}

// ───────────────────────────── trends ─────────────────────────────

/**
 * Monthly history (ST-TR-01/04/05): income, net expense, potential savings,
 * budget balance, consumption, purchases per month, each month with its
 * statement coverage; month-over-month and year-over-year deltas only when
 * both months are comparable (else unavailable with the coverage, never 0).
 */
export async function trendsView(db: Executor, ctx: Ctx, query: StatsQuery, today: IsoDate, count = 12) {
  const end = monthOf(today);
  const first = shiftMonth(end, -(count - 1 + 12));
  const start = await historyStart(db, ctx);
  const ledger = await rangeLedger(db, ctx, monthStart(first), monthEnd(end));
  const facts = factsOfLedger(ledger);
  const tree = await categoryTree(db, ctx);
  const cov = await coverageInputs(db, ctx);
  const allBudgets = await loadBudgets(db, ctx);
  const spent = spentByMonth(facts);
  const cats = tree.rows.map((c) => ({ id: c.id, parentId: c.parentId }));
  const pend = await pendingLines(db, ctx);
  const months = Array.from({ length: count + 12 }, (_, i) => shiftMonth(first, i)).map((m) => {
    const through = compareDates(monthEnd(m), today) < 0 ? monthEnd(m) : today;
    const pf = periodFacts(facts, query.perspective, monthStart(m), through);
    const fg = figures(pf.facts, pf.unknown);
    const c = rangeCoverage(monthStart(m), through, cov.requirements, cov.periods, today);
    const defs = allBudgets.filter((d) => planActiveIn(d.archivedAt, m));
    const lines = defs.length ? budgetLines(defs, cats, m, spent.get(m) ?? new Map()).filter((l) => !l.parentBudgetId) : [];
    const beforeHistory = !start || compareDates(monthEnd(m), start) < 0;
    return {
      month: m,
      complete: compareDates(monthEnd(m), today) < 0,
      beforeHistory,
      coverage: { ratio: c.elapsedRatio, status: c.status, sufficient: sufficientCoverage(c), undetermined: c.undetermined > 0 },
      state: periodState(compareDates(monthEnd(m), today) < 0, c, trackingOf(monthStart(m), through, start)),
      pendingLines: pend.filter((p) => p.month === m).reduce((s, p) => s + p.n, 0),
      income: fg.income,
      net: fg.netExpense,
      savings: fg.income - fg.netExpense,
      consumption: fg.consumption,
      purchases: fg.purchases,
      averagePurchase: fg.purchases ? Math.round(fg.grossExpense / fg.purchases) : null,
      budget: lines.length ? { budgeted: lines.reduce((s, l) => s + l.amount, 0), spent: lines.reduce((s, l) => s + l.spent, 0) } : null,
    };
  });
  const visible = months.slice(12);
  const comparable = (m: (typeof months)[number]) => !m.beforeHistory && m.complete && m.coverage.sufficient;
  return {
    months: visible.map((m, i) => {
      const prev = months[11 + i]!;
      const yoy = months[i]!;
      const pick = (x: (typeof months)[number]) => ({ month: x.month, net: x.net, income: x.income, savings: x.savings, consumption: x.consumption, purchases: x.purchases, budget: x.budget ? x.budget.budgeted - x.budget.spent : null });
      return { ...m, prev: comparable(m) && comparable(prev) ? pick(prev) : null, yoy: comparable(m) && comparable(yoy) ? pick(yoy) : null, prevMonth: prev.month, yoyMonth: yoy.month };
    }),
    historyStart: start,
  };
}

// ───────────────────────────── finances ─────────────────────────────

/** ST-FI-08: liquidity, debt, receivables, net position, monthly commitments, effort ratio, principal repaid, interest paid. */
export async function financesView(db: Executor, ctx: Ctx, query: StatsQuery, today: IsoDate) {
  const frame = await statsFrame(db, ctx, query, today);
  const asOf = frame.period.complete ? frame.period.through : today;
  const [balances, commitments, entries] = await Promise.all([accountBalances(db, ctx, asOf), commitmentFigures(db, ctx, frame), savingsEntries(db, ctx)]);
  // bank debits of the loans' accounts still awaiting a decision in the period: their split is not in the figures below
  const loanAccounts = [...new Set(commitments.owed.flatMap((c) => (c.type === "loan" && c.accountId ? [c.accountId] : [])))];
  const pendingDebits = (await pendingAccountDebits(db, ctx, loanAccounts)).filter((d) => compareDates(d.date, frame.period.from) >= 0 && compareDates(d.date, frame.period.through) <= 0).length;
  // D-046: the period's loan payments recorded without their split — paid, in neither figure below
  const unallocated = commitments.unallocated;
  // a past period keeps the accounts that existed then, archived since or not (D-025)
  const live = balances.filter((b) => (frame.period.complete ? objectActiveIn(b.archivedAt, monthOf(asOf)) : !b.archived));
  const liquidity = declaredSum(live.filter((b) => b.liquid), asOf);
  const savings = declaredSum(live.filter((b) => b.type === "savings"), asOf);
  const income = await regularIncomeOf(db, ctx, today);
  const net = liquidity.declared === null || savings.declared === null && savings.accounts > 0 || commitments.outstanding === null || commitments.receivable === null ? null : (liquidity.declared ?? 0) + (savings.declared ?? 0) + commitments.receivable - commitments.outstanding;
  return {
    frame: frameSummary(frame),
    liquidity,
    savings,
    debt: { outstanding: commitments.outstanding, unknown: commitments.unknownOutstanding },
    receivable: commitments.receivable,
    netPosition: net,
    monthly: commitments.monthly,
    effort: debtServiceRatio(commitments.monthly, income),
    regularIncome: income,
    /** The day the balances and outstanding amounts describe (REAL-008): the period's last day when it is over, else today. */
    asOf: { date: asOf, today: !frame.period.complete },
    /** Repayments of the period: what is recorded, and the bank debits whose nature (and split) is still unknown (REAL-009). */
    repayments: { principal: commitments.principalRepaid, interest: commitments.interestPaid, recorded: commitments.repaymentsRecorded, pendingDebits, unallocated },
    // nothing recorded yet is null — the tile and the chart then say so instead of « unknown » or a row of zeros
    allocated: allocatedAt(entries, monthOf(today)),
    savingsHistory: Array.from({ length: 12 }, (_, i) => shiftMonth(monthOf(today), i - 11)).map((m) => ({ month: m, allocated: allocatedAt(entries, m) })),
    accounts: live.map((b) => ({ id: b.accountId, name: b.name, type: b.type, liquid: b.liquid, declared: b.declared ? { amount: b.declared.amount, date: b.declared.date } : null, estimated: b.estimate.estimated, reliability: b.estimate.reliability, freshness: b.estimate.freshness, projected: b.projection.projected })),
    commitments: [...commitments.owed, ...commitments.lent].map((c) => ({ id: c.id, type: c.type, name: c.name, counterparty: c.counterparty, outstanding: c.outstanding.amount, basis: c.outstanding.basis, declared: c.outstanding.from, after: c.outstanding.after, incomplete: c.outstanding.incomplete ?? null, monthly: c.monthlyPayment, end: c.expectedEndDate })),
  };
}

// ───────────────────────────── analysis ─────────────────────────────

/** Runs a custom analysis for the owner (server-side aggregation; groups only). */
export async function runAnalysis(db: Executor, ctx: Ctx, cfg: AnalysisConfig) {
  const tree = await categoryTree(db, ctx);
  const ledger = await rangeLedger(db, ctx, cfg.from, cfg.to);
  return analyse(factsOfLedger(ledger), cfg, tree);
}

/** Names for group keys (categories, merchants, stores, accounts, cards, payment methods) — the UI words the rest. */
export async function groupLabels(db: Executor, ctx: Ctx) {
  const [cats, ms, ss, as, cs, pms] = await Promise.all([
    db.select({ id: categories.id, name: categories.name, defaultKey: categories.defaultKey, parentId: categories.parentId, kind: categories.kind, icon: categories.icon }).from(categories).where(eq(categories.ownerId, ctx.ownerId)).orderBy(asc(categories.position)),
    db.select({ id: merchants.id, name: merchants.name }).from(merchants).where(eq(merchants.ownerId, ctx.ownerId)),
    db.select({ id: stores.id, name: stores.name, merchantId: stores.merchantId }).from(stores).where(eq(stores.ownerId, ctx.ownerId)),
    db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(eq(accounts.ownerId, ctx.ownerId)),
    db.select({ id: cards.id, name: cards.name, last4: cards.last4 }).from(cards).where(eq(cards.ownerId, ctx.ownerId)),
    db.select({ id: paymentMethods.id, name: paymentMethods.name }).from(paymentMethods).where(eq(paymentMethods.ownerId, ctx.ownerId)),
  ]);
  return { categories: cats, merchants: ms, stores: ss, accounts: as, cards: cs, methods: pms };
}
export type GroupLabels = Awaited<ReturnType<typeof groupLabels>>;

/**
 * Display names of every group key a screen or an export may show
 * (`cat:<id>` « Parent › Child », `merchant:`, `store:` « Merchant · Store »,
 * `account:`, `card:` / `pay:card:` with the last digits, `pay:pm:`),
 * default categories in the given language. One definition for the
 * Statistics screens and the analysis export.
 */
export async function groupKeyLabels(db: Executor, ctx: Ctx, locale: Locale): Promise<Record<string, string>> {
  const names = v1Dictionary(locale).categories.names as Record<string, string>;
  const name = (c: { name: string | null; defaultKey: string | null }) => c.name ?? (c.defaultKey ? (names[c.defaultKey] ?? c.defaultKey) : "—");
  const l = await groupLabels(db, ctx);
  const out: Record<string, string> = {};
  const byId = new Map(l.categories.map((c) => [c.id, c]));
  for (const c of l.categories) {
    const p = c.parentId ? byId.get(c.parentId) : undefined;
    out[`cat:${c.id}`] = p ? `${name(p)} › ${name(c)}` : name(c);
  }
  for (const m of l.merchants) out[`merchant:${m.id}`] = m.name;
  for (const st of l.stores) {
    const m = l.merchants.find((x) => x.id === st.merchantId);
    out[`store:${st.id}`] = merchantStoreLabel(m?.name, st.name) ?? st.name;
  }
  for (const a of l.accounts) out[`account:${a.id}`] = a.name;
  for (const c of l.cards) out[`card:${c.id}`] = out[`pay:card:${c.id}`] = c.last4 ? `${c.name} ••${c.last4}` : c.name;
  for (const m of l.methods) out[`pay:pm:${m.id}`] = m.name;
  return out;
}

// ───────────────────────────── products ─────────────────────────────

/**
 * Personal product analytics of the period (ST-TR-02/03): quantities and
 * average paid prices from the user's own receipts (external ones excluded),
 * the change against the comparison period and the personal inflation of
 * the common basket.
 */
export async function productAnalytics(db: Executor, ctx: Ctx, query: StatsQuery, today: IsoDate) {
  const start = await historyStart(db, ctx);
  const period = resolvePeriod(query.period, today, start);
  const cmp = comparisonRange(period, query.compare);
  const from = cmp && compareDates(cmp.from, period.from) < 0 ? cmp.from : period.from;
  const [items, names] = await Promise.all([
    db
      .select({ productId: personalReceiptItemsView.productId, date: personalReceiptItemsView.date, unit: personalReceiptItemsView.unit, quantityMilli: personalReceiptItemsView.quantityMilli, paid: personalReceiptItemsView.paid })
      .from(personalReceiptItemsView)
      .where(and(eq(personalReceiptItemsView.ownerId, ctx.ownerId), sql`${personalReceiptItemsView.date} BETWEEN ${from} AND ${period.through}`)),
    db.select({ id: products.id, name: products.name }).from(products).where(eq(products.ownerId, ctx.ownerId)),
  ]);
  const current = productFigures(items, period.from, period.through);
  const base = cmp ? productFigures(items, cmp.from, cmp.to) : [];
  const baseBy = new Map(base.map((p) => [`${p.productId}|${p.unit}`, p]));
  return {
    products: current.slice(0, 20).map((p) => {
      const b = baseBy.get(`${p.productId}|${p.unit}`);
      return { ...p, name: names.find((n) => n.id === p.productId)?.name ?? null, previousPrice: b?.averagePrice ?? null, change: b?.averagePrice && p.averagePrice !== null ? p.averagePrice / b.averagePrice - 1 : null };
    }),
    more: Math.max(0, current.length - 20),
    inflation: cmp ? personalInflation(current, base) : null,
    comparison: cmp,
  };
}
