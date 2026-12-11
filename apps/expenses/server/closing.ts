/**
 * Monthly closing (spec §34, DECISIONS D-024): the 18-step checklist over
 * the month's data, acknowledgements and reviews, the atomic and idempotent
 * confirmation that freezes the snapshot (closing_versions), runs the
 * envelope closing in the same transaction and queues the report; then
 * revalidation when the month's data changes (database triggers).
 *
 * A closing never creates a transaction: envelope allocations are virtual
 * and the report is a document.
 */
import "server-only";

import { createHash } from "node:crypto";

import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { auditLog, closingVersions, emailDeliveries, jobs, monthClosings, monthReviews, reportVersions } from "@/db/fin";
import type { ClosingAck } from "@/db/fin";
import {
  type ClosedAs,
  type ClosingFacts,
  type ClosingKind,
  type ReviewStep,
  PREPARATION_STEPS,
  REVIEW_STEPS,
  closedAs,
  closingKind,
  closingProgress,
  closingQuality,
  closingSteps,
  closingWarnings,
  confirmability,
  isAcknowledged,
  statementScope,
} from "@/domain/closing";
import { type ClosingSnapshot, SNAPSHOT_SCHEMA, snapshotContent, snapshotDiff } from "@/domain/closing-snapshot";
import { isHistoricalMonth } from "@/domain/month-review";
import { objectActiveIn } from "@/domain/config-history";
import { type IsoDate, type IsoMonth, compareDates, daysBetween, monthEnd, monthOf, monthStart, shiftMonth } from "@/domain/dates";
import type { Resolution } from "@/domain/envelopes";
import { negativeOutlook } from "@/domain/projection/engine";
import { CATEGORY_OF, type QualityItem } from "@/domain/quality";
import { potentialSavings } from "@/domain/savings";
import type { StatsQuery } from "@/domain/stats/query";

import { budgetMonth } from "./budgets";
import { listCommitments } from "./commitments";
import { type Ctx, type Executor, type FinDb, type FinTx, ServiceError, audit, inTransaction } from "./core";
import { closeEnvelopeMonthIn, envelopeMonthView } from "./envelopes";
import { coverageInputs } from "./imports";
import { billResiduals, monthEndBalances, monthStatementCoverage, statementSources, unreconciledOperations, unresolvedLines } from "./month-facts";
import { deliveriesOf } from "./email";
import { getPreferences } from "./preferences";
import { projection } from "./projections";
import { itemsOfMonth, qualityItems } from "./quality";
import { plannedOccurrences } from "./recurring";
import { savingsView } from "./savings";
import { categoryTree, expensesView, financesView, groupLabels, historyStart, statsFrame } from "./stats";
import { parseInput as parse } from "./validate";

export const monthInput = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const month = monthInput;

/** Kinds the other steps already handle (step 8 / 9 take the remaining review points). */
const HANDLED_BY_STEPS = new Set(["deferred-lines", "missing-statements", "undetermined-statements", "card-bill-residual", "awaiting-occurrence", "balance-never", "balance-old", "commitment-unconfirmed"]);

export type ClosingRow = typeof monthClosings.$inferSelect;

export async function closingRow(db: Executor, ctx: Ctx, m: IsoMonth): Promise<ClosingRow | null> {
  const [r] = await db.select().from(monthClosings).where(and(eq(monthClosings.ownerId, ctx.ownerId), eq(monthClosings.month, m)));
  return r ?? null;
}

function closableOf(m: IsoMonth, today: IsoDate, start: IsoDate | null, activeFrom: IsoMonth | null): ClosingFacts["closable"] {
  if (compareDates(monthEnd(m), today) >= 0) return { ok: false, reason: "not-over" };
  // D-048: history before active tracking is reviewed, never closed
  if (isHistoricalMonth(m, activeFrom)) return { ok: false, reason: "historical" };
  if (!start || compareDates(monthEnd(m), start) < 0) return { ok: false, reason: "before-history" };
  // the first month of active tracking is whole by decision: the history before it is the reviewed one
  if (compareDates(start, monthStart(m)) > 0 && m !== activeFrom) return { ok: false, reason: "partial-history" };
  return { ok: true };
}

