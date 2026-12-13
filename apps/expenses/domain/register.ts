/**
 * The transaction register (spec §24, design `txn-model.js`): visibility,
 * filters, sort, grouping and subtotals — pure and deterministic. The server
 * builds the owner's lines, applies these, and sends one page plus the
 * subtotals of every *whole* group (never only of the loaded page).
 *
 * - Defaults: date descending, grouped by day, expenses shown, incoming
 *   operations hidden («Afficher les entrées»), transfers and other
 *   non-budgetary operations hidden (their own toggle). An explicit type
 *   filter shows exactly those types.
 * - Perspective: by transaction date one line per transaction; by debit
 *   date one line per settlement (an instalment purchase shows its debits,
 *   an unknown debit date is its own group), never the purchase itself.
 * - Subtotals never mix directions: out, in and internal are summed apart.
 *   They are gross operation amounts (cash semantics). Beside them, each line
 *   carries its contribution to the net personal expenses — the KPI's own
 *   facts (QA-FINAL-05): a loan payment adds its interest and fees only, and
 *   nothing known when its split is unknown (counted apart, never as 0).
 */

import { type IsoDate, addDays, compareDates, isoWeekday } from "./dates";
import { type EntryKind, entryDirection } from "./entry";
import { MoneySum } from "./money";

export type LineKind = EntryKind | "card_bill";
export type LineDirection = "in" | "out" | "neutral" | "none";

export interface RegisterLine {
  /** Transaction id. */
  id: string;
  /** Unique line key (the transaction id, or the settlement id by debit date). */
  key: string;
  /** null = unknown debit date (debit-date perspective only). */
  date: IsoDate | null;
  amount: number;
  kind: LineKind;
  direction: LineDirection;
  status: "confirmed" | "pending";
  /** Every category of the allocation lines (a parent's children included by the caller when filtering). */
  categoryIds: (string | null)[];
  /** The largest allocation's category (sorting / grouping by category). */
  primaryCategoryId: string | null;
  merchantId: string | null;
  storeId: string | null;
  /** `cash` | `cibus` | `card:<id>` | `pm:<id>` | `bank` | null */
  payment: string | null;
  accountIds: string[];
  cardId: string | null;
  fixedVariable: "fixed" | "variable" | null;
  recurring: boolean;
  settlement: "confirmed" | "expected" | "unknown" | "none";
  reconciliation: "reconciled" | "unreconciled" | null;
  /**
   * QA-FINAL-05: the line's contribution to the net personal expenses, from the same facts as the KPIs (signed: a
   * refund or a reimbursement lowers it; a purchase paid by another person, a transfer or a principal adds nothing);
   * restricted to the filtered categories. `null` = unknown — a loan payment whose split is not known.
   */
  expense?: number | null;
  /** Searchable text: merchant, store, categories, note, counterparty, labels (already lower-cased). */
  text: string;
}

/**
 * The category filter's token for operations without a category (L1, zG0aiFZ7): a line matches it when one of its
 * allocation lines has no category; its contribution is that line's share, as in the statistics' « none » group.
 */
export const UNCATEGORIZED = "none";

export interface RegisterFilters {
  q: string;
  from: IsoDate | null;
  to: IsoDate | null;
  min: number | null;
  max: number | null;
  /** Categories (with their sub-categories expanded by the caller); `UNCATEGORIZED` = lines without a category. */
  categoryIds: string[];
  merchantIds: string[];
  /** A store, or `none` = merchant only (branch not specified). */
  store: string | null;
  payments: string[];
  accountIds: string[];
  cardIds: string[];
  kinds: LineKind[];
  nature: "fixed" | "variable" | null;
  recurring: "yes" | "no" | null;
  settlement: "confirmed" | "expected" | "unknown" | null;
  reconciliation: "reconciled" | "unreconciled" | null;
}

export const EMPTY_FILTERS: RegisterFilters = {
  q: "",
  from: null,
  to: null,
  min: null,
  max: null,
  categoryIds: [],
  merchantIds: [],
  store: null,
  payments: [],
  accountIds: [],
  cardIds: [],
  kinds: [],
  nature: null,
  recurring: null,
  settlement: null,
  reconciliation: null,
};

