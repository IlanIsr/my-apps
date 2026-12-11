/**
 * Recurring rules → expected occurrences (spec §13, IMPL_REF §6.6). Pure.
 *
 * Occurrences are computed from the rule's versions (never stored ahead of
 * time) and merged with the rows the user created by deciding: confirmed
 * (a transaction was created, or an existing one matched), ignored, or
 * adjusted (amount / date for that one time). Generation is therefore
 * idempotent; a decision is stored once per (rule, due date).
 *
 * An occurrence is never a transaction: it appears in no total, budget or
 * balance until confirmed or matched — only in projections while unresolved.
 */
import { deferredDebitDate } from "./cards";
import { type IsoDate, addDays, compareDates, daysBetween } from "./dates";
import { type Frequency, type Schedule, occurrencesFor, occurrenceState, type OccurrenceState } from "./recurrence";

export const RECURRING_KINDS = ["expense", "income", "loan_pay", "debt_pay", "recv_pay"] as const;
export type RecurringKind = (typeof RECURRING_KINDS)[number];

export const directionOfRecurring = (k: RecurringKind): "in" | "out" => (k === "income" || k === "recv_pay" ? "in" : "out");

export interface RulePayment {
  kind: "account" | "card" | "pm" | "cash" | "cibus";
  accountId: string | null;
  cardId: string | null;
  methodId: string | null;
}

export interface RuleVersion {
  effectiveDate: IsoDate;
  frequency: Frequency;
  anchor: IsoDate;
  day: number | null;
  every: number;
  unit: "day" | "week" | "month";
  kind: RecurringKind;
  amount: number;
  /** Fixed amount (true) or variable, shown as an estimate (false). */
  amountKnown: boolean;
  categoryId: string | null;
  merchantId: string | null;
  payment: RulePayment;
  commitmentId: string | null;
}

export interface RecurringRule {
  id: string;
  name: string;
  endDate: IsoDate | null;
  disabled: boolean;
  archived: boolean;
  versions: RuleVersion[];
}

export interface StoredOccurrence {
  dueDate: IsoDate;
  resolution: "confirmed" | "ignored" | null;
  transactionId: string | null;
  amountOverride: number | null;
  dateOverride: IsoDate | null;
  how: "created" | "matched" | null;
}

export interface Occurrence {
  dueDate: IsoDate;
  /** The date shown and used: the adjusted date, else the due date. */
  date: IsoDate;
  amount: number;
  amountKnown: boolean;
  version: number;
  state: OccurrenceState;
  overdueDays: number;
  adjusted: boolean;
  transactionId: string | null;
  how: "created" | "matched" | null;
}

export function scheduleOf(v: RuleVersion, endDate: IsoDate | null): Schedule {
  return { frequency: v.frequency, anchor: v.anchor, day: v.day, every: v.every, unit: v.unit, end: endDate };
}

/** Version index in force at a date (by effective date), or the first one. */
export function versionAt(versions: readonly RuleVersion[], date: IsoDate): number {
  let best = -1;
  versions.forEach((v, i) => {
    if (compareDates(v.effectiveDate, date) <= 0 && (best < 0 || compareDates(v.effectiveDate, versions[best]!.effectiveDate) > 0)) best = i;
  });
  if (best >= 0) return best;
  let first = 0;
  versions.forEach((v, i) => {
    if (compareDates(v.effectiveDate, versions[first]!.effectiveDate) < 0) first = i;
  });
  return first;
}

/** Occurrences with a due date in [from, to]. */
export function listOccurrences(rule: RecurringRule, stored: readonly StoredOccurrence[], from: IsoDate, to: IsoDate, today: IsoDate): Occurrence[] {
  const byDue = new Map(stored.map((s) => [s.dueDate, s]));
  const due = new Map<IsoDate, number>();
  if (!rule.disabled && !rule.archived && rule.versions.length > 0) {
    const vs = rule.versions.map((v) => ({ effectiveDate: v.effectiveDate, schedule: scheduleOf(v, rule.endDate) }));
    for (const o of occurrencesFor(vs, from, to)) due.set(o.date, o.version);
  }
  for (const s of stored) {
    if (compareDates(s.dueDate, from) >= 0 && compareDates(s.dueDate, to) <= 0 && !due.has(s.dueDate) && rule.versions.length > 0) {
      due.set(s.dueDate, versionAt(rule.versions, s.dueDate));
    }
  }
  const out: Occurrence[] = [];
  for (const [dueDate, vi] of due) {
    const v = rule.versions[vi]!;
    const s = byDue.get(dueDate);
    const date = s?.dateOverride ?? dueDate;
    const state = occurrenceState({ dueDate: date, resolution: s?.resolution ?? null }, today);
    out.push({
      dueDate,
      date,
      amount: s?.amountOverride ?? v.amount,
      amountKnown: s?.amountOverride != null ? true : v.amountKnown,
      version: vi,
      state,
      overdueDays: state === "awaiting" ? daysBetween(date, today) : 0,
      adjusted: !!s && (s.amountOverride !== null || s.dateOverride !== null),
      transactionId: s?.transactionId ?? null,
      how: s?.how ?? null,
    });
  }
  return out.sort((a, b) => compareDates(a.dueDate, b.dueDate));
}