/** Everything the steps need, as the data stands, with the details each step shows. */
export async function closingFacts(db: Executor, ctx: Ctx, m: IsoMonth, today: IsoDate, row: ClosingRow | null) {
  const [start, cov, sources, unresolved, residuals, balances, commitments, occ, items, prefs, env, budgets] = await Promise.all([
    historyStart(db, ctx),
    coverageInputs(db, ctx),
    statementSources(db, ctx, m),
    unresolvedLines(db, ctx, m),
    billResiduals(db, ctx, monthStart(m), monthEnd(m)),
    monthEndBalances(db, ctx, m),
    listCommitments(db, ctx, monthEnd(m)),
    plannedOccurrences(db, ctx, monthStart(m), monthEnd(m), today),
    qualityItems(db, ctx, today),
    getPreferences(db, ctx),
    envelopeMonthView(db, ctx, m, today, (row?.resolutions ?? {}) as Record<string, Resolution>),
    budgetMonth(db, ctx, m, today),
  ]);
  const coverage = await monthStatementCoverage(db, ctx, m, today, cov);
  const unreconciled = await unreconciledOperations(db, ctx, m, today, cov.requirements);
  const byKey = new Map(sources.map((s) => [s.key, s]));
  const sourceFacts = coverage.sources
    .map((c) => ({ c, s: byKey.get(c.key) }))
    .filter((x) => x.s)
    .map(({ c, s }) => ({ key: c.key, name: s!.name, kind: s!.kind, deferred: s!.deferred, missing: c.missing, unknown: c.unknown, required: c.required }));
  const awaiting = occ.filter((o) => o.state === "awaiting" && monthOf(o.dueDate) === m);
  const end = monthEnd(m);
  // commitments as they stood in the month: archived since or not (D-025)
  const existed = (c: { archivedAt: string | null; startDate: IsoDate | null }) => objectActiveIn(c.archivedAt, m) && (!c.startDate || compareDates(c.startDate, end) <= 0);
  const loans = commitments.commitments.filter((c) => c.type === "loan" && !c.closed && existed(c));
  const declaredIn = (c: (typeof loans)[number]) => c.balances.some((b) => !b.superseded && compareDates(b.date, monthStart(m)) >= 0 && compareDates(b.date, end) <= 0);
  const debts = commitments.commitments.filter((c) => (c.type === "debt" || c.type === "receivable") && !c.closed && existed(c));
  const lastBefore = (c: (typeof debts)[number]) => c.balances.filter((b) => !b.superseded && compareDates(b.date, end) <= 0).sort((a, b) => compareDates(b.date, a.date))[0]?.date ?? null;
  const stale = debts.filter((c) => {
    const d = lastBefore(c);
    return d === null || daysBetween(d, end) > prefs.freshness.balanceUnreliableDays;
  });
  const monthItems = itemsOfMonth(items, m).filter((i) => i.category !== "finance" && i.category !== "closing" && !HANDLED_BY_STEPS.has(i.kind));
  const [report] = row && row.revision > 0 ? await currentReports(db, ctx, m, row.revision) : [];
  const delivery = report ? await latestDelivery(db, ctx, report.id) : null;
  const facts: ClosingFacts = {
    month: m,
    closable: closableOf(m, today, start, prefs.tracking.activeFrom),
    status: row?.status ?? "open",
    sources: sourceFacts,
    coverage: { ratio: coverage.ratio, missing: coverage.missing, unknown: coverage.unknown },
    unresolvedLines: unresolved,
    unreconciled: { count: unreconciled.count, amount: unreconciled.amount },
    billResiduals: { count: residuals.length, amount: residuals.reduce((s, r) => s + r.amount, 0) },
    awaiting: { names: awaiting.map((o) => o.ruleName), count: awaiting.length, amount: awaiting.reduce((s, o) => s + o.amount, 0) },
    // D-025: unknown → missing; an estimate that is not complete → to acknowledge; exact or complete → fine
    missingBalances: balances.filter((b) => b.liquid && b.basis === "unknown").map((b) => b.name),
    estimatedBalances: balances
      .filter((b) => b.liquid && b.basis === "estimated" && (b.reliability === "partial" || b.reliability === "unreliable"))
      .map((b) => ({ name: b.name, reliability: b.reliability as "partial" | "unreliable" })),
    unconfirmedLoans: loans.filter((c) => !declaredIn(c)).map((c) => c.name),
    unallocatedRepayments: (() => {
      const paid = loans.flatMap((c) => c.unallocated.filter((u) => monthOf(u.date) === m).map((u) => ({ name: c.name, amount: u.amount })));
      return { names: [...new Set(paid.map((p) => p.name))], count: paid.length, amount: paid.reduce((s, p) => s + p.amount, 0) };
    })(),
    staleDebts: stale.map((c) => c.name),
    review: { critical: monthItems.filter((i) => i.severity === "critical"), warnings: monthItems.filter((i) => i.severity === "warning") },
    envelopes: {
      count: env.envelopes.length,
      needsResolution: env.preview.needsResolution.map((n) => n.envelopeId).filter((id) => !(row?.resolutions ?? {})[id]),
      carryPending: env.envelopes.some((e) => e.carryPending),
      savingsPending: env.savingsPending,
    },
    budgets: { count: budgets.lines.length },
    reviewed: (row?.reviewed ?? {}) as Partial<Record<ReviewStep, string>>,
    acks: row?.acks ?? [],
    notes: row?.notes ?? null,
    report: report ? { status: report.status } : null,
    email: { auto: prefs.reports.autoSend, state: delivery ? (delivery.status === "sent" ? "sent" : delivery.status === "failed" || delivery.status === "unknown" ? "failed" : delivery.status === "blocked" ? "blocked" : "pending") : "none" },
  };
  return {
    facts,
    detail: {
      sources: sourceFacts,
      unreconciled,
      residuals,
      awaiting: awaiting.map((o) => ({ ruleId: o.ruleId, name: o.ruleName, dueDate: o.dueDate, amount: o.amount })),
      balances: balances.map((b) => ({ accountId: b.accountId, name: b.name, liquid: b.liquid, type: b.type, basis: b.basis, amount: b.amount, reliability: b.reliability, base: b.base, ageDays: b.ageDays, recent: b.recent, gaps: b.gaps.map((g) => g.kind) })),
      loans: loans.map((c) => ({ id: c.id, name: c.name, confirmed: declaredIn(c), outstanding: c.outstanding.amount })),
      debts: debts.map((c) => ({ id: c.id, name: c.name, type: c.type, last: lastBefore(c), stale: stale.includes(c) })),
      review: monthItems,
      envelopes: env,
      budgets: budgets.lines,
      prefs: prefs.reports,
    },
  };
}

