/**
 * Projection inputs (Phase 9): loads the owner's data and builds the pure
 * engine's explicit input (`domain/projection/engine.ts`) for a reference
 * date. The same assembly serves the screen, the dashboard, reports, the
 * CLI and exports. Nothing is written: no transaction is generated and no
 * declared balance changes.
 *
 * Each future movement is counted once:
 * - recorded operations: their expected settlements on liquid accounts
 *   (card bills, deferred card purchases not on a bill yet, instalments,
 *   future-dated entries) — a purchase paid through a card bill moves the
 *   account through the bill only;
 * - recurring occurrences still upcoming and not probably entered already
 *   (a probable match is left out and listed: never confirmed, never
 *   counted twice); past ones awaiting confirmation are listed apart;
 * - loan / debt payments from the commitment itself only when no recurring
 *   rule pays it.
 */
import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";

import { merchants, transactionSettlements } from "@/db/fin";
import { budgetLines } from "@/domain/budgets";
import { pendingPosition } from "@/domain/balances";
import { effectiveRate, monthlyInterestEstimate } from "@/domain/commitments";
import { type IsoDate, addDays, compareDates, dayOfMonth, daysInMonth, monthEnd, monthOf, monthStart, shiftMonth } from "@/domain/dates";
import { operationHref } from "@/domain/stats/drill";
import { emptyDraft } from "@/domain/entry";
import { rangeCoverage } from "@/domain/imports/coverage";
import { occurrenceMovement, versionAt } from "@/domain/occurrences";
import type { ProjectionSettings, Scenario } from "@/domain/projection-settings";
import { type CommitmentInfo, type Flow, type FlowKind, type ProjectionInput, applyLoanInterest, project, projectionMonths } from "@/domain/projection/engine";
import { type HistoryMonth, variableBase } from "@/domain/projection/history";
import { sufficientCoverage, trackingOf } from "@/domain/stats/quality";

import { accountBalances } from "./balances";
import { loadBudgets } from "./budgets";
import { listCommitments } from "./commitments";
import type { Ctx, Executor } from "./core";
import { entryContext } from "./entry";
import { coverageInputs } from "./imports";
import { getPreferences } from "./preferences";
import { likelyEnteredOccurrences, loadRules, planned } from "./recurring";
import { categoryTree, factsOfLedger, historyStart } from "./stats";
import { postingsOfLedger, rangeLedger } from "./transactions";

export interface ProjectionOptions {
  horizon?: 3 | 6 | 12;
  scenario?: Scenario;
}

/** A drill-down target for each projected flow (transaction, planned operation, commitment). */
export interface FlowRef {
  /** Merchant, counterparty or rule / commitment name; empty when none (the UI words the operation type). */
  label: string;
  /** Accounting kind of a recorded operation (fallback wording). */
  txKind: string | null;
  kind: FlowKind;
  date: IsoDate;
  amount: number;
  certainty: "known" | "estimated";
  href: string;
  /** An expected card debit no imported statement of its card confirms (REAL-018). */
  unverified?: boolean;
  /** QA-FINAL-01: due today or overdue, not confirmed — carried, with its own date. */
  due?: "today" | "overdue";
}

const HISTORY_MONTHS = 6;