export interface CandidateTx {
  id: string;
  date: IsoDate;
  amount: number;
  direction: "in" | "out" | "neutral";
  categoryId: string | null;
  merchantId: string | null;
}

export type MatchReason = "amount" | "amountNear" | "date" | "dateNear" | "merchant" | "category";

/** Window searched for candidates around an occurrence's date. */
export const MATCH_WINDOW_DAYS = 10;

/**
 * Existing transactions that may be this occurrence (already entered or
 * imported): amount equal (+50) or within 15 % (+30), date within 3 days
 * (+30) or 10 (+10), same merchant (+25), same category (+15). A candidate
 * needs the amount or the merchant to agree, and 30 points.
 */
export function matchCandidates(
  occ: { date: IsoDate; amount: number; direction: "in" | "out"; categoryId: string | null; merchantId: string | null },
  txs: readonly CandidateTx[],
): { id: string; score: number; reasons: MatchReason[] }[] {
  const scored: { id: string; score: number; reasons: MatchReason[]; dist: number }[] = [];
  for (const t of txs) {
    if (t.direction !== occ.direction) continue;
    const reasons: MatchReason[] = [];
    let score = 0;
    if (t.amount === occ.amount) {
      score += 50;
      reasons.push("amount");
    } else if (occ.amount > 0 && Math.abs(t.amount - occ.amount) * 100 < 15 * occ.amount) {
      score += 30;
      reasons.push("amountNear");
    }
    const dist = Math.abs(daysBetween(occ.date, t.date));
    if (dist <= 3) {
      score += 30;
      reasons.push("date");
    } else if (dist <= MATCH_WINDOW_DAYS) {
      score += 10;
      reasons.push("dateNear");
    }
    if (occ.merchantId && t.merchantId === occ.merchantId) {
      score += 25;
      reasons.push("merchant");
    }
    if (occ.categoryId && t.categoryId === occ.categoryId) {
      score += 15;
      reasons.push("category");
    }
    const strong = reasons.includes("amount") || reasons.includes("amountNear") || reasons.includes("merchant");
    if (score >= 30 && strong && dist <= MATCH_WINDOW_DAYS) scored.push({ id: t.id, score, reasons, dist });
  }
  scored.sort((a, b) => b.score - a.score || a.dist - b.dist || a.id.localeCompare(b.id));
  return scored.slice(0, 4).map(({ id, score, reasons }) => ({ id, score, reasons }));
}

export interface PaymentContext {
  cards: readonly { id: string; accountId: string; debitType: "immediate" | "deferred"; debitDay: number | null }[];
  methods: readonly { id: string; accountId: string }[];
  cashAccountId: string | null;
  cibusAccountId: string | null;
}

/** The account movement an unresolved occurrence would make, or null when its account is unknown. */
export function occurrenceMovement(v: RuleVersion, date: IsoDate, amount: number, ctx: PaymentContext): { accountId: string; date: IsoDate; amount: number } | null {
  const sign = directionOfRecurring(v.kind) === "in" ? 1 : -1;
  const p = v.payment;
  let accountId: string | null = null;
  let debit = date;
  if (p.kind === "account") accountId = p.accountId;
  else if (p.kind === "cash") accountId = ctx.cashAccountId;
  else if (p.kind === "cibus") accountId = ctx.cibusAccountId;
  else if (p.kind === "pm") accountId = ctx.methods.find((m) => m.id === p.methodId)?.accountId ?? null;
  else if (p.kind === "card") {
    const c = ctx.cards.find((x) => x.id === p.cardId);
    if (c) {
      accountId = c.accountId;
      if (c.debitType === "deferred" && c.debitDay) debit = deferredDebitDate(date, c.debitDay);
    }
  }
  return accountId ? { accountId, date: debit, amount: sign * amount } : null;
}

/** The next due date strictly after `date` for a rule (for the « prochaine échéance » column). */
export function nextOccurrence(rule: RecurringRule, stored: readonly StoredOccurrence[], today: IsoDate, horizonDays = 400): Occurrence | null {
  const list = listOccurrences(rule, stored, addDays(today, -400), addDays(today, horizonDays), today);
  return list.find((o) => o.state === "awaiting") ?? list.find((o) => o.state === "upcoming") ?? null;
}

/** Score from which an unlinked transaction is taken as the occurrence already entered (amount + date, or amount + merchant). */
export const LIKELY_ENTERED_SCORE = 80;

/**
 * An unresolved occurrence that an existing, unlinked transaction very
 * probably is: the projection leaves it out (the transaction's own expected
 * settlement already counts) and lists it « à associer », so one obligation
 * is never counted twice.
 */
export function likelyEntered(
  occ: { date: IsoDate; amount: number; direction: "in" | "out"; categoryId: string | null; merchantId: string | null },
  txs: readonly CandidateTx[],
): string | null {
  const best = matchCandidates(occ, txs)[0];
  return best && best.score >= LIKELY_ENTERED_SCORE ? best.id : null;
}