// ───────────────────────────── snapshot ─────────────────────────────

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** The month's frozen content (canonical engines only). */
export async function buildSnapshot(
  db: Executor,
  ctx: Ctx,
  m: IsoMonth,
  today: IsoDate,
  extra: { limitations: ClosingSnapshot["limitations"]; notes: string | null; reason: string | null; validation: "reconciled" | "limited"; facts: ClosingFacts; skipProjection?: boolean },
): Promise<ClosingSnapshot> {
  const query: StatsQuery = { period: { key: "pick", month: m }, compare: "prev", perspective: "purchase" };
  const end = monthEnd(m);
  const [exp, fin, frame, tree, labels, budgets, env, savings, commitments, balances, proj, adjustments, prefs] = await Promise.all([
    expensesView(db, ctx, query, today),
    financesView(db, ctx, query, today),
    statsFrame(db, ctx, query, today),
    categoryTree(db, ctx),
    groupLabels(db, ctx),
    budgetMonth(db, ctx, m, today),
    envelopeMonthView(db, ctx, m, today),
    savingsView(db, ctx, m, today),
    listCommitments(db, ctx, end),
    monthEndBalances(db, ctx, m),
    // (the projection is outside the content hash: the closing check does without it)
    extra.skipProjection ? Promise.resolve(null) : projection(db, ctx, today, { horizon: 12 }),
    moneyAdjustments(db, ctx, m),
    getPreferences(db, ctx),
  ]);
  const cat = new Map(labels.categories.map((c) => [c.id, c]));
  const named = (id: string) => {
    const c = cat.get(id);
    return { key: c && !c.name ? c.defaultKey : null, name: c?.name ?? (c ? null : "?") };
  };
  const f = exp.figures;
  const empty = { groups: [] as { key: string; sum: number; count: number; previous: number | null }[], total: 0 };
  const bd = (k: string) => (exp.breakdowns as Record<string, typeof empty | undefined>)[k] ?? empty;
  // categories (top level with their sub-categories)
  const prevOf = (groups: { key: string; previous: number | null }[], key: string) => groups.find((g) => g.key === key)?.previous ?? null;
  const subs = bd("subcategory").groups;
  const categories = bd("category").groups
    .filter((g) => g.key.startsWith("cat:") && g.key !== "cat:none")
    .map((g) => {
      const id = g.key.slice(4);
      const children = subs
        .filter((s) => s.key.startsWith("cat:") && s.key.slice(4) !== id && tree.parentOf(s.key.slice(4)) === id)
        .map((s) => ({ id: s.key.slice(4), ...named(s.key.slice(4)), amount: s.sum, previous: s.previous }));
      return { id, ...named(id), amount: g.sum, previous: g.previous, children };
    })
    .sort((a, b) => b.amount - a.amount);
  const uncategorised = bd("category").groups.filter((g) => g.key === "cat:none" || g.key === "reimbursement");
  for (const g of uncategorised) categories.push({ id: g.key, key: g.key === "reimbursement" ? "#reimbursement" : "#none", name: null, amount: g.sum, previous: prevOf(bd("category").groups, g.key), children: [] });
  // income by source (top-level category)
  const incomeBy = new Map<string, number>();
  for (const x of frame.current.facts.filter((y) => y.measure === "income")) {
    const k = x.categoryId ? (tree.parentOf(x.categoryId) ?? x.categoryId) : "none";
    incomeBy.set(k, (incomeBy.get(k) ?? 0) + x.amount);
  }
  // merchants: top 8 + the others
  const mName = new Map(labels.merchants.map((x) => [x.id, x.name]));
  const merchantsAll = bd("merchant").groups.map((g) => ({ name: g.key.startsWith("merchant:") ? (mName.get(g.key.slice(9)) ?? null) : null, amount: g.sum })).sort((a, b) => b.amount - a.amount);
  const merchants = merchantsAll.length > 8 ? [...merchantsAll.slice(0, 8), { name: "#others", amount: merchantsAll.slice(8).reduce((s, x) => s + x.amount, 0) }] : merchantsAll;
  // payments
  const cardName = new Map(labels.cards.map((c) => [c.id, c.last4 ? `${c.name} ·${c.last4}` : c.name]));
  const pmName = new Map(labels.methods.map((p) => [p.id, p.name]));
  const payments = bd("payment").groups
    .map((g) => {
      const k = g.key.startsWith("pay:") ? g.key.slice(4) : "other";
      if (k.startsWith("card:")) return { kind: "card", name: cardName.get(k.slice(5)) ?? null, amount: g.sum };
      if (k.startsWith("pm:")) return { kind: "method", name: pmName.get(k.slice(3)) ?? null, amount: g.sum };
      return { kind: ["cash", "bank", "cibus"].includes(k) ? k : "other", name: null, amount: g.sum };
    })
    .sort((a, b) => b.amount - a.amount);
  const nat = (key: string, d: string) => bd(d).groups.find((g) => g.key === key)?.sum ?? 0;
  const fixed = nat("nature:fixed", "nature");
  const recurring = nat("rec:yes", "recurrence");
  // loans: principal, interest and fees repaid in the month
  const inMonth = (d: IsoDate) => compareDates(d, monthStart(m)) >= 0 && compareDates(d, end) <= 0;
  const live = commitments.commitments.filter((c) => objectActiveIn(c.archivedAt, m) && (!c.startDate || compareDates(c.startDate, end) <= 0));
  const repaid = (c: (typeof live)[number]) => c.repayments.filter((r) => inMonth(r.date));
  const repaidOf = (c: (typeof live)[number], k: "principal" | "interest" | "fees") => repaid(c).reduce((s, r) => s + r[k], 0);
  const loans = live.filter((c) => c.type === "loan");
  const principal = loans.reduce((s, c) => s + repaidOf(c, "principal"), 0) + live.filter((c) => c.type === "debt").reduce((s, c) => s + repaidOf(c, "principal"), 0);
  const top = budgets.lines.filter((l) => !l.parentBudgetId);
  const lastDecl = (c: (typeof live)[number]) => c.balances.filter((b) => !b.superseded && compareDates(b.date, end) <= 0).sort((a, b) => compareDates(b.date, a.date))[0] ?? null;
  // month-end values (D-025): declared for the last day or estimated; unknown accounts are counted, never 0
  const sumOf = (rows: typeof balances) => {
    const known = rows.filter((r) => r.amount !== null);
    return { amount: known.length ? known.reduce((x, r) => x + r.amount!, 0) : null, unknown: rows.length - known.length, estimated: known.filter((r) => r.basis === "estimated").length, count: rows.length };
  };
  const liq = sumOf(balances.filter((b) => b.liquid));
  const cashSum = sumOf(balances.filter((b) => b.type === "cash"));
  const savSum = sumOf(balances.filter((b) => b.type === "savings"));
  // debts and receivables: the last confirmed outstanding and its freshness at the month end (configured thresholds; stale stays shown, as uncertain)
  const freshAt = (d: IsoDate | null) => {
    if (!d) return "never" as const;
    const age = daysBetween(d, end);
    return age > prefs.freshness.balanceUnreliableDays ? ("old" as const) : age > prefs.freshness.balanceAttentionDays ? ("attention" as const) : ("recent" as const);
  };
  // projection as of the confirmation day: 3, 6 and 12 complete months after the current one
  const rows = proj?.result.rows ?? [];
  const horizons = [3, 6, 12]
    .filter((h) => rows.length > h)
    .map((h) => {
      const slice = rows.slice(0, h + 1);
      const lows = slice.filter((r) => r.low !== null);
      const low = lows.length ? lows.reduce((a, r) => (r.low!.amount < a.low!.amount ? r : a)) : null;
      const o = negativeOutlook(slice);
      return { months: h, end: slice[h]!.liquidityEnd, low: low?.low?.amount ?? null, lowMonth: low?.month ?? null, negative: o.months, unknown: o.unknownMonths };
    });
  const next = rows[1];
  return {
    schema: SNAPSHOT_SCHEMA,
    month: m,
    period: { from: monthStart(m), to: end },
    currency: "ILS",
    historyStart: frame.historyStart,
    indicators: {
      coverage: { ratio: extra.facts.coverage.ratio, missing: extra.facts.coverage.missing, unknown: extra.facts.coverage.unknown },
      reconciliation: { unresolvedLines: extra.facts.unresolvedLines, unreconciled: extra.facts.unreconciled.count, unreconciledAmount: extra.facts.unreconciled.amount, billResiduals: extra.facts.billResiduals.count },
      validation: extra.validation,
    },
    figures: {
      income: f.income,
      gross: f.grossExpense,
      refunds: f.refunds,
      reimbursements: f.reimbursements,
      net: f.netExpense,
      thirdParty: f.thirdParty,
      purchases: f.purchases,
      principal,
      interest: loans.reduce((s, c) => s + repaidOf(c, "interest"), 0),
      fees: loans.reduce((s, c) => s + repaidOf(c, "fees"), 0),
      netFlow: f.income - f.netExpense - principal,
      potentialSavings: potentialSavings(f.income, f.netExpense).amount,
      budgetBalance: top.length ? top.reduce((s, l) => s + (l.amount - l.spent), 0) : null,
    },
    previous: exp.compare && exp.frame.quality?.state === "comparable" && exp.frame.comparison ? { month: monthOf(exp.frame.comparison.from), net: exp.compare.netExpense, income: exp.compare.income } : null,
    income: [...incomeBy].map(([k, amount]) => ({ ...(k === "none" ? { key: "#none", name: null } : named(k)), amount })).sort((a, b) => b.amount - a.amount),
    categories,
    merchants,
    payments,
    nature: { fixed, variable: f.netExpense - fixed, recurring, oneOff: f.netExpense - recurring, personal: f.netExpense, thirdParty: f.thirdParty },
    budgets: budgets.lines.map((l) => ({ categoryId: l.categoryId, ...named(l.categoryId), child: !!l.parentBudgetId, budgeted: l.amount, spent: l.spent, remaining: l.amount - l.spent, previousRatio: l.history[0]?.ratio ?? null, over: l.state === "over" })),
    envelopes: env.envelopes.map((e) => {
      const r = e.closed ?? e.preview;
      return { name: e.name, allocation: r.allocation, carriedIn: r.carriedIn, spent: r.spent, rest: r.rest, toSavings: r.toSavings, carryOut: r.carryOut, released: r.released, overspent: r.overspent, deducted: r.deducted, toReturn: e.toReturn };
    }),
    savings: {
      potential: savings.indicators.potential,
      allocated: savings.indicators.allocated,
      actual: savings.indicators.actual,
      transfers: frame.ledger.views
        .filter((v) => v.transaction.kind === "transfer" && inMonth(v.transaction.date) && balances.some((b) => b.type === "savings" && b.accountId === v.transaction.counterAccountId))
        .reduce((a, v) => a + v.transaction.amount, 0),
      declared: savSum.amount === null ? null : { amount: savSum.amount, date: end, estimated: savSum.estimated > 0 || savSum.unknown > 0 },
    },
    accounts: balances.map((b) => ({ name: b.name, type: b.type, liquid: b.liquid, declared: b.base, basis: b.basis, amount: b.amount, reliability: b.reliability, ageDays: b.ageDays })),
    position: {
      liquidity: liq.amount,
      cash: cashSum.amount,
      savings: savSum.amount,
      receivables: fin.receivable,
      debt: fin.debt.outstanding,
      net: liq.amount === null || (savSum.amount === null && savSum.count > 0) || fin.debt.outstanding === null || fin.receivable === null ? null : liq.amount + (savSum.amount ?? 0) + fin.receivable - fin.debt.outstanding,
      undeclared: liq.unknown,
      estimated: liq.estimated + savSum.estimated,
    },
    loans: loans.map((c) => ({
      name: c.name,
      rate: c.rate?.rate ?? null,
      outstanding: c.outstanding.amount,
      outstandingDate: lastDecl(c)?.date ?? null,
      freshness: freshAt(lastDecl(c)?.date ?? null),
      principal: repaidOf(c, "principal"),
      interest: repaidOf(c, "interest"),
      fees: repaidOf(c, "fees"),
      monthly: c.monthlyPayment,
      end: c.expectedEndDate,
    })),
    debts: live
      .filter((c) => c.type === "debt" || c.type === "receivable")
      .map((c) => ({ name: c.name, direction: c.type === "debt" ? ("owe" as const) : ("owed" as const), outstanding: c.outstanding.amount, asOf: lastDecl(c)?.date ?? null, freshness: freshAt(lastDecl(c)?.date ?? null), monthly: c.monthlyPayment, end: c.expectedEndDate })),
    installments: live
      .filter((c) => c.type === "installment" && c.installments)
      .map((c) => ({ name: c.name, total: c.installments!.lines.reduce((s, l) => s + l.amount, 0), remaining: c.installments!.outstanding, end: [...c.installments!.lines].reverse().find((l) => l.date)?.date ?? null })),
    projection: proj
      ? {
          asOf: today,
          scenario: proj.result.scenario,
          start: proj.result.start.amount,
          startComplete: proj.result.start.complete !== null,
          income: next ? next.income.known + next.income.estimated : 0,
          variable: next?.variable ?? null,
          loans: next?.loans ?? 0,
          horizons,
          missing: proj.result.missing.length,
          missingInputs: proj.result.missing,
          endings: proj.result.endings.filter((e) => e.within).map((e) => ({ name: e.name, date: e.endDate })),
          reliability: proj.result.reliability,
        }
      : null,
    limitations: extra.limitations,
    adjustments,
    notes: extra.notes,
    reason: extra.reason,
  };
}

