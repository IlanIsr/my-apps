"use client";

/**
 * Transactions › Registre (spec §24, design `txn-register.js`): search,
 * collapsible filters whose active ones stay visible as chips, « Afficher
 * les entrées », a separate toggle for transfers and other non-budgetary
 * operations, perspective (purchase / debit date), grouping and sort,
 * collapsible groups with whole-group subtotals by direction, server-side
 * pages, selection with bulk edits, saved views, and the detail panel.
 */

import { ArrowDown, ArrowUp, Bookmark, ChevronDown, Filter, ListFilter, Plus, ReceiptText, Repeat, Search, SquareCheck, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";

import { Dropdown, MenuPopover } from "@repo/ui/dropdown";
import { Input } from "@repo/ui/input";

import { addDays } from "@/domain/dates";
import { formatDay, formatMonth, plural } from "@/domain/format";
import { EMPTY_FILTERS, type GroupBy, type LineKind, type RegisterFilters, type RegisterLine, type RegisterState, type SortKey, UNCATEGORIZED, activeFilterCount, groupKeyOf, groupLoadedLines, lineDebitDate, stateOf } from "@/domain/register";
import { type StoredView, type ViewRange, openView, viewOf } from "@/domain/views";
import { parseShekels } from "@/domain/money";

import type { CommonTexts } from "../../settings/_components/common";
import { Button, Checkbox, Field, Segmented, Select, TextInput } from "../../_ui/controls";
import { Badge, ConfirmDialog } from "../../_ui/feedback";
import { CategoryIcon } from "../../_ui/icons";
import { Amount, usePrivacy } from "../../_ui/privacy";
import { useToast } from "../../_ui/Toast";
import { createViewAction, registerAction } from "../actions";
import { BulkDialog, type BulkTexts } from "./BulkDialog";
import { DetailPanel, type DetailTexts } from "./DetailPanel";
import { ENTRY_CHANGED_EVENT, openQuickAdd, type QuickAddTexts } from "./QuickAdd";
import type { RegisterResult } from "@/server/register";
import type { TransactionsTabsTexts } from "./TransactionsTabs";
import { useAppRouter } from "../../_ui/navigation";

export interface RegisterOptionsData {
  today: string;
  categories: { id: string; label: string; kind: "expense" | "income" }[];
  merchants: { id: string; name: string }[];
  stores: { id: string; name: string; merchantId: string }[];
  cards: { id: string; label: string }[];
  accounts: { id: string; name: string }[];
  methods: { id: string; name: string }[];
  views: { id: string; name: string; config: StoredView }[];
  hasAny: boolean;
}

export type { RegisterState };

export interface RegisterTexts {
  title: string;
  tabs: TransactionsTabsTexts;
  search: string;
  filters: string;
  resetFilters: string;
  removeFilter: string;
  showIncoming: string;
  showNonBudgetary: string;
  showNonBudgetaryHelp: string;
  perspective: string;
  perspectives: { transaction: string; settlement: string };
  group: string;
  groups: Record<GroupBy, string>;
  sort: string;
  sortKeys: { date: string; amount: string; category: string };
  ascending: string;
  descending: string;
  views: { title: string; save: string; manage: string; none: string; nameLabel: string; range: string; ranges: Record<ViewRange, string>; saved: string };
  filter: {
    dates: string;
    datesSettlement: string;
    amount: string;
    min: string;
    max: string;
    categories: string;
    merchant: string;
    store: string;
    storeNone: string;
    any: string;
    payment: string;
    account: string;
    card: string;
    kinds: string;
    kindsHelp: string;
    nature: string;
    natures: { all: string; fixed: string; variable: string };
    recurring: string;
    recurrings: { all: string; yes: string; no: string };
    settlement: string;
    settlements: { all: string; confirmed: string; expected: string; unknown: string };
    reconciliation: string;
    reconciliations: { all: string; reconciled: string; unreconciled: string };
  };
  groupLabels: { week: string; today: string; yesterday: string; unknownDate: string; noCategory: string; noMerchant: string; all: string };
  operations: string;
  shown: string;
  byPerspective: { transaction: string; settlement: string };
  /** QA-FINAL-05: the lines' contribution to net personal expenses, beside their gross amounts. */
  netContribution: string;
  netContributionHelp: string;
  /** ICU: {n} loan payments whose split is unknown (their gross amount follows, masked like every amount). */
  netUnknown: string;
  loadMore: string;
  row: {
    select: string;
    selectGroup: string;
    collapse: string;
    expand: string;
    uncategorised: string;
    categories: string;
    refunded: string;
    refundOf: string;
    pending: string;
    estimatedDebit: string;
    debitOn: string;
    unknownDebit: string;
    reconciled: string;
    unreconciled: string;
    rounding: string;
    recurring: string;
    paidBy: string;
  };
  empty: { title: string; body: string; add: string };
  noMatch: { title: string; body: string; hiddenIncoming: string; hiddenNonBudgetary: string };
  error: { title: string; body: string; retry: string };
  selection: { mode: string; done: string; selected: string; selectAll: string; clear: string; category: string; nature: string; note: string; delete: string };
  bulk: BulkTexts;
  detail: DetailTexts;
}

const ic = "ex-ic ex-ic--sm";
const sortParts = (s: SortKey) => ({ key: s.split("_")[0] as "date" | "amount" | "category", dir: s.endsWith("asc") ? ("asc" as const) : ("desc" as const) });

export function RegisterView({
  initial,
  initialState,
  options,
  focusSearch,
  openId = null,
  t,
  q,
  c,
}: {
  initial: RegisterResult;
  initialState: RegisterState;
  options: RegisterOptionsData;
  focusSearch: boolean;
  /** A transaction whose detail opens on arrival (`?open=<id>`, from a receipt or elsewhere). */
  openId?: string | null;
  t: RegisterTexts;
  q: QuickAddTexts;
  c: CommonTexts;
}) {
  const { locale } = usePrivacy();
  const toast = useToast();
  const router = useAppRouter();
  const [state, setState] = useState(initialState);
  const [result, setResult] = useState(initial);
  const [lines, setLines] = useState(initial.lines);
  const [error, setError] = useState(false);
  const [loading, start] = useTransition();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** Mobile: checkboxes appear in selection mode only (design `selmode`). */
  const [selMode, setSelMode] = useState(false);
  const [detail, setDetail] = useState<string | null>(openId);
  // the selection is frozen when the dialog opens: the preview and the apply step see the same ids
  const [bulk, setBulkState] = useState<null | { kind: "category" | "nature" | "note" | "delete"; ids: string[] }>(null);
  const setBulk = (kind: "category" | "nature" | "note" | "delete" | null) => setBulkState(kind ? { kind, ids: [...selected] } : null);
  const [saveView, setSaveView] = useState<{ name: string; range: ViewRange } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const loadedFor = useRef(initialState);
  const [qText, setQText] = useState(initialState.filters.q);
  /**
   * L1 (6U0gbsud): the grouping the shown lines were loaded with, and the number of the latest query. A response that
   * arrives after a newer query (the grouping, sort or filters changed meanwhile) is discarded, and the lines are
   * always grouped as they were loaded — never stale lines under a new grouping.
   */
  const [shownGroup, setShownGroup] = useState<GroupBy>(initialState.group);
  const latest = useRef(0);

  const load = useCallback(
    (s: RegisterState, offset = 0) => {
      // a new query supersedes every pending one; « load more » belongs to the query in force
      const n = offset === 0 ? ++latest.current : latest.current;
      start(async () => {
        // exactly the state's fields (the query is strict): nothing else a caller's object carries travels with it
        // a failed request (network, server) is the register's error state, never the page's error boundary
        const r = await registerAction({ ...stateOf(s), offset, limit: 100 }).catch(() => null);
        if (n !== latest.current) return;
        if (!r?.ok) return setError(true);
        setError(false);
        setResult(r.data);
        setLines((prev) => (offset === 0 ? r.data.lines : [...prev, ...r.data.lines]));
        if (offset === 0) {
          setShownGroup(s.group);
          setSelected(new Set());
        }
      });
    },
    [],
  );

  // reload only when the state really changed (effects may run twice on mount in development)
  useEffect(() => {
    if (loadedFor.current === state) return;
    loadedFor.current = state;
    load(state);
  }, [state, load]);

  // search text: debounced
  useEffect(() => {
    if (qText === state.filters.q) return;
    const h = setTimeout(() => setState((s) => ({ ...s, filters: { ...s.filters, q: qText } })), 250);
    return () => clearTimeout(h);
  }, [qText, state.filters.q]);

  useEffect(() => {
    const on = () => load(state);
    window.addEventListener(ENTRY_CHANGED_EVENT, on);
    return () => window.removeEventListener(ENTRY_CHANGED_EVENT, on);
  }, [state, load]);

  useEffect(() => {
    if (focusSearch) searchRef.current?.focus();
  }, [focusSearch]);

  const setF = (p: Partial<RegisterFilters>) => setState((s) => ({ ...s, filters: { ...s.filters, ...p } }));
  const catLabel = useMemo(() => new Map(options.categories.map((x) => [x.id, x.label])), [options.categories]);
  const merchantName = useMemo(() => new Map(options.merchants.map((x) => [x.id, x.name])), [options.merchants]);
  const groupsByKey = new Map(result.groups.map((g) => [g.key, g]));
  const { key: sortKey, dir: sortDir } = sortParts(state.sort);

  // ── active filters as chips ──
  const f = state.filters;
  const chips: { key: string; label: string; clear: Partial<RegisterFilters> }[] = [];
  if (f.q) chips.push({ key: "q", label: `« ${f.q} »`, clear: { q: "" } });
  if (f.from || f.to) chips.push({ key: "dates", label: `${f.from ?? "…"} → ${f.to ?? "…"}`, clear: { from: null, to: null } });
  if (f.min !== null || f.max !== null) chips.push({ key: "amount", label: `${f.min !== null ? `≥ ${f.min / 100}` : ""} ${f.max !== null ? `≤ ${f.max / 100}` : ""} ₪`.trim(), clear: { min: null, max: null } });
  if (f.categoryIds.length) chips.push({ key: "cats", label: f.categoryIds.map((x) => (x === UNCATEGORIZED ? t.groupLabels.noCategory : (catLabel.get(x) ?? "?"))).join(", "), clear: { categoryIds: [] } });
  if (f.merchantIds.length) chips.push({ key: "merchant", label: f.merchantIds.map((x) => merchantName.get(x) ?? "?").join(", "), clear: { merchantIds: [] } });
  if (f.store) chips.push({ key: "store", label: f.store === "none" ? t.filter.storeNone : (options.stores.find((x) => x.id === f.store)?.name ?? "?"), clear: { store: null } });
  if (f.payments.length) chips.push({ key: "pay", label: f.payments.map((p) => paymentLabel(p)).join(", "), clear: { payments: [] } });
  if (f.accountIds.length) chips.push({ key: "acc", label: f.accountIds.map((x) => options.accounts.find((a) => a.id === x)?.name ?? "?").join(", "), clear: { accountIds: [] } });
  if (f.cardIds.length) chips.push({ key: "card", label: f.cardIds.map((x) => options.cards.find((a) => a.id === x)?.label ?? "?").join(", "), clear: { cardIds: [] } });
  if (f.kinds.length) chips.push({ key: "kinds", label: f.kinds.map((k) => kindLabel(k)).join(", "), clear: { kinds: [] } });
  if (f.nature) chips.push({ key: "nature", label: t.filter.natures[f.nature], clear: { nature: null } });
  if (f.recurring) chips.push({ key: "recurring", label: t.filter.recurrings[f.recurring], clear: { recurring: null } });
  if (f.settlement) chips.push({ key: "settlement", label: t.filter.settlements[f.settlement], clear: { settlement: null } });
  if (f.reconciliation) chips.push({ key: "rec", label: t.filter.reconciliations[f.reconciliation], clear: { reconciliation: null } });

  function paymentLabel(p: string | null): string {
    if (!p) return "";
    if (p === "cash") return c.payments.cash;
    if (p === "cibus") return c.payments.cibus;
    if (p === "bank") return t.filter.account;
    if (p.startsWith("card:")) return result.refs.cards[p.slice(5)] ?? options.cards.find((x) => `card:${x.id}` === p)?.label ?? "";
    if (p.startsWith("pm:")) return result.refs.methods[p.slice(3)] ?? options.methods.find((x) => `pm:${x.id}` === p)?.name ?? "";
    return "";
  }
  function kindLabel(k: LineKind): string {
    return k === "card_bill" ? t.detail.cardBill : q.kinds[k].label;
  }
  function groupLabel(key: string): string {
    if (key === "unknown") return t.groupLabels.unknownDate;
    if (key === "all") return t.groupLabels.all;
    switch (shownGroup) {
      case "day": {
        const d = formatDay(key, locale, { today: options.today, weekday: true });
        return key === options.today ? `${t.groupLabels.today} · ${d}` : key === addDays(options.today, -1) ? `${t.groupLabels.yesterday} · ${d}` : d;
      }
      case "week":
        return plural(t.groupLabels.week, { date: formatDay(key, locale, { today: options.today }) }, locale);
      case "month":
        return formatMonth(key, locale);
      case "category":
        return key === "none" ? t.groupLabels.noCategory : (result.refs.categories[key]?.label ?? catLabel.get(key) ?? "?");
      case "merchant":
        return key === "none" ? t.groupLabels.noMerchant : (result.refs.merchants[key] ?? merchantName.get(key) ?? "?");
      default:
        return key;
    }
  }

  const subtotals = (g: { out: number; in: number; neutral: number }) => (
    <span className="ex-row" style={{ gap: 8, justifyContent: "flex-end" }}>
      {g.out ? <Amount value={-g.out} t={c.figures} sign="always" /> : null}
      {g.in ? <Amount value={g.in} t={c.figures} direction="in" /> : null}
      {g.neutral ? (
        <span className="ex-subtle">
          ⇄ <Amount value={g.neutral} t={c.figures} />
        </span>
      ) : null}
    </span>
  );

  function row(l: RegisterLine) {
    const fact = result.facts[l.id];
    const sel = selected.has(l.id);
    const title = (l.merchantId ? result.refs.merchants[l.merchantId] : null) ?? fact?.counterparty ?? kindLabel(l.kind);
    const store = l.storeId ? result.refs.stores[l.storeId] : null;
    const cat =
      fact && fact.split > 1
        ? plural(t.row.categories, { n: fact.split }, locale)
        : l.primaryCategoryId
          ? result.refs.categories[l.primaryCategoryId]?.label
          : l.kind === "expense"
            ? null
            : "";
    const icon = l.primaryCategoryId ? (result.refs.categories[l.primaryCategoryId]?.icon ?? "circle") : "circle";
    return (
      <div
        key={l.key}
        className={`ex-txn tx-row ${sel ? "tx-row--sel" : ""} ${l.kind === "expense" || l.kind === "installment" || l.kind === "income" || l.kind === "refund" || l.kind === "reimbursement" ? "" : "tx-row--fin"}`}
        role="button"
        tabIndex={0}
        data-tx={l.id}
        onClick={() => setDetail(l.id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setDetail(l.id);
          }
        }}
      >
        {/* UI-016: the whole cell (full row height, up to the row's start edge) is the checkbox's hit area — never a dead zone; the rest of the row opens the detail */}
        <span
          className="tx-cb"
          data-testid="row-select"
          onClick={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) setSelected((s) => toggleSet(s, [l.id], !sel));
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Checkbox checked={sel} onChange={(v) => setSelected((s) => toggleSet(s, [l.id], v))}>
            <span className="sr-only">{plural(t.row.select, { name: title }, locale)}</span>
          </Checkbox>
        </span>
        <span className="ex-txn__icon">
          {l.kind === "expense" || l.kind === "installment" || l.kind === "thirdparty" ? <CategoryIcon name={icon} className="ex-ic" /> : <ReceiptText className="ex-ic" aria-hidden />}
        </span>
        <div className="ex-txn__main">
          <div className="ex-txn__title" dir="auto">
            {title}
            {store ? ` · ${store}` : ""}
          </div>
          <div className="ex-txn__sub">
            {l.kind !== "expense" ? <span className={`ex-op ex-op--${l.direction === "in" ? "in" : l.direction === "out" ? "out" : "neutral"}`}>{kindLabel(l.kind)}</span> : null}
            {cat === null ? (
              <span style={{ color: "var(--warning)" }}>{t.row.uncategorised}</span>
            ) : cat ? (
              <span>{cat}</span>
            ) : null}
            {l.payment ? (
              <>
                <span className="ex-dot-sep" />
                <span>{paymentLabel(l.payment)}</span>
              </>
            ) : null}
            {fact?.cashRounding ? (
              <>
                <span className="ex-dot-sep" />
                <span>
                  {t.row.rounding} <Amount value={fact.cashRounding} t={c.figures} sign="always" />
                </span>
              </>
            ) : null}
            {l.recurring ? (
              <>
                <span className="ex-dot-sep" />
                <span>
                  <Repeat className={ic} aria-hidden /> {t.row.recurring}
                </span>
              </>
            ) : null}
            {l.kind === "thirdparty" && fact?.counterparty ? (
              <>
                <span className="ex-dot-sep" />
                <span>{plural(t.row.paidBy, { name: fact.counterparty }, locale)}</span>
              </>
            ) : null}
            {fact?.refunded ? <Badge tone="info">{t.row.refunded}</Badge> : null}
          </div>
        </div>
        <div className="ex-txn__end">
          <Amount value={l.amount} t={c.figures} direction={l.direction === "in" ? "in" : undefined} className={l.direction === "neutral" || l.direction === "none" ? "ex-amt--transfer" : ""} />
          <span style={{ fontSize: 12 }} className="ex-subtle">
            {l.status === "pending" ? (
              <Badge tone="warning">{t.row.pending}</Badge>
            ) : l.settlement === "expected" ? (
              // QA11-02: by debit date each line is one debit and shows its own date; by purchase date, the purchase's next debit
              <span className="ex-amt--est">
                {(() => {
                  const due = lineDebitDate(l, fact?.nextDebit ?? null, state.perspective);
                  return due ? plural(t.row.debitOn, { date: formatDay(due, locale, { today: options.today }) }, locale) : t.row.estimatedDebit;
                })()}
              </span>
            ) : l.settlement === "unknown" ? (
              <span className="ex-amt--unknown">{t.row.unknownDebit}</span>
            ) : l.reconciliation === "reconciled" ? (
              <Badge tone="success">{t.row.reconciled}</Badge>
            ) : l.reconciliation === "unreconciled" ? (
              t.row.unreconciled
            ) : null}
          </span>
        </div>
      </div>
    );
  }

  // ── groups of the loaded lines (subtotals come from the server: whole groups) ──
  // one group per key, in the server's group order, as the lines were loaded (L1 6U0gbsud)
  const shownGroups = groupLoadedLines(lines, (l) => groupKeyOf(l, shownGroup), result.groups.map((g) => g.key));
  const allIds = lines.map((l) => l.id);
  const hidden = [!state.showIncoming ? t.noMatch.hiddenIncoming : null, !state.showNonBudgetary ? t.noMatch.hiddenNonBudgetary : null].filter(Boolean).join(" · ");

  const list = error ? (
    <div className="ex-empty">
      <div className="ex-empty__title">{t.error.title}</div>
      <div className="ex-empty__text">{t.error.body}</div>
      <div className="ex-empty__actions">
        <Button variant="primary" onClick={() => load(state)}>
          {t.error.retry}
        </Button>
      </div>
    </div>
  ) : !options.hasAny && result.total.count === 0 ? (
    <div className="ex-empty">
      <div className="ex-empty__art">
        <ReceiptText className="ex-ic ex-ic--lg" aria-hidden />
      </div>
      <div className="ex-empty__title">{t.empty.title}</div>
      <div className="ex-empty__text">{t.empty.body}</div>
      <div className="ex-empty__actions">
        <Button variant="primary" icon={<Plus className="ex-ic" />} onClick={() => openQuickAdd()}>
          {t.empty.add}
        </Button>
      </div>
    </div>
  ) : lines.length === 0 ? (
    <div className="ex-empty">
      <div className="ex-empty__art">
        <Filter className="ex-ic ex-ic--lg" aria-hidden />
      </div>
      <div className="ex-empty__title">{t.noMatch.title}</div>
      <div className="ex-empty__text">
        {plural(t.noMatch.body, { n: activeFilterCount(f) }, locale)}
        {hidden ? ` · ${hidden}` : ""}
      </div>
      <div className="ex-empty__actions">
        <Button variant="secondary" onClick={() => setState((s) => ({ ...s, filters: EMPTY_FILTERS }))}>
          {t.resetFilters}
        </Button>
      </div>
    </div>
  ) : (
    shownGroups.map((g) => {
      const whole = groupsByKey.get(g.key);
      const isCollapsed = collapsed.has(g.key);
      const ids = g.lines.map((l) => l.id);
      const allSel = ids.every((id) => selected.has(id));
      return (
        <div key={g.key} role="group" aria-label={groupLabel(g.key)}>
          <div className="ex-group tx-group">
            <span
              className="tx-cb"
              onClick={(e) => {
                if (e.target === e.currentTarget) setSelected((s) => toggleSet(s, ids, !allSel));
              }}
            >
              <Checkbox checked={allSel} onChange={(v) => setSelected((s) => toggleSet(s, ids, v))}>
                <span className="sr-only">{t.row.selectGroup}</span>
              </Checkbox>
            </span>
            <Button
              className="ov-colbtn"
              variant="ghost"
              size="sm"
              iconOnly
              label={isCollapsed ? t.row.expand : t.row.collapse}
              icon={<ChevronDown className={`${ic} ex-coll__chev ${isCollapsed ? "ov-closed" : ""}`} />}
              onClick={() => setCollapsed((s) => toggleSet(s, [g.key], !s.has(g.key)))}
            />
            <span>{groupLabel(g.key)}</span>
            <span className="ex-group__meta">{plural(t.operations, { n: whole?.count ?? g.lines.length }, locale)}</span>
            <span className="ex-group__total">{whole ? subtotals(whole) : null}</span>
          </div>
          {isCollapsed ? null : g.lines.map(row)}
        </div>
      );
    })
  );

  const viewItems = options.views;
  return (
    <div>
      <div className="ex-filterbar tx-bar" style={loading ? { opacity: 0.85 } : undefined}>
        <label className="ex-search" style={{ flex: "1 1 220px", maxWidth: 320 }}>
          <Search className={ic} aria-hidden />
          <Input ref={searchRef} className="st-q" data-shortcut-search value={qText} onChange={(e) => setQText(e.target.value)} placeholder={t.search} aria-label={t.search} />
        </label>
        <Button
          variant={selMode ? "primary" : "secondary"}
          size="sm"
          className="v1-mobile-only"
          icon={<SquareCheck className={ic} />}
          onClick={() => {
            if (selMode) setSelected(new Set());
            setSelMode(!selMode);
          }}
        >
          {selMode ? t.selection.done : t.selection.mode}
        </Button>
        <Button variant={filtersOpen ? "primary" : "secondary"} size="sm" icon={<ListFilter className={ic} />} onClick={() => setFiltersOpen(!filtersOpen)}>
          {t.filters}
          {chips.length ? <span className={`ex-count ${filtersOpen ? "" : "ex-count--warning"}`}>{chips.length}</span> : null}
        </Button>
        {chips.map((x) => (
          <span key={x.key} className="ex-chip ex-chip--active">
            {x.label}
            <Button className="ex-chip__x" variant="ghost" size="sm" iconOnly label={t.removeFilter} icon={<X className={ic} />} onClick={() => setF(x.clear)} />
          </span>
        ))}
        {chips.length ? (
          <Button variant="ghost" size="sm" onClick={() => setState((s) => ({ ...s, filters: EMPTY_FILTERS }))}>
            {t.resetFilters}
          </Button>
        ) : null}
        <span className="ex-filterbar__sep" />
        <Checkbox checked={state.showIncoming} onChange={(v) => setState((s) => ({ ...s, showIncoming: v }))}>
          {t.showIncoming}
        </Checkbox>
        <span title={t.showNonBudgetaryHelp}>
          <Checkbox checked={state.showNonBudgetary} onChange={(v) => setState((s) => ({ ...s, showNonBudgetary: v }))}>
            {t.showNonBudgetary}
          </Checkbox>
        </span>
        <div className="ex-filterbar__end">
          <Segmented
            aria-label={t.perspective}
            value={state.perspective}
            onChange={(v) => setState((s) => ({ ...s, perspective: v }))}
            options={[
              { value: "transaction", label: t.perspectives.transaction },
              { value: "settlement", label: t.perspectives.settlement },
            ]}
          />
          <span className="ex-row" style={{ gap: 4, fontSize: 12 }}>
            <span className="ex-subtle">{t.group}</span>
            <Select
              aria-label={t.group}
              value={state.group}
              onChange={(v) => setState((s) => ({ ...s, group: v as GroupBy }))}
              options={(Object.keys(t.groups) as GroupBy[]).map((k) => ({ key: k, label: t.groups[k] }))}
            />
          </span>
          <span className="ex-row" style={{ gap: 4, fontSize: 12 }}>
            <span className="ex-subtle">{t.sort}</span>
            <Select
              aria-label={t.sort}
              value={sortKey}
              onChange={(v) => setState((s) => ({ ...s, sort: `${v}_${sortDir}` as SortKey }))}
              options={(["date", "amount", "category"] as const).map((k) => ({ key: k, label: t.sortKeys[k] }))}
            />
          </span>
          <Button
            variant="secondary"
            size="sm"
            iconOnly
            label={sortDir === "desc" ? t.descending : t.ascending}
            icon={sortDir === "desc" ? <ArrowDown className={ic} /> : <ArrowUp className={ic} />}
            onClick={() => setState((s) => ({ ...s, sort: `${sortKey}_${sortDir === "desc" ? "asc" : "desc"}` as SortKey }))}
          />
          <Dropdown>
            <Dropdown.Trigger className="ex-btn ex-btn--secondary ex-btn--sm">
              <Bookmark className={ic} aria-hidden />
              {t.views.title}
            </Dropdown.Trigger>
            <MenuPopover>
              <Dropdown.Menu
                aria-label={t.views.title}
                onAction={(key) => {
                  if (key === "__save") return setSaveView({ name: "", range: "all" });
                  if (key === "__manage") return router.push("/settings/views");
                  const v = viewItems.find((x) => x.id === key);
                  if (!v) return;
                  // the same state as the equivalent manual filters (ttZLIJ1Y: the stored version once reached the query)
                  const next = openView(v.config, options.today);
                  setQText(next.filters.q);
                  setState(next);
                }}
              >
                {[
                  ...viewItems.map((v) => (
                    <Dropdown.Item key={v.id} id={v.id} textValue={v.name}>
                      {v.name}
                    </Dropdown.Item>
                  )),
                  <Dropdown.Item key="__save" id="__save" textValue={t.views.save}>
                    {t.views.save}
                  </Dropdown.Item>,
                  <Dropdown.Item key="__manage" id="__manage" textValue={t.views.manage}>
                    {t.views.manage}
                  </Dropdown.Item>,
                ]}
              </Dropdown.Menu>
            </MenuPopover>
          </Dropdown>
        </div>
      </div>

      {filtersOpen ? <FilterPanel f={f} setF={setF} perspective={state.perspective} options={options} t={t} q={q} c={c} /> : null}

      <div className={`ex-card tx-list ${selected.size ? "tx-list--sel" : ""} ${selMode || selected.size ? "tx-list--selmode" : ""}`} aria-busy={loading}>
        {list}
      </div>
      {/* a failed query shows no count, totals or « load more »: they belonged to the previous query (ttZLIJ1Y) */}
      {error ? null : (
        <>
          <div className="ex-row" style={{ justifyContent: "space-between", marginTop: 8, fontSize: 12, flexWrap: "wrap", gap: 6 }} data-testid="register-footer">
            <span className="ex-subtle">
              {plural(t.shown, { shown: lines.length, total: result.total.count }, locale)} · {t.byPerspective[state.perspective]}
            </span>
            {subtotals(result.total)}
          </div>
          {result.total.expense || result.total.expenseUnknown.count ? (
            // QA-FINAL-05: what these lines add to the net personal expenses — the KPI's own figure — beside their gross amounts
            <div className="ex-row" style={{ justifyContent: "flex-end", gap: 8, fontSize: 12, flexWrap: "wrap" }} data-testid="register-net-expense" title={t.netContributionHelp}>
              <span className="ex-subtle">{t.netContribution}</span>
              <b>
                <Amount value={-result.total.expense} t={c.figures} sign="always" />
              </b>
              {result.total.expenseUnknown.count ? (
                <span className="ex-subtle" data-testid="register-net-unknown">
                  {plural(t.netUnknown, { n: result.total.expenseUnknown.count }, locale)} (<Amount value={-result.total.expenseUnknown.amount} t={c.figures} sign="always" />)
                </span>
              ) : null}
            </div>
          ) : null}
          {result.hasMore ? (
            <div className="ex-row" style={{ justifyContent: "center", marginTop: 10 }}>
              <Button variant="secondary" disabled={loading} onClick={() => load(state, lines.length)}>
                {t.loadMore}
              </Button>
            </div>
          ) : null}
        </>
      )}

      {selected.size ? (
        <div className="tx-bulk" role="toolbar" aria-label={plural(t.selection.selected, { n: selected.size }, locale)}>
          <b>{plural(t.selection.selected, { n: selected.size }, locale)}</b>
          <span className="ex-filterbar__sep" />
          <Button variant="secondary" size="sm" onClick={() => setBulk("category")}>
            {t.selection.category}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setBulk("nature")}>
            {t.selection.nature}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setBulk("note")}>
            {t.selection.note}
          </Button>
          <Button variant="secondary" size="sm" className="ex-btn--danger-text" onClick={() => setBulk("delete")}>
            {t.selection.delete}
          </Button>
          <span style={{ flex: 1 }} />
          <Button variant="ghost" size="sm" onClick={() => setSelected(new Set(allIds))}>
            {plural(t.selection.selectAll, { n: allIds.length }, locale)}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
            {t.selection.clear}
          </Button>
        </div>
      ) : null}

      {bulk ? (
        <BulkDialog
          kind={bulk.kind}
          ids={bulk.ids}
          categories={options.categories}
          t={t.bulk}
          c={c}
          onClose={() => setBulk(null)}
          onDone={() => {
            setBulk(null);
            load(state);
          }}
        />
      ) : null}

      <DetailPanel
        id={detail}
        onClose={() => setDetail(null)}
        onChanged={() => load(state)}
        options={options}
        t={t.detail}
        q={q}
        c={c}
      />

      <ConfirmDialog
        isOpen={!!saveView}
        onClose={() => setSaveView(null)}
        title={t.views.save}
        cancelLabel={c.cancel}
        confirmLabel={c.save}
        confirmDisabled={!saveView?.name.trim()}
        onConfirm={async () => {
          if (!saveView) return;
          const r = await createViewAction(saveView.name, viewOf(state, saveView.range));
          toast(r.ok ? t.views.saved : c.errors[r.error]);
          if (r.ok) setSaveView(null);
        }}
      >
        {saveView ? (
          <div className="ex-stack">
            <Field label={t.views.nameLabel}>
              <TextInput value={saveView.name} onChange={(v) => setSaveView({ ...saveView, name: v })} maxLength={60} autoFocus />
            </Field>
            <Field label={t.views.range}>
              <Select
                aria-label={t.views.range}
                value={saveView.range}
                onChange={(v) => setSaveView({ ...saveView, range: v as ViewRange })}
                options={(Object.keys(t.views.ranges) as ViewRange[]).map((k) => ({ key: k, label: t.views.ranges[k] }))}
              />
            </Field>
          </div>
        ) : null}
      </ConfirmDialog>
      <span className="sr-only" aria-live="polite">
        {loading ? "…" : error ? t.error.title : plural(t.shown, { shown: lines.length, total: result.total.count }, locale)}
      </span>
      <Link href="/settings/views" className="sr-only">
        {t.views.manage}
      </Link>
    </div>
  );
}