export type GroupBy = "day" | "week" | "month" | "category" | "merchant" | "none";
export type SortKey = "date_desc" | "date_asc" | "amount_desc" | "amount_asc" | "category_asc" | "category_desc";

/** What the register screen queries with — everything but the page window. */
export interface RegisterState {
  perspective: "transaction" | "settlement";
  showIncoming: boolean;
  showNonBudgetary: boolean;
  sort: SortKey;
  group: GroupBy;
  filters: RegisterFilters;
}

const DEFAULT_STATE: Omit<RegisterState, "filters"> = { perspective: "transaction", showIncoming: false, showNonBudgetary: false, sort: "date_desc", group: "day" };

/**
 * Exactly the register state's fields, picked one by one (missing ones take their defaults): the register's query is
 * strict, so an extra key — a saved view's version, a field from an older configuration — must never travel with it.
 */
export function stateOf(s: Partial<Omit<RegisterState, "filters">> & { filters?: Partial<RegisterFilters> }): RegisterState {
  const f = s.filters ?? {};
  const filters = Object.fromEntries((Object.keys(EMPTY_FILTERS) as (keyof RegisterFilters)[]).map((k) => [k, f[k] ?? EMPTY_FILTERS[k]])) as unknown as RegisterFilters;
  return {
    perspective: s.perspective ?? DEFAULT_STATE.perspective,
    showIncoming: s.showIncoming ?? DEFAULT_STATE.showIncoming,
    showNonBudgetary: s.showNonBudgetary ?? DEFAULT_STATE.showNonBudgetary,
    sort: s.sort ?? DEFAULT_STATE.sort,
    group: s.group ?? DEFAULT_STATE.group,
    filters,
  };
}

export interface RegisterOptions {
  showIncoming: boolean;
  showNonBudgetary: boolean;
}

/** Budgetary operations count in budgets; the rest (transfers, loans, debts, card bills, adjustments) does not. */
export function isBudgetary(kind: LineKind): boolean {
  return kind === "expense" || kind === "income" || kind === "refund" || kind === "reimbursement" || kind === "installment";
}

export function lineDirection(kind: LineKind, adjustment: "in" | "out" | null): LineDirection {
  if (kind === "card_bill") return "out";
  return entryDirection(kind, adjustment === "out" ? -1 : 1);
}

/** Default visibility (design `filtered`): an explicit type filter wins. */
export function isVisible(l: RegisterLine, o: RegisterOptions, kinds: readonly LineKind[]): boolean {
  if (kinds.length > 0) return kinds.includes(l.kind);
  if (l.kind === "thirdparty") return o.showNonBudgetary;
  if (!isBudgetary(l.kind)) return o.showNonBudgetary;
  if (l.direction === "in") return o.showIncoming;
  return true;
}

export function matches(l: RegisterLine, f: RegisterFilters): boolean {
  if (f.from && (!l.date || compareDates(l.date, f.from) < 0)) return false;
  if (f.to && (!l.date || compareDates(l.date, f.to) > 0)) return false;
  if (f.min !== null && l.amount < f.min) return false;
  if (f.max !== null && l.amount > f.max) return false;
  if (f.categoryIds.length && !l.categoryIds.some((c) => (c === null ? f.categoryIds.includes(UNCATEGORIZED) : f.categoryIds.includes(c)))) return false;
  if (f.merchantIds.length && !(l.merchantId && f.merchantIds.includes(l.merchantId))) return false;
  if (f.store === "none" ? l.storeId !== null : f.store !== null && l.storeId !== f.store) return false;
  if (f.payments.length && !(l.payment && f.payments.includes(l.payment))) return false;
  if (f.accountIds.length && !l.accountIds.some((a) => f.accountIds.includes(a))) return false;
  if (f.cardIds.length && !(l.cardId && f.cardIds.includes(l.cardId))) return false;
  if (f.nature && l.fixedVariable !== f.nature) return false;
  if (f.recurring && l.recurring !== (f.recurring === "yes")) return false;
  if (f.settlement && l.settlement !== f.settlement) return false;
  if (f.reconciliation && l.reconciliation !== f.reconciliation) return false;
  const q = f.q.trim().toLowerCase();
  if (q) {
    const amountText = `${Math.floor(l.amount / 100)},${String(l.amount % 100).padStart(2, "0")}`;
    if (!l.text.includes(q) && !amountText.includes(q.replace(".", ","))) return false;
  }
  return true;
}