/** Audit entries of the month that changed money (transaction amounts, deletions, balance corrections) — at most 8, newest first. */
async function moneyAdjustments(db: Executor, ctx: Ctx, m: IsoMonth): Promise<ClosingSnapshot["adjustments"]> {
  const rows = await db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.ownerId, ctx.ownerId),
        sql`${auditLog.months} @> ARRAY[${m}]::text[]`,
        sql`((${auditLog.entity} = 'transaction' AND ${auditLog.action} IN ('update','delete')) OR (${auditLog.entity} = 'account' AND ${auditLog.action} = 'correct-balance'))`,
      ),
    )
    .orderBy(desc(auditLog.at))
    .limit(200);
  const amountOf = (v: unknown): number | null => {
    const o = v as { transaction?: { amount?: number }; amount?: number } | null;
    return typeof o?.transaction?.amount === "number" ? o.transaction.amount : typeof o?.amount === "number" ? o.amount : null;
  };
  return rows
    .map((r) => ({ at: r.at.toISOString(), entity: r.entity, action: r.action, before: amountOf(r.before), after: amountOf(r.after), reason: r.reason }))
    .filter((r) => r.action === "delete" || r.before !== r.after)
    .slice(0, 8);
}

// ───────────────────────────── views ─────────────────────────────

async function currentReports(db: Executor, ctx: Ctx, m: IsoMonth, revision: number) {
  return db
    .select({ id: reportVersions.id, status: reportVersions.status, locale: reportVersions.locale, generatedAt: reportVersions.generatedAt })
    .from(reportVersions)
    .where(and(eq(reportVersions.ownerId, ctx.ownerId), eq(reportVersions.month, m), eq(reportVersions.revision, revision)))
    .orderBy(asc(reportVersions.createdAt));
}

async function latestDelivery(db: Executor, ctx: Ctx, reportId: string) {
  const [d] = await db
    .select()
    .from(emailDeliveries)
    .where(and(eq(emailDeliveries.ownerId, ctx.ownerId), eq(emailDeliveries.reportVersionId, reportId)))
    .orderBy(desc(emailDeliveries.createdAt))
    .limit(1);
  return d ?? null;
}