export async function projectionInput(db: Executor, ctx: Ctx, today: IsoDate, opts: ProjectionOptions = {}): Promise<{ input: ProjectionInput; refs: Record<string, FlowRef>; settings: ProjectionSettings }> {
  const prefs = await getPreferences(db, ctx);
  const settings: ProjectionSettings = { ...prefs.projection, ...(opts.horizon ? { horizon: opts.horizon } : {}), ...(opts.scenario ? { scenario: opts.scenario } : {}) };
  const cur = monthOf(today);
  const end = monthEnd(shiftMonth(cur, settings.horizon));
  const thresholds = { attentionDays: prefs.freshness.balanceAttentionDays, unreliableDays: prefs.freshness.balanceUnreliableDays };

  // REAL-002: these reads do not depend on one another — asked together, the page waits for the slowest instead of their sum
  const from = addDays(today, 1);
  const histFrom = monthStart(shiftMonth(cur, -HISTORY_MONTHS));
  const [allBalances, cov, merchantRows, ledger, listed, undated, rules, payCtx, startDay, histLedger, budgetDefs, tree] = await Promise.all([
    accountBalances(db, ctx, today, end),
    coverageInputs(db, ctx),
    db.select({ id: merchants.id, name: merchants.name }).from(merchants).where(eq(merchants.ownerId, ctx.ownerId)),
    rangeLedger(db, ctx, from, end),
    listCommitments(db, ctx, today),
    // settlements with no known date: never placed on a date
    db
      .select({ n: sql<number>`count(*)::int`, s: sql<number>`coalesce(sum(${transactionSettlements.amount}), 0)::bigint` })
      .from(transactionSettlements)
      .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), isNull(transactionSettlements.date), eq(transactionSettlements.status, "expected"))),
    loadRules(db, ctx),
    entryContext(db, ctx, emptyDraft("expense", today, "cash"), today),
    historyStart(db, ctx),
    rangeLedger(db, ctx, histFrom, today),
    loadBudgets(db, ctx),
    categoryTree(db, ctx),
  ]);

  // ── start: liquid accounts' current estimates (declared + confirmed movements since, once)
  const balances = allBalances.filter((b) => b.liquid && !b.archived);
  const liquid = new Set(balances.map((b) => b.accountId));
  const start = balances
    .filter((b) => b.declared)
    .map((b) => ({ accountId: b.accountId, name: b.name, declared: { date: b.declared!.date, amount: b.declared!.amount }, estimated: b.estimate.estimated, freshness: b.estimate.freshness, reliability: b.estimate.reliability }));
  const undeclared = balances.filter((b) => !b.declared).map((b) => ({ accountId: b.accountId, name: b.name }));
  // QA-FINAL-01: where an unconfirmed movement of a liquid account stands against that account's declaration and today
  const declaredOn = new Map(balances.map((b) => [b.accountId, b.declared?.date ?? null]));
  const positionOf = (accountId: string, date: IsoDate) => pendingPosition(date, declaredOn.get(accountId) ?? null, today);
  const possiblyIncluded = { count: 0, amount: 0 };

  const refs: Record<string, FlowRef> = {};
  const flows: Flow[] = [];
  const add = (f: Flow, href: string, txKind: string | null = null) => {
    flows.push(f);
    refs[f.id] = { label: f.label, txKind, kind: f.kind, date: f.date, amount: f.amount, certainty: f.certainty, href, unverified: f.unverified, due: f.due };
  };
  const merchantNames = new Map(merchantRows.map((m) => [m.id, m.name]));

  // ── recorded operations: expected settlements on liquid accounts after today
  // a card purchase paid by no bill, on a day an imported statement of its card covers: the statement does not show it
  const absentFromStatement = (v: (typeof ledger.views)[number]) =>
    v.transaction.kind === "expense" && !!v.transaction.cardId && !v.settlements.some((x) => x.viaCardBillId) && cov.periods.some((p) => p.key === `card:${v.transaction.cardId}` && p.from <= v.transaction.date && v.transaction.date <= p.to);
  const views = new Map(ledger.views.map((v) => [v.transaction.id, v]));
  const { commitments, references } = listed;
  const commitmentType = new Map(commitments.map((c) => [c.id, c.type]));
  const posts = postingsOfLedger(ledger, from, end).postings.filter((p) => p.measure === "account_cash" && p.accountId && liquid.has(p.accountId) && p.date && compareDates(p.date, today) > 0);
  // QA-FINAL-01: expected settlements whose date has come but that are not confirmed — in neither the start (confirmed
  // movements only) nor the future: carried, marked, with their own date; on or before the declaration, only listed
  const histViews = new Map(histLedger.views.map((v) => [v.transaction.id, v]));
  const pastDue = postingsOfLedger(histLedger, histFrom, today).postings.filter((p) => p.measure === "account_cash" && p.accountId && liquid.has(p.accountId) && p.date && p.certainty !== "confirmed" && compareDates(p.date, today) <= 0);
  const recorded: { p: (typeof posts)[number]; v: (typeof ledger.views)[number]; due?: "today" | "overdue" }[] = [];
  for (const p of posts) {
    const v = views.get(p.sourceId);
    if (v) recorded.push({ p, v });
  }
  for (const p of pastDue) {
    const v = histViews.get(p.sourceId);
    if (!v) continue;
    const at = positionOf(p.accountId!, p.date!);
    if (at === "maybe-included") {
      possiblyIncluded.count++;
      possiblyIncluded.amount += p.amount;
    } else if (at === "due" || at === "overdue") recorded.push({ p, v, due: at === "due" ? "today" : "overdue" });
  }
  for (const [i, { p, v, due }] of recorded.entries()) {
    const t = v.transaction;
    const kind: FlowKind =
      t.kind === "card_settlement" || (t.kind === "expense" && t.cardId && !t.commitmentId)
        ? "card"
        : t.kind === "expense" && t.commitmentId
          ? "installment"
          : t.kind === "repayment"
            ? commitmentType.get(t.commitmentId ?? "") === "debt"
              ? "debt"
              : "loan"
            : t.kind === "income"
              ? "income"
              : t.kind === "collection"
                ? "receivable"
                : t.kind === "expense"
                  ? "fixed"
                  : "other";
    // a future-dated recorded operation is recognised then; otherwise it was recognised already
    const future = compareDates(t.date, today) > 0;
    add(
      {
        id: `tx:${t.id}:${i}`,
        kind,
        date: p.date!,
        amount: p.amount,
        certainty: "known",
        origin: "settlement",
        accounting: future ? { income: t.kind === "income" ? t.amount : 0, expense: t.kind === "expense" && t.funding === "personal" ? t.amount : t.kind === "repayment" ? (t.interest ?? 0) + (t.fees ?? 0) : 0 } : null,
        commitmentId: t.kind === "repayment" ? t.commitmentId : null,
        categories: future && t.kind === "expense" && t.funding === "personal" ? v.allocations.map((a) => ({ categoryId: a.categoryId, amount: a.amount })) : undefined,
        label: (t.merchantId ? merchantNames.get(t.merchantId) : null) ?? t.counterparty ?? "",
        ...(kind === "card" && absentFromStatement(v) ? { unverified: true } : {}),
        ...(due ? { due } : {}),
      },
      operationHref(t.id),
      t.kind === "card_settlement" ? "card_bill" : t.kind,
    );
  }

  const [und] = undated;

  // ── recurring occurrences
  const upcoming = planned(rules, from, end, today).filter((o) => o.state === "upcoming");
  const entered = await likelyEnteredOccurrences(db, ctx, upcoming);
  const probable = upcoming.filter((o) => entered.has(`${o.ruleId}:${o.dueDate}`));
  const awaitingAll = planned(rules, today, today, today).filter((o) => o.state === "awaiting");
  // QA-FINAL-01: a planned operation due today is still to come today — in the projection (carried, marked), unless
  // probably entered already; earlier ones stay the approved unresolved exposure (D-023)
  const dueToday = awaitingAll.filter((o) => o.date === today);
  const enteredToday = await likelyEnteredOccurrences(db, ctx, dueToday);
  const awaiting = awaitingAll.filter((o) => o.date !== today);
  let unassigned = 0;
  let unassignedAmount = 0;
  for (const o of [...dueToday.filter((x) => !enteredToday.has(`${x.ruleId}:${x.dueDate}`)), ...upcoming]) {
    if (entered.has(`${o.ruleId}:${o.dueDate}`)) continue;
    const r = rules.find((x) => x.row.id === o.ruleId)!;
    const v = r.rule.versions[o.version]!;
    const m = occurrenceMovement(v, o.date, o.amount, payCtx);
    if (!m) {
      unassigned++;
      unassignedAmount += o.amount;
      continue;
    }
    if (!liquid.has(m.accountId)) continue;
    const kind: FlowKind = o.kind === "income" ? "income" : o.kind === "loan_pay" ? "loan" : o.kind === "debt_pay" ? "debt" : o.kind === "recv_pay" ? "receivable" : "fixed";
    // (its cash may come later than its date — a deferred card: then it is simply a future flow)
    const at = compareDates(m.date, today) <= 0 ? positionOf(m.accountId, m.date) : "future";
    if (at === "maybe-included") {
      possiblyIncluded.count++;
      possiblyIncluded.amount += m.amount;
      continue;
    }
    add(
      {
        id: `occ:${o.ruleId}:${o.dueDate}`,
        kind,
        date: m.date,
        amount: m.amount,
        certainty: o.amountKnown ? "known" : "estimated",
        origin: "occurrence",
        // loan / debt interest is set below on the projected remaining principal (applyLoanInterest)
        accounting: { income: o.kind === "income" ? o.amount : 0, expense: o.kind === "expense" ? o.amount : 0 },
        commitmentId: o.commitmentId,
        categories: o.kind === "expense" ? [{ categoryId: o.categoryId, amount: o.amount }] : undefined,
        label: o.ruleName,
        ...(at === "due" ? { due: "today" as const } : at === "overdue" ? { due: "overdue" as const } : {}),
      },
      `/settings/recurring/${o.ruleId}`,
    );
  }

  // ── loan / debt payments without a recurring rule: on the configured payment day (D-022), else the start's
  //    anniversary as an explicitly identified assumption; until the expected end
  const paidByRule = new Set(rules.filter((r) => !r.rule.archived && !r.rule.disabled).map((r) => r.rule.versions[versionAt(r.rule.versions, today)]?.commitmentId).filter(Boolean));
  const assumedPaymentDays: { id: string; name: string }[] = [];
  // months in which a payment of a commitment is recorded (any status): its contractual payment is not added again
  const recordedPayment = new Set(
    [...histLedger.views, ...ledger.views]
      .filter((v) => (v.transaction.kind === "repayment" || v.transaction.kind === "collection") && v.transaction.commitmentId)
      .flatMap((v) => [v.transaction.date, ...v.settlements.map((x) => x.date)].filter((d): d is IsoDate => !!d).map((d) => `${v.transaction.commitmentId}|${monthOf(d)}`)),
  );
  for (const c of commitments) {
    if (c.archived || c.closed || (c.type !== "loan" && c.type !== "debt") || !c.monthlyPayment || paidByRule.has(c.id) || !c.accountId || !liquid.has(c.accountId)) continue;
    const day = c.paymentDay ?? (c.startDate ? dayOfMonth(c.startDate) : null);
    if (c.paymentDay === null) assumedPaymentDays.push({ id: c.id, name: c.name });
    if (day === null) continue;
    // from the previous month: a payment day since the declaration that no recorded payment answers is overdue
    for (let k = -1; ; k++) {
      const m = shiftMonth(cur, k);
      const d = `${m}-${String(Math.min(day, daysInMonth(m))).padStart(2, "0")}`;
      if (compareDates(d, end) > 0 || (c.expectedEndDate && compareDates(d, c.expectedEndDate) > 0)) break;
      if (c.startDate && compareDates(d, c.startDate) <= 0) continue;
      if (recordedPayment.has(`${c.id}|${m}`)) continue;
      const at = compareDates(d, today) <= 0 ? positionOf(c.accountId, d) : "future";
      // on or before the declaration: the declared balance may hold it (listed); with no declaration, only today's counts
      if (at === "maybe-included") {
        if (k === 0) {
          possiblyIncluded.count++;
          possiblyIncluded.amount -= c.monthlyPayment;
        }
        continue;
      }
      if (at === "overdue" && declaredOn.get(c.accountId) == null) continue;
      add(
        {
          id: `cm:${c.id}:${d}`,
          kind: c.type === "debt" ? "debt" : "loan",
          date: d,
          amount: -c.monthlyPayment,
          certainty: "known",
          origin: "commitment",
          accounting: { income: 0, expense: 0 },
          commitmentId: c.id,
          label: c.name,
          ...(at === "due" ? { due: "today" as const } : at === "overdue" ? { due: "overdue" as const } : {}),
        },
        `/statistics/finances/commitments/${c.id}`,
      );
    }
  }

  // ── variable expenses from usable history
  const known = new Set(histLedger.views.filter((v) => v.transaction.commitmentId || v.transaction.kind === "repayment").map((v) => v.transaction.id));
  const totals = new Map(histLedger.views.map((v) => [v.transaction.id, v.transaction]));
  const facts = factsOfLedger(histLedger).filter((f) => f.measure === "expense" && f.personal && !f.recurring && !known.has(f.txId));
  const monthFacts = (m: string) => facts.filter((f) => monthOf(f.purchaseDate) === m);
  const history: HistoryMonth[] = Array.from({ length: HISTORY_MONTHS }, (_, i) => shiftMonth(cur, -(i + 1))).map((m) => {
    const fs = monthFacts(m);
    const oneOffTx = new Set(fs.filter((f) => f.kind === "expense" && (totals.get(f.txId)?.amount ?? 0) > settings.oneOffThreshold).map((f) => f.txId));
    return {
      month: m,
      usable: trackingOf(monthStart(m), monthEnd(m), startDay) === "full" && sufficientCoverage(rangeCoverage(monthStart(m), monthEnd(m), cov.requirements, cov.periods, today)),
      coverage: rangeCoverage(monthStart(m), monthEnd(m), cov.requirements, cov.periods, today).status,
      variable: fs.reduce((s, f) => s + f.amount, 0),
      oneOffs: fs.filter((f) => oneOffTx.has(f.txId)).reduce((s, f) => s + f.amount, 0),
    };
  });
  const defs = budgetDefs.filter((d) => !d.archived);
  const lines = defs.length ? budgetLines(defs, tree.rows.map((c) => ({ id: c.id, parentId: c.parentId })), cur, new Map()).filter((l) => !l.parentBudgetId) : [];
  const curFacts = facts.filter((f) => monthOf(f.purchaseDate) === cur && compareDates(f.purchaseDate, today) <= 0);
  const base = variableBase(history, settings, lines.length ? lines.reduce((s, l) => s + l.amount, 0) : null, { variable: curFacts.reduce((s, f) => s + f.amount, 0), elapsedDays: dayOfMonth(today), days: daysInMonth(cur) });
  // one-offs left out (only when the user turned the assumption on): listed, never silent
  const usedMonths = new Set(base.months);
  const oneOffItems = settings.excludeOneOff
    ? [...new Set(facts.filter((f) => usedMonths.has(monthOf(f.purchaseDate)) && f.kind === "expense" && (totals.get(f.txId)?.amount ?? 0) > settings.oneOffThreshold).map((f) => f.txId))].map((id) => ({
        txId: id,
        date: totals.get(id)!.date,
        amount: totals.get(id)!.amount,
      }))
    : [];
  // budget fallback per month, net of what is already planned or spent in the budgets' categories (never counted twice)
  const childrenOf = (id: string) => [id, ...tree.rows.filter((c) => c.parentId === id).map((c) => c.id)];
  const spentNow = (ids: string[]) => facts.filter((f) => monthOf(f.purchaseDate) === cur && compareDates(f.purchaseDate, today) <= 0 && f.categoryId && ids.includes(f.categoryId)).reduce((a, f) => a + f.amount, 0);
  const plannedIn = (m: string, ids: string[]) =>
    flows.filter((f) => monthOf(f.date) === m && f.categories).reduce((a, f) => a + f.categories!.filter((c) => c.categoryId && ids.includes(c.categoryId)).reduce((x, c) => x + c.amount, 0), 0);
  const byMonth: Record<string, number> | null =
    base.source === "budget"
      ? Object.fromEntries(
          projectionMonths(today, settings.horizon).map((r) => {
            const ls = budgetLines(defs, tree.rows.map((c) => ({ id: c.id, parentId: c.parentId })), r.month, new Map()).filter((l) => !l.parentBudgetId);
            return [r.month, ls.reduce((a, l) => a + Math.max(0, l.amount - (r.partial ? spentNow(childrenOf(l.categoryId)) : 0) - plannedIn(r.month, childrenOf(l.categoryId))), 0)];
          }),
        )
      : null;
  const covered = (accountId: string, m: string) => cov.requirements.some((q) => q.key === `acc:${accountId}` && compareDates(q.from, monthEnd(m)) <= 0 && (q.to === null || compareDates(q.to, monthStart(m)) >= 0));
  const outsideStatements = base.source === "history" ? allBalances.filter((b) => !b.archived && base.months.some((m) => !covered(b.accountId, m))).map((b) => b.name).sort((a, b) => a.localeCompare(b)) : [];
  const variable = { ...base, byMonth, oneOffItems, outsideStatements, monthly: byMonth ? (byMonth[shiftMonth(cur, 1)] ?? base.monthly) : base.monthly };

  // the current month's recognised income and expenses so far (accounting view)
  const allCur = factsOfLedger(histLedger).filter((f) => monthOf(f.purchaseDate) === cur && compareDates(f.purchaseDate, today) <= 0);
  const currentMonth = {
    income: allCur.filter((f) => f.measure === "income").reduce((s, f) => s + f.amount, 0),
    expense: allCur.filter((f) => f.measure === "expense" && f.personal).reduce((s, f) => s + f.amount, 0),
  };

  const commitmentInfo: CommitmentInfo[] = commitments
    .filter((c) => !c.archived && !c.closed)
    .map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      endDate: c.type === "installment" ? ([...(c.installments?.lines ?? [])].reverse().find((l) => l.date)?.date ?? null) : c.expectedEndDate,
      monthly: c.monthlyPayment ?? (c.type === "installment" ? (c.installments?.lines.find((l) => l.state === "future")?.amount ?? null) : null),
      outstanding: c.outstanding.amount,
      rateAt: c.type === "loan" ? (d: IsoDate) => effectiveRate(c.terms, references, d).rate : null,
      interestOf: monthlyInterestEstimate,
    }));

  // overdue planned operations: unresolved exposure, outside the projection, with their cash when calculable
  const exposureItems = awaiting.map((o) => {
    const r = rules.find((x) => x.row.id === o.ruleId)!;
    const m = occurrenceMovement(r.rule.versions[o.version]!, o.date, o.amount, payCtx);
    return { id: `occ:${o.ruleId}:${o.dueDate}`, name: o.ruleName, dueDate: o.dueDate, cash: m && liquid.has(m.accountId) ? m.amount : null, href: "/transactions/planned" };
  });
  const sumAmount = (os: typeof upcoming) => os.reduce((s, o) => s + o.amount, 0);
  return {
    settings,
    refs,
    input: {
      today,
      horizon: settings.horizon,
      settings,
      start,
      undeclared,
      flows: applyLoanInterest(flows, commitmentInfo).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)),
      variable,
      currentMonth,
      undated: { count: (und?.n ?? 0) + unassigned, amount: Number(und?.s ?? 0) + unassignedAmount },
      probable: { count: probable.length, amount: sumAmount(probable) },
      awaiting: { count: awaiting.length, amount: sumAmount(awaiting), items: exposureItems },
      possiblyIncluded,
      assumedPaymentDays,
      commitments: commitmentInfo,
      thresholds,
      recentIncome: factsOfLedger(histLedger).some((f) => f.measure === "income"),
    },
  };
}