function toggleSet(s: Set<string>, ids: string[], on: boolean): Set<string> {
  const n = new Set(s);
  for (const id of ids) {
    if (on) n.add(id);
    else n.delete(id);
  }
  return n;
}


function FilterPanel({
  f,
  setF,
  perspective,
  options,
  t,
  q,
  c,
}: {
  f: RegisterFilters;
  setF: (p: Partial<RegisterFilters>) => void;
  perspective: "transaction" | "settlement";
  options: RegisterOptionsData;
  t: RegisterTexts;
  q: QuickAddTexts;
  c: CommonTexts;
}) {
  const [min, setMin] = useState(f.min !== null ? String(f.min / 100).replace(".", ",") : "");
  const [max, setMax] = useState(f.max !== null ? String(f.max / 100).replace(".", ",") : "");
  const toggle = (list: string[], v: string, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));
  const check = <K extends "categoryIds" | "payments" | "accountIds" | "cardIds" | "kinds">(key: K, value: string, label: string) => (
    <Checkbox key={value} checked={(f[key] as string[]).includes(value)} onChange={(on) => setF({ [key]: toggle(f[key] as string[], value, on) } as Partial<RegisterFilters>)}>
      {label}
    </Checkbox>
  );
  const kinds: LineKind[] = ["expense", "income", "transfer", "refund", "reimbursement", "installment", "thirdparty", "loan_in", "loan_pay", "debt_in", "debt_pay", "lent", "recv_pay", "adjust", "card_bill"];
  return (
    <div className="ex-card tx-fpanel">
      <div className="ex-card__body">
        <div className="tx-fgrid">
          <Field label={perspective === "settlement" ? t.filter.datesSettlement : t.filter.dates}>
            <div className="ex-row" style={{ gap: 6 }}>
              <TextInput type="date" value={f.from ?? ""} onChange={(v) => setF({ from: v || null })} aria-label={`${t.filter.dates} ≥`} />
              <TextInput type="date" value={f.to ?? ""} onChange={(v) => setF({ to: v || null })} aria-label={`${t.filter.dates} ≤`} />
            </div>
          </Field>
          <Field label={t.filter.amount}>
            <div className="ex-row" style={{ gap: 6 }}>
              <TextInput
                value={min}
                onChange={(v) => {
                  setMin(v);
                  const n = v.trim() ? parseShekels(v) : null;
                  if (n === null || n >= 0) setF({ min: n });
                }}
                inputMode="decimal"
                dir="ltr"
                placeholder={t.filter.min}
                aria-label={t.filter.min}
              />
              <TextInput
                value={max}
                onChange={(v) => {
                  setMax(v);
                  const n = v.trim() ? parseShekels(v) : null;
                  if (n === null || n >= 0) setF({ max: n });
                }}
                inputMode="decimal"
                dir="ltr"
                placeholder={t.filter.max}
                aria-label={t.filter.max}
              />
            </div>
          </Field>
          <Field label={t.filter.merchant}>
            <Select
              aria-label={t.filter.merchant}
              value={f.merchantIds[0] ?? ""}
              onChange={(v) => setF({ merchantIds: v ? [v] : [], store: null })}
              options={[{ key: "", label: t.filter.any }, ...options.merchants.map((m) => ({ key: m.id, label: m.name }))]}
            />
          </Field>
          <Field label={t.filter.store}>
            <Select
              aria-label={t.filter.store}
              value={f.store ?? ""}
              onChange={(v) => setF({ store: v || null })}
              options={[
                { key: "", label: t.filter.any },
                { key: "none", label: t.filter.storeNone },
                ...options.stores.filter((s) => !f.merchantIds.length || f.merchantIds.includes(s.merchantId)).map((s) => ({ key: s.id, label: s.name })),
              ]}
            />
          </Field>
        </div>
        <div className="tx-fgrid tx-fgrid--wide">
          <Field label={t.filter.categories}>
            <div className="tx-checks">
              {/* L1 (zG0aiFZ7): operations without a category, combinable with categories */}
              {check("categoryIds", UNCATEGORIZED, t.groupLabels.noCategory)}
              {options.categories.map((x) => check("categoryIds", x.id, x.label))}
            </div>
          </Field>
          <Field label={t.filter.kinds} help={t.filter.kindsHelp}>
            <div className="tx-checks">{kinds.map((k) => check("kinds", k, k === "card_bill" ? t.detail.cardBill : q.kinds[k].label))}</div>
          </Field>
        </div>
        <div className="tx-fgrid">
          <Field label={t.filter.payment}>
            <div className="tx-checks tx-checks--1">
              {check("payments", "cash", c.payments.cash)}
              {check("payments", "cibus", c.payments.cibus)}
              {options.cards.map((x) => check("payments", `card:${x.id}`, x.label))}
              {options.methods.map((x) => check("payments", `pm:${x.id}`, x.name))}
            </div>
          </Field>
          <Field label={t.filter.account}>
            <div className="tx-checks tx-checks--1">{options.accounts.map((x) => check("accountIds", x.id, x.name))}</div>
          </Field>
          <Field label={t.filter.card}>
            <div className="tx-checks tx-checks--1">{options.cards.map((x) => check("cardIds", x.id, x.label))}</div>
          </Field>
          <div className="ex-stack" style={{ gap: 10 }}>
            <Field label={t.filter.nature}>
              <Segmented aria-label={t.filter.nature} value={f.nature ?? "all"} onChange={(v) => setF({ nature: v === "all" ? null : v })} options={(["all", "fixed", "variable"] as const).map((v) => ({ value: v, label: t.filter.natures[v] }))} />
            </Field>
            <Field label={t.filter.recurring}>
              <Segmented aria-label={t.filter.recurring} value={f.recurring ?? "all"} onChange={(v) => setF({ recurring: v === "all" ? null : v })} options={(["all", "yes", "no"] as const).map((v) => ({ value: v, label: t.filter.recurrings[v] }))} />
            </Field>
            <Field label={t.filter.settlement}>
              <Segmented
                aria-label={t.filter.settlement}
                value={f.settlement ?? "all"}
                onChange={(v) => setF({ settlement: v === "all" ? null : v })}
                options={(["all", "confirmed", "expected", "unknown"] as const).map((v) => ({ value: v, label: t.filter.settlements[v] }))}
              />
            </Field>
            <Field label={t.filter.reconciliation}>
              <Segmented
                aria-label={t.filter.reconciliation}
                value={f.reconciliation ?? "all"}
                onChange={(v) => setF({ reconciliation: v === "all" ? null : v })}
                options={(["all", "reconciled", "unreconciled"] as const).map((v) => ({ value: v, label: t.filter.reconciliations[v] }))}
              />
            </Field>
          </div>
        </div>
      </div>
    </div>
  );
}