/** The limitations a confirmation would freeze: every warning, with its acknowledgement time. */
function limitationsOf(steps: ReturnType<typeof closingSteps>, acks: readonly ClosingAck[]): ClosingSnapshot["limitations"] {
  return closingWarnings(steps).map((w) => ({ ...w, at: acks.find((a) => a.key === w.key && a.fingerprint === w.fingerprint)?.at ?? "" }));
}

/** The closing screen of one month: state, steps, details, the snapshot it would freeze, versions and reports. */
/**
 * The closing screen's data. `projection`: include the projection in the
 * preview snapshot — the screen never shows it (Part D: one engine run less
 * per page); the CLI's live month output asks for it.
 */
export async function closingView(db: Executor, ctx: Ctx, m: IsoMonth, today: IsoDate, opts: { projection?: boolean } = {}) {
  m = parse(month, m);
  const row = await closingRow(db, ctx, m);
  const { facts, detail } = await closingFacts(db, ctx, m, today, row);
  const steps = closingSteps(facts);
  const versions = await db.select().from(closingVersions).where(and(eq(closingVersions.ownerId, ctx.ownerId), eq(closingVersions.month, m))).orderBy(desc(closingVersions.revision));
  const current = versions[0] ?? null;
  // the snapshot the confirmation would freeze: while preparing, and to show what changed — not for a closed month (its own snapshot is shown)
  const preview = facts.closable.ok && facts.status !== "closed"
    ? await buildSnapshot(db, ctx, m, today, { limitations: limitationsOf(steps, row?.acks ?? []), notes: row?.notes ?? null, reason: row?.reason ?? null, validation: closingQuality(steps), facts, skipProjection: !opts.projection })
    : null;
  const reports = versions.length
    ? await db
        .select({ id: reportVersions.id, revision: reportVersions.revision, locale: reportVersions.locale, status: reportVersions.status, generatedAt: reportVersions.generatedAt, errorCode: reportVersions.errorCode, pages: reportVersions.pages })
        .from(reportVersions)
        .where(and(eq(reportVersions.ownerId, ctx.ownerId), eq(reportVersions.month, m)))
        .orderBy(desc(reportVersions.revision), asc(reportVersions.locale))
    : [];
  const kind: ClosingKind = closingKind(facts.status, current?.quality ?? null);
  // D-027: how the version in force is worded, from its frozen coverage
  const currentAs: ClosedAs | null = current ? closedAs(current.quality, statementScope((current.snapshot as ClosingSnapshot).indicators.coverage)) : null;
  // UI-014: the latest email of the version in force (same delivery records and states as the report page)
  const inForce = current ? reports.filter((r) => r.revision === current.revision).map((r) => r.id) : [];
  const [lastDelivery] = inForce.length ? await deliveriesOf(db, ctx, inForce) : [];
  return {
    month: m,
    today,
    row: row ? { status: row.status, revision: row.revision, dataRev: row.dataRev, startedAt: row.startedAt.toISOString(), closedAt: row.closedAt?.toISOString() ?? null, confirmedAt: row.confirmedAt?.toISOString() ?? null, invalidatedAt: row.invalidatedAt?.toISOString() ?? null, invalidation: row.invalidation, sources: row.invalidationSources, notes: row.notes, reason: row.reason, resolutions: row.resolutions } : null,
    kind,
    closedAs: currentAs,
    lastDelivery: lastDelivery ? { reportId: lastDelivery.reportId, status: lastDelivery.status, address: lastDelivery.address, at: lastDelivery.sentAt ?? lastDelivery.createdAt } : null,
    autoSend: facts.email?.auto ?? false,
    facts,
    steps,
    progress: closingProgress(steps),
    confirm: confirmability(steps, facts.closable),
    detail,
    preview,
    current: current ? { id: current.id, revision: current.revision, quality: current.quality, confirmedAt: current.confirmedAt.toISOString(), snapshot: current.snapshot as ClosingSnapshot } : null,
    diff: current && preview && (facts.status === "revalidate" || facts.status === "in_progress") ? snapshotDiff(current.snapshot as ClosingSnapshot, preview) : [],
    versions: versions.map((v) => ({ id: v.id, revision: v.revision, quality: v.quality, confirmedAt: v.confirmedAt.toISOString(), reason: v.reason, origin: v.origin })),
    reports: reports.map((r) => ({ ...r, generatedAt: r.generatedAt?.toISOString() ?? null })),
    changes: row && (facts.status === "revalidate" || (facts.status === "in_progress" && row.revision > 0)) ? await changesSince(db, ctx, m, current?.confirmedAt ?? null) : [],
  };
}

/** Audit entries touching the month since its confirmation (what made it « à revalider »). */
async function changesSince(db: Executor, ctx: Ctx, m: IsoMonth, since: Date | null) {
  if (!since) return [];
  const rows = await db
    .select({ at: auditLog.at, entity: auditLog.entity, entityId: auditLog.entityId, action: auditLog.action, origin: auditLog.origin })
    .from(auditLog)
    .where(and(eq(auditLog.ownerId, ctx.ownerId), sql`${auditLog.at} > ${since}`, sql`EXISTS (SELECT 1 FROM unnest(${auditLog.months}) x WHERE x <= ${m})`, sql`${auditLog.entity} NOT IN ('month_closing','review_item','preferences')`))
    .orderBy(desc(auditLog.at))
    .limit(50);
  return rows.map((r) => ({ ...r, at: r.at.toISOString() }));
}

export interface ClosingListItem {
  month: IsoMonth;
  kind: ClosingKind | "not-closable";
  reason: "not-over" | "before-history" | "partial-history" | "historical" | null;
  /** A month before active tracking began: its latest review, if any (its state is on the month's own page). */
  review: { revision: number; reviewedAt: string } | null;
  closedAt: string | null;
  confirmedAt: string | null;
  revision: number;
  coverage: number | null;
  /** D-027: wording of the version in force (closed months), from its frozen coverage. */
  closedAs: ClosedAs | null;
  report: { id: string; status: string } | null;
}

