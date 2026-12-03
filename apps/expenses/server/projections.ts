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
import { effectiveRate, monthlyInterestEstimate } from "@/domain/commitments";
import { type IsoDate, addDays, addMonthsClamped, compareDates, dayOfMonth, daysInMonth, monthEnd, monthOf, monthStart, shiftMonth } from "@/domain/dates";
import { emptyDraft } from "@/domain/entry";
import { rangeCoverage } from "@/domain/imports/coverage";
import { occurrenceMovement, versionAt } from "@/domain/occurrences";
import type { ProjectionSettings, Scenario } from "@/domain/projection-settings";
import { type CommitmentInfo, type Flow, type FlowKind, type ProjectionInput, project } from "@/domain/projection/engine";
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
}

const HISTORY_MONTHS = 6;

export async function projectionInput(db: Executor, ctx: Ctx, today: IsoDate, opts: ProjectionOptions = {}): Promise<{ input: ProjectionInput; refs: Record<string, FlowRef>; settings: ProjectionSettings }> {
  const prefs = await getPreferences(db, ctx);
  const settings: ProjectionSettings = { ...prefs.projection, ...(opts.horizon ? { horizon: opts.horizon } : {}), ...(opts.scenario ? { scenario: opts.scenario } : {}) };
  const cur = monthOf(today);
  const end = monthEnd(shiftMonth(cur, settings.horizon));
  const thresholds = { attentionDays: prefs.freshness.balanceAttentionDays, unreliableDays: prefs.freshness.balanceUnreliableDays };

  // ── start: liquid accounts' current estimates (declared + confirmed movements since, once)
  const balances = (await accountBalances(db, ctx, today, end)).filter((b) => b.liquid && !b.archived);
  const liquid = new Set(balances.map((b) => b.accountId));
  const start = balances
    .filter((b) => b.declared)
    .map((b) => ({ accountId: b.accountId, name: b.name, declared: { date: b.declared!.date, amount: b.declared!.amount }, estimated: b.estimate.estimated, freshness: b.estimate.freshness, reliability: b.estimate.reliability }));
  const undeclared = balances.filter((b) => !b.declared).map((b) => ({ accountId: b.accountId, name: b.name }));

  const refs: Record<string, FlowRef> = {};
  const flows: Flow[] = [];
  const add = (f: Flow, href: string, txKind: string | null = null) => {
    flows.push(f);
    refs[f.id] = { label: f.label, txKind, kind: f.kind, date: f.date, amount: f.amount, certainty: f.certainty, href };
  };
  const merchantNames = new Map((await db.select({ id: merchants.id, name: merchants.name }).from(merchants).where(eq(merchants.ownerId, ctx.ownerId))).map((m) => [m.id, m.name]));

  // ── recorded operations: expected settlements on liquid accounts after today
  const from = addDays(today, 1);
  const ledger = await rangeLedger(db, ctx, from, end);
  const views = new Map(ledger.views.map((v) => [v.transaction.id, v]));
  const { commitments, references } = await listCommitments(db, ctx, today);
  const commitmentType = new Map(commitments.map((c) => [c.id, c.type]));
  const posts = postingsOfLedger(ledger, from, end).postings.filter((p) => p.measure === "account_cash" && p.accountId && liquid.has(p.accountId) && p.date && compareDates(p.date, today) > 0);
  for (const [i, p] of posts.entries()) {
    const v = views.get(p.sourceId);
    if (!v) continue;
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
        label: (t.merchantId ? merchantNames.get(t.merchantId) : null) ?? t.counterparty ?? "",
      },
      `/transactions?tx=${t.id}`,
      t.kind === "card_settlement" ? "card_bill" : t.kind,
    );
  }

  // settlements with no known date: never placed on a date
  const [und] = await db
    .select({ n: sql<number>`count(*)::int`, s: sql<number>`coalesce(sum(${transactionSettlements.amount}), 0)::bigint` })
    .from(transactionSettlements)
    .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), isNull(transactionSettlements.date), eq(transactionSettlements.status, "expected")));

  // ── recurring occurrences
  const rules = await loadRules(db, ctx);
  const payCtx = await entryContext(db, ctx, emptyDraft("expense", today, "cash"), today);
  const upcoming = planned(rules, from, end, today).filter((o) => o.state === "upcoming");
  const entered = await likelyEnteredOccurrences(db, ctx, upcoming);
  const probable = upcoming.filter((o) => entered.has(`${o.ruleId}:${o.dueDate}`));
  const awaiting = planned(rules, today, today, today).filter((o) => o.state === "awaiting");
  const outstanding = new Map(commitments.map((c) => [c.id, c.outstanding.amount]));
  const rateOf = (cid: string | null, d: IsoDate) => {
    const c = commitments.find((x) => x.id === cid);
    return c && c.type === "loan" ? effectiveRate(c.terms, references, d).rate : null;
  };
  let unassigned = 0;
  let unassignedAmount = 0;
  for (const o of upcoming) {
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
    const interest = (o.kind === "loan_pay" || o.kind === "debt_pay") && o.commitmentId ? (monthlyInterestEstimate(outstanding.get(o.commitmentId) ?? 0, rateOf(o.commitmentId, o.date)) ?? 0) : 0;
    add(
      {
        id: `occ:${o.ruleId}:${o.dueDate}`,
        kind,
        date: m.date,
        amount: m.amount,
        certainty: o.amountKnown ? "known" : "estimated",
        origin: "occurrence",
        accounting: { income: o.kind === "income" ? o.amount : 0, expense: o.kind === "expense" ? o.amount : interest },
        commitmentId: o.commitmentId,
        label: o.ruleName,
      },
      `/settings/recurring/${o.ruleId}`,
    );
  }

  // ── loan / debt payments without a recurring rule: from the commitment's monthly payment, until its end
  const paidByRule = new Set(rules.filter((r) => !r.rule.archived && !r.rule.disabled).map((r) => r.rule.versions[versionAt(r.rule.versions, today)]?.commitmentId).filter(Boolean));
  for (const c of commitments) {
    if (c.archived || c.closed || (c.type !== "loan" && c.type !== "debt") || !c.monthlyPayment || paidByRule.has(c.id) || !c.accountId || !liquid.has(c.accountId)) continue;
    const anchor = c.startDate ?? today;
    // each payment on the anchor's day, clamped per month (31 → 28 Feb → 31 Mar), never drifting
    let k = Math.max(0, monthsFrom(anchor, today));
    if (compareDates(addMonthsClamped(anchor, k), today) <= 0) k++;
    for (let d = addMonthsClamped(anchor, k); compareDates(d, end) <= 0 && (!c.expectedEndDate || compareDates(d, c.expectedEndDate) <= 0); k++, d = addMonthsClamped(anchor, k)) {
      add(
        {
          id: `cm:${c.id}:${d}`,
          kind: c.type === "debt" ? "debt" : "loan",
          date: d,
          amount: -c.monthlyPayment,
          certainty: "known",
          origin: "commitment",
          accounting: { income: 0, expense: monthlyInterestEstimate(c.outstanding.amount ?? 0, rateOf(c.id, d)) ?? 0 },
          commitmentId: c.id,
          label: c.name,
        },
        `/statistics/finances/commitments/${c.id}`,
      );
    }
  }

  // ── variable expenses from usable history
  const startDay = await historyStart(db, ctx);
  const cov = await coverageInputs(db, ctx);
  const histFrom = monthStart(shiftMonth(cur, -HISTORY_MONTHS));
  const histLedger = await rangeLedger(db, ctx, histFrom, today);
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
      variable: fs.reduce((s, f) => s + f.amount, 0),
      oneOffs: fs.filter((f) => oneOffTx.has(f.txId)).reduce((s, f) => s + f.amount, 0),
    };
  });
  const defs = (await loadBudgets(db, ctx)).filter((d) => !d.archived);
  const tree = await categoryTree(db, ctx);
  const lines = defs.length ? budgetLines(defs, tree.rows.map((c) => ({ id: c.id, parentId: c.parentId })), cur, new Map()).filter((l) => !l.parentBudgetId) : [];
  const curFacts = facts.filter((f) => monthOf(f.purchaseDate) === cur && compareDates(f.purchaseDate, today) <= 0);
  const variable = variableBase(history, settings, lines.length ? lines.reduce((s, l) => s + l.amount, 0) : null, { variable: curFacts.reduce((s, f) => s + f.amount, 0), elapsedDays: dayOfMonth(today), days: daysInMonth(cur) });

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
      flows: flows.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)),
      variable,
      currentMonth,
      undated: { count: (und?.n ?? 0) + unassigned, amount: Number(und?.s ?? 0) + unassignedAmount },
      probable: { count: probable.length, amount: sumAmount(probable) },
      awaiting: { count: awaiting.length, amount: sumAmount(awaiting) },
      commitments: commitmentInfo,
      thresholds,
    },
  };
}

/** Whole months between two dates' months. */
function monthsFrom(a: IsoDate, b: IsoDate): number {
  return (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
}

/** The projection of the owner's data for a reference date (pure engine over the assembled input). */
export async function projection(db: Executor, ctx: Ctx, today: IsoDate, opts: ProjectionOptions = {}) {
  const { input, refs, settings } = await projectionInput(db, ctx, today, opts);
  return { result: project(input, settings.scenario), refs, settings };
}