/** Number of active filters (the collapsed filter bar keeps them visible). */
export function activeFilterCount(f: RegisterFilters): number {
  return [
    f.q.trim() !== "",
    f.from !== null || f.to !== null,
    f.min !== null || f.max !== null,
    f.categoryIds.length > 0,
    f.merchantIds.length > 0,
    f.store !== null,
    f.payments.length > 0,
    f.accountIds.length > 0,
    f.cardIds.length > 0,
    f.kinds.length > 0,
    f.nature !== null,
    f.recurring !== null,
    f.settlement !== null,
    f.reconciliation !== null,
  ].filter(Boolean).length;
}

const byDate = (a: RegisterLine, b: RegisterLine) => {
  if (a.date === b.date) return 0;
  if (a.date === null) return 1; // unknown dates after known ones
  if (b.date === null) return -1;
  return compareDates(a.date, b.date);
};

/**
 * Sorts lines; `categoryRank` gives each category its display order (by
 * label). Ties: date descending, then key — the order is always total.
 */
export function sortLines(lines: RegisterLine[], sort: SortKey, categoryRank: (id: string | null) => number): RegisterLine[] {
  const tie = (a: RegisterLine, b: RegisterLine) => -byDate(a, b) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const cmp: Record<SortKey, (a: RegisterLine, b: RegisterLine) => number> = {
    date_desc: (a, b) => -byDate(a, b) || tie(a, b),
    date_asc: (a, b) => byDate(a, b) || tie(a, b),
    amount_desc: (a, b) => b.amount - a.amount || tie(a, b),
    amount_asc: (a, b) => a.amount - b.amount || tie(a, b),
    category_asc: (a, b) => categoryRank(a.primaryCategoryId) - categoryRank(b.primaryCategoryId) || tie(a, b),
    category_desc: (a, b) => categoryRank(b.primaryCategoryId) - categoryRank(a.primaryCategoryId) || tie(a, b),
  };
  return [...lines].sort(cmp[sort]);
}

/**
 * L1 (6U0gbsud) — the groups of the lines loaded so far (several pages), one group per key. Pages are slices of the
 * server's grouped order, so a group is normally contiguous; grouping by key (not by consecutive lines) guarantees that
 * a group never appears twice whatever the order the lines arrive in. Groups follow `order` (the server's group
 * order) when given, else their first appearance; lines keep their order inside a group.
 */
export function groupLoadedLines<L>(lines: readonly L[], keyOf: (l: L) => string, order: readonly string[] = []): { key: string; lines: L[] }[] {
  const byKey = new Map<string, L[]>();
  for (const l of lines) {
    const k = keyOf(l);
    const b = byKey.get(k);
    if (b) b.push(l);
    else byKey.set(k, [l]);
  }
  const rank = new Map(order.map((k, i) => [k, i]));
  const keys = [...byKey.keys()];
  const first = new Map(keys.map((k, i) => [k, i]));
  keys.sort((a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER) || first.get(a)! - first.get(b)!);
  return keys.map((key) => ({ key, lines: byKey.get(key)! }));
}

export function weekStart(date: IsoDate): IsoDate {
  return addDays(date, 1 - isoWeekday(date));
}

export function groupKeyOf(l: RegisterLine, by: GroupBy): string {
  switch (by) {
    case "day":
      return l.date ?? "unknown";
    case "week":
      return l.date ? weekStart(l.date) : "unknown";
    case "month":
      return l.date ? l.date.slice(0, 7) : "unknown";
    case "category":
      return l.primaryCategoryId ?? "none";
    case "merchant":
      return l.merchantId ?? "none";
    case "none":
      return "all";
  }
}

export interface Subtotals {
  count: number;
  /** Gross operation amounts by direction (cash semantics). */
  out: number;
  in: number;
  neutral: number;
  /** QA-FINAL-05: contribution of these lines to the net personal expenses (known part). */
  expense: number;
  /** Lines whose contribution is unknown (a loan payment without its split): never counted as 0. */
  expenseUnknown: { count: number; amount: number };
}