/** The months of the history (newest first) with their closing state. */
export async function listClosings(db: Executor, ctx: Ctx, today: IsoDate, count = 13): Promise<ClosingListItem[]> {
  const [start, rows, versions, reports, cov, prefs, reviews] = await Promise.all([
    historyStart(db, ctx),
    db.select().from(monthClosings).where(eq(monthClosings.ownerId, ctx.ownerId)),
    db
      .select({ month: closingVersions.month, revision: closingVersions.revision, quality: closingVersions.quality, coverage: sql<{ ratio: number | null; unknown: number }>`${closingVersions.snapshot}->'indicators'->'coverage'` })
      .from(closingVersions)
      .where(eq(closingVersions.ownerId, ctx.ownerId)),
    db.select({ id: reportVersions.id, month: reportVersions.month, revision: reportVersions.revision, status: reportVersions.status }).from(reportVersions).where(eq(reportVersions.ownerId, ctx.ownerId)),
    coverageInputs(db, ctx),
    getPreferences(db, ctx),
    db.select({ month: monthReviews.month, revision: monthReviews.revision, reviewedAt: monthReviews.reviewedAt }).from(monthReviews).where(eq(monthReviews.ownerId, ctx.ownerId)),
  ]);
  const activeFrom = prefs.tracking.activeFrom;
  const cur = monthOf(today);
  const first = start ? monthOf(start) : cur;
  const out: ClosingListItem[] = [];
  for (let k = 0; k < count; k++) {
    const m = shiftMonth(cur, -k);
    if (m < first && !rows.some((r) => r.month === m)) break;
    const r = rows.find((x) => x.month === m);
    const c = closableOf(m, today, start, activeFrom);
    const v = r && r.revision > 0 ? versions.find((x) => x.month === m && x.revision === r.revision) : undefined;
    const rep = r && r.revision > 0 ? reports.find((x) => x.month === m && x.revision === r.revision) : undefined;
    const covM = await monthStatementCoverage(db, ctx, m, today, cov);
    out.push({
      month: m,
      kind: r ? closingKind(r.status, v?.quality ?? null) : c.ok ? "open" : "not-closable",
      reason: c.ok ? null : c.reason,
      closedAt: r?.closedAt?.toISOString() ?? null,
      confirmedAt: r?.confirmedAt?.toISOString() ?? null,
      revision: r?.revision ?? 0,
      coverage: covM.ratio,
      closedAs: v && r?.status === "closed" ? closedAs(v.quality, statementScope(v.coverage)) : null,
      report: rep ? { id: rep.id, status: rep.status } : null,
      review: (() => {
        const last = reviews.filter((x) => x.month === m).sort((a, b) => b.revision - a.revision)[0];
        return last ? { revision: last.revision, reviewedAt: last.reviewedAt.toISOString() } : null;
      })(),
    });
  }
  return out;
}

// ───────────────────────────── preparation ─────────────────────────────

/** The month's closing row, created (« clôture en cours ») when the month can be closed. */
async function openRow(tx: FinTx, ctx: Ctx, m: IsoMonth, today: IsoDate): Promise<ClosingRow> {
  const c = closableOf(m, today, await historyStart(tx, ctx), (await getPreferences(tx, ctx)).tracking.activeFrom);
  if (!c.ok) throw new ServiceError("forbidden-state", c.reason);
  await tx.insert(monthClosings).values({ ownerId: ctx.ownerId, month: m }).onConflictDoNothing();
  const [row] = await tx.select().from(monthClosings).where(and(eq(monthClosings.ownerId, ctx.ownerId), eq(monthClosings.month, m))).for("update");
  return row!;
}

async function preparing(tx: FinTx, ctx: Ctx, m: IsoMonth, today: IsoDate): Promise<ClosingRow> {
  const row = await openRow(tx, ctx, m, today);
  if (row.status !== "in_progress") throw new ServiceError("forbidden-state", row.status === "closed" ? "closed" : "revalidate");
  return row;
}

export async function startClosing(db: FinDb, ctx: Ctx, m: string, today: IsoDate) {
  m = parse(month, m);
  return inTransaction(db, async (tx) => {
    const row = await openRow(tx, ctx, m, today);
    if (row.revision === 0 && row.createdAt.getTime() === row.updatedAt.getTime()) await audit(tx, ctx, { entity: "month_closing", entityId: m, action: "start", months: [m] });
    return { status: row.status };
  });
}

export const ackWarningInput = z.object({ month, key: z.string().min(3).max(60), fingerprint: z.string().min(1).max(4000) }).strict();

/** Acknowledges a warning as it is now (« je sais » — it becomes a limitation of the closing). */
export async function acknowledgeWarning(db: FinDb, ctx: Ctx, raw: z.input<typeof ackWarningInput>, today: IsoDate) {
  const input = parse(ackWarningInput, raw);
  const row0 = await closingRow(db, ctx, input.month);
  const { facts } = await closingFacts(db, ctx, input.month, today, row0);
  const w = closingWarnings(closingSteps(facts)).find((x) => x.key === input.key);
  if (!w) throw new ServiceError("not-found", "warning");
  if (w.fingerprint !== input.fingerprint) throw new ServiceError("stale", "warning-changed");
  return inTransaction(db, async (tx) => {
    const row = await preparing(tx, ctx, input.month, today);
    const acks = [...row.acks.filter((a) => a.key !== w.key), { key: w.key, fingerprint: w.fingerprint, at: new Date().toISOString() }];
    await tx.update(monthClosings).set({ acks }).where(eq(monthClosings.id, row.id));
    await audit(tx, ctx, { entity: "month_closing", entityId: input.month, action: "acknowledge", after: { key: w.key, kind: w.kind, count: w.count }, months: [input.month] });
    return isAcknowledged(w, acks);
  });
}

export const withdrawAckInput = z.object({ month, key: z.string().min(3).max(60) }).strict();

export async function withdrawAcknowledgement(db: FinDb, ctx: Ctx, raw: z.input<typeof withdrawAckInput>, today: IsoDate) {
  const input = parse(withdrawAckInput, raw);
  return inTransaction(db, async (tx) => {
    const row = await preparing(tx, ctx, input.month, today);
    await tx.update(monthClosings).set({ acks: row.acks.filter((a) => a.key !== input.key) }).where(eq(monthClosings.id, row.id));
    await audit(tx, ctx, { entity: "month_closing", entityId: input.month, action: "withdraw-acknowledgement", before: { key: input.key }, months: [input.month] });
  });
}

export const reviewedInput = z.object({ month, step: z.enum(REVIEW_STEPS), reviewed: z.boolean() }).strict();

export async function markReviewed(db: FinDb, ctx: Ctx, raw: z.input<typeof reviewedInput>, today: IsoDate) {
  const input = parse(reviewedInput, raw);
  return inTransaction(db, async (tx) => {
    const row = await preparing(tx, ctx, input.month, today);
    const reviewed = { ...row.reviewed };
    if (input.reviewed) reviewed[input.step] = new Date().toISOString();
    else delete reviewed[input.step];
    await tx.update(monthClosings).set({ reviewed }).where(eq(monthClosings.id, row.id));
  });
}

export const notesInput = z.object({ month, notes: z.string().max(4000) }).strict();