export interface UpcomingItem {
  id: string;
  label: string;
  kind: FlowKind;
  /** The recorded operation's nature when there is one (`card_bill`, `expense`, `repayment`…). */
  txKind: string | null;
  date: IsoDate;
  /** Signed cash on a liquid account; null when not calculable (an overdue planned operation with no known account). */
  amount: number | null;
  certainty: "known" | "estimated";
  /**
   * `awaiting`: a planned operation past its date, not confirmed yet (exposure, D-023); `due` / `overdue`: an expected
   * movement whose date has come, not confirmed, carried in the projection with its own date (QA-FINAL-01).
   */
  state: "upcoming" | "awaiting" | "due" | "overdue";
  href: string;
}

/**
 * What is coming (REAL-005): every known dated movement of the next `days` days — expected settlements of recorded
 * operations (card debits, instalments, repayments), contractual payments, planned operations — exactly the flows
 * the projection uses, each once; and the planned operations already overdue, first. Estimated variable spending is
 * not a movement and is not listed.
 */
export function upcomingFlows(input: ProjectionInput, refs: Record<string, FlowRef>, days = 30): UpcomingItem[] {
  const until = addDays(input.today, days);
  const overdue: UpcomingItem[] = (input.awaiting?.items ?? []).map((o) => ({ id: o.id, label: o.name, kind: o.cash !== null && o.cash > 0 ? "income" : "fixed", txKind: null, date: o.dueDate, amount: o.cash, certainty: "known", state: "awaiting", href: o.href }));
  const coming: UpcomingItem[] = input.flows
    .filter((f) => compareDates(f.date, until) <= 0)
    .map((f) => ({ id: f.id, label: f.label, kind: f.kind, txKind: refs[f.id]?.txKind ?? null, date: f.date, amount: f.amount, certainty: f.certainty, state: f.due === "today" ? "due" : f.due === "overdue" ? "overdue" : "upcoming", href: refs[f.id]?.href ?? "/statistics/projections" }));
  // a day reads the same on every load: money in first, then the largest movement first
  const order = (a: UpcomingItem, b: UpcomingItem) => a.date.localeCompare(b.date) || Math.sign(b.amount ?? 0) - Math.sign(a.amount ?? 0) || Math.abs(b.amount ?? 0) - Math.abs(a.amount ?? 0) || a.id.localeCompare(b.id);
  // what is past its date first (overdue planned exposure, then carried movements), then what is to come
  const late = coming.filter((x) => x.state !== "upcoming");
  return [...overdue.sort(order), ...late.sort(order), ...coming.filter((x) => x.state === "upcoming").sort(order)];
}

/** The projection of the owner's data for a reference date (pure engine over the assembled input). */
export async function projection(db: Executor, ctx: Ctx, today: IsoDate, opts: ProjectionOptions = {}) {
  const { input, refs, settings } = await projectionInput(db, ctx, today, opts);
  return { result: project(input, settings.scenario), refs, settings, upcoming: upcomingFlows(input, refs) };
}