export function subtotals(lines: readonly RegisterLine[]): Subtotals {
  const out = new MoneySum();
  const inn = new MoneySum();
  const neutral = new MoneySum();
  const expense = new MoneySum();
  const unknown = { count: 0, amount: new MoneySum() };
  for (const l of lines) {
    if (l.direction === "out") out.add(l.amount);
    else if (l.direction === "in") inn.add(l.amount);
    else if (l.direction === "neutral") neutral.add(l.amount);
    if (l.expense === null) {
      unknown.count++;
      unknown.amount.add(l.amount);
    } else if (l.expense) expense.add(l.expense);
  }
  return { count: lines.length, out: out.value(), in: inn.value(), neutral: neutral.value(), expense: expense.value(), expenseUnknown: { count: unknown.count, amount: unknown.amount.value() } };
}

export interface RegisterGroup extends Subtotals {
  key: string;
}

export interface RegisterPage {
  lines: RegisterLine[];
  /** Every group with lines matching, in display order, with whole-group subtotals. */
  groups: RegisterGroup[];
  total: Subtotals;
  offset: number;
  hasMore: boolean;
}

/**
 * Groups (deterministic order) then sorts within each group; the page is a
 * slice of that flattened order. Time groups follow the date direction of
 * the sort (descending unless sorted by date ascending); category and
 * merchant groups follow `groupRank`; "unknown" / "none" groups go last.
 */
export function buildRegister(
  lines: readonly RegisterLine[],
  args: {
    filters: RegisterFilters;
    options: RegisterOptions;
    sort: SortKey;
    group: GroupBy;
    offset: number;
    limit: number;
    categoryRank: (id: string | null) => number;
    merchantRank: (id: string | null) => number;
  },
): RegisterPage {
  const kept = lines.filter((l) => isVisible(l, args.options, args.filters.kinds) && matches(l, args.filters));
  const sorted = sortLines(kept, args.sort, args.categoryRank);
  const buckets = new Map<string, RegisterLine[]>();
  for (const l of sorted) {
    const k = groupKeyOf(l, args.group);
    const b = buckets.get(k);
    if (b) b.push(l);
    else buckets.set(k, [l]);
  }
  const last = (k: string) => k === "unknown" || k === "none";
  const timeAsc = args.sort === "date_asc";
  const keys = [...buckets.keys()].sort((a, b) => {
    if (last(a) !== last(b)) return last(a) ? 1 : -1;
    if (args.group === "category") return args.categoryRank(a) - args.categoryRank(b) || (a < b ? -1 : 1);
    if (args.group === "merchant") return args.merchantRank(a) - args.merchantRank(b) || (a < b ? -1 : 1);
    return timeAsc ? (a < b ? -1 : a > b ? 1 : 0) : a < b ? 1 : a > b ? -1 : 0;
  });
  const ordered = keys.flatMap((k) => buckets.get(k)!);
  const groups = keys.map((k) => ({ key: k, ...subtotals(buckets.get(k)!) }));
  const limit = Math.max(1, Math.min(args.limit, 500));
  const offset = Math.max(0, args.offset);
  return {
    lines: ordered.slice(offset, offset + limit),
    groups,
    total: subtotals(kept),
    offset,
    hasMore: offset + limit < ordered.length,
  };
}

/**
 * QA11-02 — the debit date a line shows: by debit date a line is one
 * settlement (an instalment) and shows its own date; by purchase date the
 * purchase shows its next expected debit.
 */
export function lineDebitDate(line: Pick<RegisterLine, "date">, nextDebit: IsoDate | null, perspective: "transaction" | "settlement"): IsoDate | null {
  return perspective === "settlement" ? line.date : nextDebit;
}

/**
 * QA11-04 — whether an operation is reconciled, one rule for the register,
 * the detail and the exports: each of its debits is either paid by a card
 * bill or matched by an applied statement line (the line names the debit, or
 * names the operation when it has a single debit); with no debit, a matching
 * line is enough. Lines kept as history (superseded) never count.
 */
export function isOperationReconciled(settlements: readonly { id: string; viaCardBillId: string | null }[], matched: { settlements: ReadonlySet<string>; transaction: boolean }): boolean {
  if (!settlements.length) return matched.transaction;
  return settlements.every((s) => !!s.viaCardBillId || matched.settlements.has(s.id) || (matched.transaction && settlements.length === 1));
}