export async function setClosingNotes(db: FinDb, ctx: Ctx, raw: z.input<typeof notesInput>, today: IsoDate) {
  const input = parse(notesInput, raw);
  return inTransaction(db, async (tx) => {
    const row = await preparing(tx, ctx, input.month, today);
    await tx.update(monthClosings).set({ notes: input.notes.trim() || null }).where(eq(monthClosings.id, row.id));
  });
}

export const resolutionInput = z.object({ month, envelopeId: z.uuid(), resolution: z.enum(["deduct_available", "carry_deficit", "record_only"]).nullable() }).strict();

/** Step 12: how an envelope deficit that savings cannot cover is resolved (savings never go negative). */
export async function setDeficitResolution(db: FinDb, ctx: Ctx, raw: z.input<typeof resolutionInput>, today: IsoDate) {
  const input = parse(resolutionInput, raw);
  return inTransaction(db, async (tx) => {
    const row = await preparing(tx, ctx, input.month, today);
    const resolutions = { ...row.resolutions };
    if (input.resolution) resolutions[input.envelopeId] = input.resolution;
    else delete resolutions[input.envelopeId];
    await tx.update(monthClosings).set({ resolutions }).where(eq(monthClosings.id, row.id));
  });
}

export const revalidateInput = z.object({ month, reason: z.string().trim().max(300).default("") }).strict();

/**
 * Reopens a closed (or changed) month for a new confirmation. The revision
 * in force, its snapshot and reports stay archived and unchanged until a
 * new confirmation replaces them; reviews are asked again.
 */
export async function beginRevalidation(db: FinDb, ctx: Ctx, raw: z.input<typeof revalidateInput>, today: IsoDate) {
  const input = parse(revalidateInput, raw);
  return inTransaction(db, async (tx) => {
    const row = await openRow(tx, ctx, input.month, today);
    if (row.status === "in_progress") return { status: row.status };
    await tx.update(monthClosings).set({ status: "in_progress", reviewed: {}, reason: input.reason || null }).where(eq(monthClosings.id, row.id));
    await audit(tx, ctx, { entity: "month_closing", entityId: input.month, action: "revalidate", before: { status: row.status, revision: row.revision }, after: { reason: input.reason || null }, months: [input.month] });
    return { status: "in_progress" as const };
  });
}

// ───────────────────────────── confirmation ─────────────────────────────

export const confirmInput = z.object({ month, dataRev: z.int().min(0) }).strict();

export interface ConfirmResult {
  changed: boolean;
  revision: number;
  versionId: string;
  reportIds: string[];
  /** Later closed months whose envelope closing no longer matches (marked to revalidate). */
  dependent: IsoMonth[];
}

/**
 * Confirms the month: refuses while anything blocks, a warning is not
 * acknowledged or a review step is open, or when the data changed since the
 * screen was computed (`dataRev`). Atomic: envelope closing, frozen
 * snapshot, closing state, report queue and audit in one transaction.
 * Idempotent: confirming a closed month again, or a revalidation whose
 * content is identical, creates no revision, allocation, report or email.
 */
export async function confirmClosing(db: FinDb, ctx: Ctx, raw: z.input<typeof confirmInput>, today: IsoDate): Promise<ConfirmResult> {
  const input = parse(confirmInput, raw);
  const m = input.month;
  return inTransaction(db, async (tx) => {
    // lock order (no deadlock with the envelope closing or a writer's trigger): closing, envelopes, then the month's row
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`closing:${ctx.ownerId}`}))`);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`envelopes:${ctx.ownerId}`}))`);
    const [row] = await tx.select().from(monthClosings).where(and(eq(monthClosings.ownerId, ctx.ownerId), eq(monthClosings.month, m))).for("update");
    if (!row) throw new ServiceError("forbidden-state", "not-started");
    const versionOf = async (rev: number) => (await tx.select().from(closingVersions).where(and(eq(closingVersions.ownerId, ctx.ownerId), eq(closingVersions.month, m), eq(closingVersions.revision, rev))))[0];
    if (row.status === "closed") {
      const v = await versionOf(row.revision);
      return { changed: false, revision: row.revision, versionId: v!.id, reportIds: [], dependent: [] };
    }
    if (row.status !== "in_progress") throw new ServiceError("forbidden-state", "revalidate");
    if (row.dataRev !== input.dataRev) throw new ServiceError("stale", "data-changed");

    const { facts } = await closingFacts(tx, ctx, m, today, row);
    const steps = closingSteps(facts);
    const can = confirmability(steps, facts.closable);
    if (!can.ok) throw new ServiceError("forbidden-state", can.blocking.length ? `blocked:${can.blocking.join(",")}` : `pending:${can.pending.join(",")}`);

    // the closing's own writes do not invalidate it (fin.closing), only other writers do
    await tx.execute(sql`SELECT set_config('fin.closing', 'on', true)`);
    const env = facts.envelopes.count ? await closeEnvelopeMonthIn(tx, ctx, { month: m, resolutions: row.resolutions as Record<string, Resolution> }) : { changed: false, revision: 0, toRevalidate: [] as IsoMonth[] };
    const snapshot = await buildSnapshot(tx, ctx, m, today, { limitations: limitationsOf(steps, row.acks), notes: row.notes, reason: row.reason, validation: closingQuality(steps), facts });
    const hash = sha256(snapshotContent(snapshot));
    const now = new Date();

    // same content as the revision in force: confirmed again, nothing new
    const current = row.revision > 0 ? await versionOf(row.revision) : undefined;
    if (current && current.snapshotSha256 === hash) {
      await tx.update(monthClosings).set({ status: "closed", confirmedAt: now, invalidatedAt: null, invalidation: null, invalidationSources: [], reason: null }).where(eq(monthClosings.id, row.id));
      await audit(tx, ctx, { entity: "month_closing", entityId: m, action: "confirm-unchanged", after: { revision: row.revision }, months: [m] });
      await tx.execute(sql`SELECT set_config('fin.closing', 'off', true)`);
      return { changed: false, revision: row.revision, versionId: current.id, reportIds: [], dependent: [] };
    }

    const revision = row.revision + 1;
    const [version] = await tx
      .insert(closingVersions)
      .values({ ownerId: ctx.ownerId, month: m, revision, quality: snapshot.indicators.validation, origin: ctx.origin, snapshot, snapshotSha256: hash, reason: row.reason })
      .returning();
    await tx
      .update(monthClosings)
      .set({ status: "closed", revision, closedAt: row.closedAt ?? now, confirmedAt: now, invalidatedAt: null, invalidation: null, invalidationSources: [], reason: null })
      .where(eq(monthClosings.id, row.id));
    // D-025: a new version of this month (its envelope allocations, savings, figures) may change every later closed month —
    // marked « dependent » now, then the closing check restores each one whose validated content stays identical
    // (every later month's data revision moves too: a preparation in progress or a running check sees the change)
    const later = await tx
      .update(monthClosings)
      .set({
        dataRev: sql`${monthClosings.dataRev} + 1`,
        status: sql`CASE WHEN ${monthClosings.status} = 'closed' THEN 'revalidate' ELSE ${monthClosings.status} END`,
        invalidatedAt: sql`CASE WHEN ${monthClosings.status} = 'closed' THEN now() ELSE ${monthClosings.invalidatedAt} END`,
        invalidation: sql`CASE WHEN ${monthClosings.status} = 'closed' THEN 'dependent' ELSE ${monthClosings.invalidation} END`,
        invalidationSources: sql`CASE WHEN ${monthClosings.status} IN ('closed','revalidate') AND NOT ('month_closings' = ANY (${monthClosings.invalidationSources})) THEN array_append(${monthClosings.invalidationSources}, 'month_closings') ELSE ${monthClosings.invalidationSources} END`,
      })
      .where(and(eq(monthClosings.ownerId, ctx.ownerId), sql`${monthClosings.month} > ${m}`))
      .returning({ month: monthClosings.month, status: monthClosings.status, invalidation: monthClosings.invalidation });
    const dependents = later.filter((x) => x.status === "revalidate" && x.invalidation === "dependent").map((x) => x.month);
    const dependent = [...new Set([...env.toRevalidate.filter((x) => x > m), ...dependents])].sort();
    if (dependents.length) await tx.execute(sql`SELECT fin.queue_closing_check(${ctx.ownerId})`);
    // the report of this revision, in the report language (generated by the job queue)
    const prefs = await getPreferences(tx, ctx);
    const locale = prefs.reports.locale ?? prefs.locale;
    const [report] = await tx.insert(reportVersions).values({ ownerId: ctx.ownerId, closingVersionId: version!.id, month: m, revision, locale }).returning({ id: reportVersions.id });
    await tx.insert(jobs).values({ ownerId: ctx.ownerId, kind: "report", key: `report:${report!.id}`, refId: report!.id });
    await audit(tx, ctx, {
      entity: "month_closing",
      entityId: m,
      action: revision === 1 ? "close" : "reclose",
      before: row.revision ? { revision: row.revision } : null,
      after: { revision, quality: snapshot.indicators.validation, sha256: hash, envelopeRevision: env.revision || null, limitations: snapshot.limitations.map((l) => l.key) },
      months: [m, ...dependent],
    });
    await tx.execute(sql`SELECT set_config('fin.closing', 'off', true)`);
    return { changed: true, revision, versionId: version!.id, reportIds: [report!.id], dependent };
  });
}

/**
 * The month as the canonical engines compute it now — never a validated
 * result (`validated: false`): the closing preview of a past month, or the
 * month so far (`partial`) for the current one. For an explicitly requested
 * financial analysis (CLI `month --amounts`); nothing is written.
 */
export async function liveSnapshot(db: Executor, ctx: Ctx, m: IsoMonth, today: IsoDate): Promise<{ snapshot: ClosingSnapshot; partial: boolean }> {
  m = parse(month, m);
  const row = await closingRow(db, ctx, m);
  const { facts } = await closingFacts(db, ctx, m, today, row);
  const steps = closingSteps(facts);
  const snapshot = await buildSnapshot(db, ctx, m, today, { limitations: limitationsOf(steps, row?.acks ?? []), notes: row?.notes ?? null, reason: null, validation: closingQuality(steps), facts });
  return { snapshot, partial: compareDates(monthEnd(m), today) >= 0 };
}

// ───────────────────────────── dependency check ─────────────────────────────

/**
 * The closing check (D-025, job `closing_check`). A change in an earlier
 * month marks every later closed month « dependent » at once (conservative).
 * This recomputes each one with the canonical engines: when nothing blocks
 * it, every warning is still acknowledged as it was and its content hash is
 * the validated version's, it goes back to « closed » — its validated
 * result did not depend on the change (audited `dependency-unchanged`).
 * Otherwise it stays to revalidate. A change during the check moves the
 * month's data revision: the month is left as is (that change queued the
 * check again). Never creates a version, an allocation or a report.
 */
export async function checkDependentClosings(db: FinDb, ctx: Ctx, today: IsoDate): Promise<{ restored: IsoMonth[]; changed: IsoMonth[] }> {
  const rows = await db
    .select()
    .from(monthClosings)
    .where(and(eq(monthClosings.ownerId, ctx.ownerId), eq(monthClosings.status, "revalidate"), eq(monthClosings.invalidation, "dependent")))
    .orderBy(asc(monthClosings.month));
  const restored: IsoMonth[] = [];
  const changed: IsoMonth[] = [];
  for (const row of rows) {
    const [version] = await db.select().from(closingVersions).where(and(eq(closingVersions.ownerId, ctx.ownerId), eq(closingVersions.month, row.month), eq(closingVersions.revision, row.revision)));
    if (!version) continue;
    // (read before the data: a change committed after this read moves data_rev and the restore below does not happen)
    const { facts } = await closingFacts(db, ctx, row.month, today, row);
    const steps = closingSteps(facts);
    const prep = steps.filter((x) => (PREPARATION_STEPS as readonly string[]).includes(x.key));
    const clean = facts.closable.ok && !prep.some((x) => x.state === "block") && closingWarnings(steps).every((w) => isAcknowledged(w, row.acks));
    const same =
      clean &&
      sha256(snapshotContent(await buildSnapshot(db, ctx, row.month, today, { limitations: limitationsOf(steps, row.acks), notes: row.notes, reason: null, validation: closingQuality(steps), facts, skipProjection: true }))) ===
        version.snapshotSha256;
    if (!same) {
      changed.push(row.month);
      continue;
    }
    const done = await inTransaction(db, async (tx) => {
      const upd = await tx
        .update(monthClosings)
        .set({ status: "closed", invalidatedAt: null, invalidation: null, invalidationSources: [] })
        .where(and(eq(monthClosings.id, row.id), eq(monthClosings.dataRev, row.dataRev), eq(monthClosings.status, "revalidate"), eq(monthClosings.invalidation, "dependent")))
        .returning({ id: monthClosings.id });
      if (upd.length) await audit(tx, ctx, { entity: "month_closing", entityId: row.month, action: "dependency-unchanged", after: { revision: row.revision, sources: row.invalidationSources }, months: [row.month] });
      return upd.length > 0;
    });
    if (done) restored.push(row.month);
  }
  return { restored, changed };
}

/** Whether a quality item concerns the closing's own steps (for links from À vérifier). */
export function concernsClosing(i: QualityItem): boolean {
  return CATEGORY_OF[i.kind] !== "finance" && i.months.length > 0;
}

