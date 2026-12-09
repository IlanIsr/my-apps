"use client";

/**
 * Quick add (spec §25, design `txn-entry.js` `quickAdd`): one global form for
 * the 14 operation types, opened from the header « Ajouter », the mobile
 * button, the `n` shortcut, a favourite, or the detail panel (edit,
 * duplicate, refund). The default expense needs an amount and a category;
 * defaults are prefilled; advanced fields are folded; « Ce que cette
 * opération change » explains the effect before saving. The same pure
 * builder as the server validates the form (`domain/entry.ts`).
 */

import { formatDay, formatMoney, plural } from "@/domain/format";
import { ChevronDown, Coins, Fuel, List, Plus, Split, Star, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Dropdown, MenuPopover } from "@repo/ui/dropdown";
import { ModalActions } from "@repo/ui/modal-actions";
import { SimpleModal } from "@repo/ui/modal";
import Link from "next/link";

import { addDays } from "@/domain/dates";
import {
  ENTRY_KINDS,
  type EntryContext,
  type EntryDraft,
  type EntryError,
  type EntryKind,
  FAVORITE_FIELDS,
  type FavoriteField,
  MAIN_ENTRY_KINDS,
  buildEntry,
  draftFromFavorite,
  allocationState,
  debitDateOf,
  emptyDraft,
  entryDirection,
  fuelAmount,
} from "@/domain/entry";
import { parseShekels } from "@/domain/money";
import { RECURRING_KINDS } from "@/domain/occurrences";

import type { CommonTexts } from "../../settings/_components/common";
import { QUICK_ADD_EVENT } from "../../_ui/Shell";
import { Button, Checkbox, Chips, Combo, Field, Segmented, Select, TextInput } from "../../_ui/controls";
import { Alert, Badge } from "../../_ui/feedback";
import { CategoryIcon } from "../../_ui/icons";
import { Amount, Sensitive, usePrivacy } from "../../_ui/privacy";
import { PENDING_EVENT } from "../../_ui/NavigationProgress";
import { useToast } from "../../_ui/Toast";
import { type EntryOptions, createEntryAction, entryOptionsAction, updateEntryAction } from "../actions";
import { useAppRouter } from "../../_ui/navigation";

export const ENTRY_CHANGED_EVENT = "expenses:entry-changed";

export interface QuickAddRequest {
  kind?: EntryKind;
  draft?: EntryDraft;
  edit?: { id: string; revision: number };
  /** Opened from a favourite (banner). */
  favoriteName?: string;
}

/** Opens the global quick-add form (shortcut n, buttons, detail panel). */
export function openQuickAdd(request: QuickAddRequest = {}) {
  window.dispatchEvent(new CustomEvent<QuickAddRequest>(QUICK_ADD_EVENT, { detail: request }));
}

type EffectKey = "exp" | "inc" | "cons" | "debt" | "acc";

export interface QuickAddTexts {
  newTitle: string;
  editTitle: string;
  loading: string;
  loadError: string;
  favorites: string;
  manageFavorites: string;
  favoriteBanner: string;
  favoriteBannerAmount: string;
  kindLabel: string;
  other: string;
  kinds: Record<EntryKind, { label: string; hint: string }>;
  amount: string;
  amountTotal: string;
  purchaseValue: string;
  signedAmount: string;
  fromLiters: string;
  tools: { liters: string; lines: string; split: string };
  liters: { quantity: string; price: string; computed: string };
  lines: { title: string; label: string; amount: string; add: string; remove: string; rest: string; complete: string; excess: string };
  split: { title: string; total: string; allocated: string; remaining: string; excess: string; missingCategories: string; category: string; amount: string; add: string; remove: string; ignored: string };
  cashRounding: string;
  fields: {
    category: string;
    allCategories: string;
    subOf: string;
    merchant: string;
    merchantPlaceholder: string;
    newMerchant: string;
    store: string;
    noStore: string;
    storeHelp: string;
    payment: string;
    date: string;
    today: string;
    yesterday: string;
    otherDate: string;
    incomeCategory: string;
    source: string;
    sourcePlaceholder: string;
    creditedAccount: string;
    debitedAccount: string;
    account: string;
    chooseAccount: string;
    from: string;
    to: string;
    original: string;
    chooseOriginal: string;
    originalHelp: string;
    creditedOn: string;
    payer: string;
    payerPlaceholder: string;
    concerned: string;
    status: string;
    received: string;
    expected: string;
    expectedHelp: string;
    commitment: string;
    chooseCommitment: string;
    noCommitment: string;
    principal: string;
    interest: string;
    fees: string;
    repaymentSum: string;
    person: string;
    personPlaceholder: string;
    personHelp: string;
    installmentCount: string;
    firstDebit: string;
    card: string;
    financingFees: string;
    financingHelp: string;
    schedule: string;
    more: string;
    paidBy: string;
    reason: string;
    reasonPlaceholder: string;
  };
  advanced: {
    more: string;
    /** QA11-12: an instalment purchase is summarised by its schedule. */
    summarySchedule: string;
    summaryScheduleIncomplete: string;
    /** UI-031: how the debit date was obtained. */
    debitImmediate: string;
    debitManual: string;
    debitNotApplicable: string;
    debitDate: string;
    auto: string;
    computed: string;
    accountCard: string;
    accountCardHelp: string;
    nature: string;
    fixed: string;
    variable: string;
    recurring: string;
    recurringHelp: string;
    recurrence: string;
    recurrenceHelp: string;
    recurrenceNone: string;
    recurrences: Record<"w1" | "m1" | "m2" | "m3" | "y1", string>;
    debitFrom: string;
    envelope: string;
    envelopeNone: string;
    envelopeHelp: string;
    envelopeEffect: string;
    toReturnEffect: string;
    installments: string;
    switchToInstallment: string;
    notes: string;
    notesPlaceholder: string;
    summaryDeferred: string;
    summaryImmediate: string;
    summaryNoDebit: string;
    summaryRecurring: string;
  };
  effects: { title: string; rows: Record<EffectKey, string>; byKind: Record<EntryKind, Record<EffectKey, string>>; directions: Record<"in" | "out" | "neutral" | "none", string> };
  errors: Record<EntryError, string>;
  footer: { saveFavorite: string; favoriteName: string; favoriteKeep: string; keep: Record<FavoriteField, string>; cancel: string; addMore: string; add: string; save: string; added: string; saved: string; view: string; favoriteSaved: string; favoriteNameMissing: string };
}

const ic = "ex-ic ex-ic--sm";

function contextOf(o: EntryOptions, d: EntryDraft): EntryContext {
  const p = d.linkedTo ? o.purchases.find((x) => x.id === d.linkedTo) : null;
  return {
    today: o.today,
    cards: o.cards.map((c) => ({ id: c.id, accountId: c.accountId, debitType: c.debitType, debitDay: c.debitDay })),
    methods: o.methods.map((m) => ({ id: m.id, accountId: m.accountId })),
    cashAccountId: o.accounts.find((a) => a.type === "cash")?.id ?? null,
    cibusAccountId: o.accounts.find((a) => a.type === "cibus")?.id ?? null,
    bankAccountIds: o.accounts.filter((a) => a.type !== "cash" && a.type !== "cibus").map((a) => a.id),
    // the server reads the purchase's real categories; the form only needs its amount
    original: p ? { id: p.id, amount: p.amount, allocations: [] } : d.linkedTo ? { id: d.linkedTo, amount: Number.MAX_SAFE_INTEGER, allocations: [] } : null,
    feesCategoryId: null,
  };
}

export function QuickAdd({ t, c }: { t: QuickAddTexts; c: CommonTexts }) {
  const { locale, level: privacyLevel } = usePrivacy();
  const router = useAppRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [opts, setOpts] = useState<EntryOptions | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [d, setD] = useState<EntryDraft | null>(null);
  const [merchantText, setMerchantText] = useState("");
  const [edit, setEdit] = useState<QuickAddRequest["edit"]>();
  const [favName, setFavName] = useState<string | undefined>();
  const [tried, setTried] = useState(false);
  const [adv, setAdv] = useState(false);
  const [effOpen, setEffOpen] = useState(true);
  const [dateMode, setDateMode] = useState<"today" | "yesterday" | "other">("today");
  const [saveFav, setSaveFav] = useState<{ on: boolean; name: string; keep: FavoriteField[] }>({ on: false, name: "", keep: ["category", "merchant", "payment"] });
  const [busy, setBusy] = useState(false);
  const [envelopeTouched, setEnvelopeTouched] = useState(false);
  const [recurrence, setRecurrence] = useState<"" | "w1" | "m1" | "m2" | "m3" | "y1">("");
  const [serverError, setServerError] = useState<string | null>(null);

  const start = useCallback(
    async (req: QuickAddRequest) => {
      // A11Y-001: the dialog opens once its form exists, so its amount field takes the focus directly — opened empty while
      // the options loaded, the dialog container itself took the focus first (TalkBack then read the whole dialog)
      window.dispatchEvent(new CustomEvent(PENDING_EVENT, { detail: true }));
      setTried(false);
      setServerError(null);
      setAdv(false);
      setEdit(req.edit);
      setFavName(req.favoriteName);
      setSaveFav({ on: false, name: "", keep: ["category", "merchant", "payment"] });
      setRecurrence("");
      setEnvelopeTouched(false);
      // never show (and let the user type into) the previous form while the options load
      setD(null);
      setOpts(null);
      const r = await entryOptionsAction();
      window.dispatchEvent(new CustomEvent(PENDING_EVENT, { detail: false }));
      if (!r.ok) {
        setLoadError(true);
        setOpen(true);
        return;
      }
      setLoadError(false);
      const o = r.data;
      setOpts(o);
      const def = o.defaults;
      const kind = req.kind ?? req.draft?.kind ?? (ENTRY_KINDS.includes(def.kind as EntryKind) ? (def.kind as EntryKind) : "expense");
      const base = req.draft ?? { ...emptyDraft(kind, o.today, def.payment), categoryId: kind === "expense" ? def.categoryId : null, accountId: def.accountId };
      setD(base);
      setMerchantText(base.merchantId ? (o.merchants.find((m) => m.id === base.merchantId)?.name ?? "") : "");
      setDateMode(base.date === o.today ? "today" : base.date === addDays(o.today, -1) ? "yesterday" : "other");
      setOpen(true);
    },
    [],
  );

  useEffect(() => {
    const on = (e: Event) => void start((e as CustomEvent<QuickAddRequest>).detail ?? {});
    window.addEventListener(QUICK_ADD_EVENT, on);
    return () => window.removeEventListener(QUICK_ADD_EVENT, on);
  }, [start]);

  const result = useMemo(() => (d && opts ? buildEntry(d, contextOf(opts, d)) : null), [d, opts]);
  const errors = new Set<EntryError>(result && !result.ok ? result.errors : []);
  const err = (e: EntryError) => (tried && errors.has(e) ? t.errors[e] : null);

  if (!open) return null;
  const close = () => setOpen(false);
  const set = (p: Partial<EntryDraft>) => setD((x) => (x ? { ...x, ...p } : x));
  const k = d?.kind ?? "expense";
  const isOther = !MAIN_ENTRY_KINDS.includes(k as (typeof MAIN_ENTRY_KINDS)[number]);
  const merchant = opts?.merchants.find((m) => m.id === d?.merchantId) ?? null;
  const card = opts && d?.payment.startsWith("card:") ? opts.cards.find((x) => `card:${x.id}` === d.payment) : null;
  const built = result?.ok ? result.value : null;
  // FIN-005: the litre amount depends only on quantity × unit price (and cash rounding), never on the rest of the form
  const fuel = d?.liters && (k === "expense" || k === "thirdparty") ? fuelAmount(d.liters, k === "expense" && d.payment === "cash") : null;
  const cats = (kind: "expense" | "income") => opts?.categories.filter((x) => x.kind === kind) ?? [];
  const payments = opts
    ? [
        ...opts.cards.map((x) => ({ value: `card:${x.id}`, label: x.label })),
        { value: "cash", label: c.payments.cash },
        { value: "cibus", label: c.payments.cibus },
        ...opts.methods.map((m) => ({ value: `pm:${m.id}`, label: m.name })),
        ...opts.accounts.filter((a) => a.type !== "cash" && a.type !== "cibus").map((a) => ({ value: `bank:${a.id}`, label: plural(t.advanced.debitFrom, { account: a.name }, locale) })),
      ]
    : [];
  /** The envelope funding a category (or its parent) by default. */
  const envelopeOf = (categoryId: string | null) => {
    if (!opts || !categoryId) return null;
    const parent = opts.categories.find((x) => x.id === categoryId)?.parentId ?? null;
    return opts.envelopes.find((e) => e.categoryIds.includes(categoryId) || (parent !== null && e.categoryIds.includes(parent)))?.id ?? null;
  };
  const envelopePatch = (categoryId: string | null): Partial<EntryDraft> => (envelopeTouched || (k !== "expense" && k !== "refund") ? {} : { envelopeId: envelopeOf(categoryId) });
  const accountOptions = (empty = true) => [...(empty ? [{ key: "", label: t.fields.chooseAccount }] : []), ...(opts?.accounts.map((a) => ({ key: a.id, label: a.name })) ?? [])];

  async function save(more: boolean) {
    setTried(true);
    setServerError(null);
    if (!d || !result?.ok) return;
    // UI-026: a favourite asked for needs its name — never silently skipped
    if (!edit && saveFav.on && !saveFav.name.trim()) return setServerError(t.footer.favoriteNameMissing);
    setBusy(true);
    const merchantName = d.merchantId ? null : merchantText.trim() || null;
    const r = edit
      ? await updateEntryAction(edit.id, edit.revision, d, merchantName)
      : await createEntryAction(
          d,
          merchantName,
          saveFav.on && saveFav.name.trim() ? { name: saveFav.name.trim(), keep: saveFav.keep } : null,
          recurrence && (RECURRING_KINDS as readonly string[]).includes(d.kind) ? recurrence : null,
        );
    setBusy(false);
    if (!r.ok) return setServerError(c.errors[r.error]);
    // UI-025: the same confirmation for Add and Add and continue, seen and announced even while the dialog stays open, with a link to the operation
    const fav = "favoriteSaved" in r.data ? (r.data as unknown as { favoriteSaved: string | null; favoriteError: string | null }) : null;
    const favNote = fav?.favoriteSaved ? ` · ${plural(t.footer.favoriteSaved, { name: fav.favoriteSaved }, locale)}` : fav?.favoriteError ? ` · ${c.errors[fav.favoriteError as keyof typeof c.errors] ?? c.errors.unknown}` : "";
    toast((edit ? t.footer.saved : t.footer.added) + favNote, edit ? undefined : { action: { label: t.footer.view, href: `/transactions?open=${r.data.id}` } });
    if (fav?.favoriteSaved) setSaveFav({ on: false, name: "", keep: saveFav.keep });
    window.dispatchEvent(new CustomEvent(ENTRY_CHANGED_EVENT, { detail: { id: r.data.id } }));
    router.refresh();
    if (more && opts) {
      setTried(false);
      setD({ ...emptyDraft(d.kind, opts.today, d.payment), categoryId: d.kind === "expense" ? opts.defaults.categoryId : null, accountId: d.accountId, toAccountId: d.toAccountId });
      setMerchantText("");
      setDateMode("today");
      setRecurrence("");
    } else close();
  }

  // ── pieces ──
  // UI-029 / UI-030: one shared choice control (selected = mark + accent, kept on hover); the custom date beside it when room allows
  const dateField = d && opts && (
    <div className="cm-wide">
    <Field label={t.fields.date}>
      <div className="en-date">
        <Chips
          aria-label={t.fields.date}
          value={dateMode}
          onChange={(m) => {
            setDateMode(m);
            if (m !== "other") set({ date: m === "today" ? opts.today : addDays(opts.today, -1) });
          }}
          options={[
            { value: "today", label: t.fields.today },
            { value: "yesterday", label: t.fields.yesterday },
            { value: "other", label: t.fields.otherDate },
          ]}
        />
        {dateMode === "other" ? (
          <div className="en-date__input">
            <TextInput type="date" value={d.date} onChange={(v) => v && set({ date: v })} aria-label={t.fields.date} invalid={!!err("date")} />
          </div>
        ) : null}
      </div>
    </Field>
    </div>
  );

  const categoryField = (kind: "expense" | "income", label = t.fields.category) =>
    d && opts ? (
      <div className="cm-wide">
        <Field label={label} error={err("category")}>
          <div className="ex-stack" style={{ gap: 6 }}>
            {kind === "expense" && opts.recentCategoryIds.length ? (
              <div className="ex-row" style={{ gap: 6, flexWrap: "wrap" }}>
                {opts.recentCategoryIds.map((id) => {
                  const x = opts.categories.find((y) => y.id === id);
                  return x ? (
                    <Button key={id} variant="ghost" size="sm" className={`ex-chip ${d.categoryId === id ? "ex-chip--active" : ""}`} onClick={() => set({ categoryId: id, split: null, ...envelopePatch(id) })}>
                      <CategoryIcon name={x.icon} className={ic} />
                      {x.label}
                    </Button>
                  ) : null;
                })}
              </div>
            ) : null}
            <div style={{ maxWidth: 360 }}>
              <Select
                aria-label={label}
                value={d.categoryId ?? ""}
                onChange={(v) => {
                  const x = opts.categories.find((y) => y.id === v);
                  set({ categoryId: v || null, split: null, fixedVariable: d.fixedVariable ?? x?.fixedVariable ?? null, recurring: d.recurring || !!x?.recurring, ...envelopePatch(v || null) });
                }}
                options={[{ key: "", label: t.fields.allCategories }, ...cats(kind).map((x) => ({ key: x.id, label: x.label }))]}
              />
            </div>
          </div>
        </Field>
      </div>
    ) : null;

  // UI-033 / UI-037: merchant and store always share one row (whatever else the form shows)
  const merchantFields =
    d && opts ? (
      <div className="cm-wide en-pair">
        <Field label={t.fields.merchant} optional={c.optional} help={!d.merchantId && merchantText.trim() ? plural(t.fields.newMerchant, { name: merchantText.trim() }, locale) : undefined}>
          <Combo
            aria-label={t.fields.merchant}
            value={merchantText}
            placeholder={t.fields.merchantPlaceholder}
            onChange={(v) => {
              setMerchantText(v);
              const m = opts.merchants.find((x) => x.name.toLowerCase() === v.trim().toLowerCase());
              set({ merchantId: m?.id ?? null, storeId: null });
            }}
            onPick={(id) => {
              const m = opts.merchants.find((x) => x.id === id);
              set({ merchantId: id, storeId: null, ...(m?.defaultCategoryId && !d.categoryId && !d.split ? { categoryId: m.defaultCategoryId } : {}) });
            }}
            options={opts.merchants.map((m) => ({ key: m.id, label: m.name }))}
          />
        </Field>
        <Field label={t.fields.store} optional={c.optional} help={merchant && !merchant.stores.length ? t.fields.storeHelp : undefined}>
          <Select
            aria-label={t.fields.store}
            value={d.storeId ?? ""}
            onChange={(v) => set({ storeId: v || null })}
            options={[{ key: "", label: t.fields.noStore }, ...(merchant?.stores.map((s) => ({ key: s.id, label: s.name })) ?? [])]}
          />
        </Field>
      </div>
    ) : null;

  const accountField = (label: string, key: "accountId" | "toAccountId" = "accountId") =>
    d ? (
      <Field label={label} error={key === "accountId" ? err("accounts") : null}>
        <Select aria-label={label} value={d[key] ?? ""} onChange={(v) => set({ [key]: v || null })} options={accountOptions()} />
      </Field>
    ) : null;

  const commitmentField = (type: "loan" | "debt" | "receivable", allowNew: boolean) =>
    d && opts ? (
      <Field label={type === "loan" ? t.fields.commitment : t.fields.person} error={err("commitment") ?? err("counterparty")} help={allowNew && !d.commitmentId ? t.fields.personHelp : undefined}>
        <div className="ex-stack" style={{ gap: 6 }}>
          <Select
            aria-label={t.fields.commitment}
            value={d.commitmentId ?? ""}
            onChange={(v) => set({ commitmentId: v || null })}
            options={[
              { key: "", label: allowNew ? t.fields.noCommitment : t.fields.chooseCommitment },
              ...opts.commitments.filter((x) => x.type === type).map((x) => ({ key: x.id, label: x.counterparty && x.counterparty !== x.name ? `${x.name} · ${x.counterparty}` : x.name })),
            ]}
          />
          {allowNew && !d.commitmentId ? (
            <TextInput value={d.counterparty} onChange={(v) => set({ counterparty: v })} placeholder={t.fields.personPlaceholder} maxLength={120} aria-label={t.fields.person} />
          ) : null}
        </div>
      </Field>
    ) : null;

  function typeFields() {
    if (!d || !opts) return null;
    switch (k) {
      case "expense":
        return (
          <>
            {d.split ? null : categoryField("expense")}
            {merchantFields}
            <div className="cm-wide">
              <Field label={t.fields.payment} error={err("payment")}>
                <Chips aria-label={t.fields.payment} value={d.payment} onChange={(v) => set({ payment: v })} options={payments} />
              </Field>
            </div>
            {dateField}
          </>
        );
      case "income":
        return (
          <>
            {categoryField("income", t.fields.incomeCategory)}
            <Field label={t.fields.source} optional={c.optional}>
              <TextInput value={d.counterparty} onChange={(v) => set({ counterparty: v })} placeholder={t.fields.sourcePlaceholder} maxLength={120} />
            </Field>
            {accountField(t.fields.creditedAccount)}
            {dateField}
          </>
        );
      case "transfer":
        // UI-022: source and destination side by side, the date on its own row
        return (
          <>
            <div className="cm-wide en-pair">
              {accountField(t.fields.from)}
              <Field label={t.fields.to} error={err("accounts")}>
                <Select aria-label={t.fields.to} value={d.toAccountId ?? ""} onChange={(v) => set({ toAccountId: v || null })} options={accountOptions()} />
              </Field>
            </div>
            {dateField}
          </>
        );
      case "refund":
        return (
          <>
            <div className="cm-wide">
              <Field label={t.fields.original} error={err("original") ?? err("refundTooLarge")} help={d.linkedTo ? t.fields.originalHelp : undefined}>
                <Select
                  aria-label={t.fields.original}
                  value={d.linkedTo ?? ""}
                  onChange={(v) => set({ linkedTo: v || null })}
                  options={[{ key: "", label: t.fields.chooseOriginal }, ...opts.purchases.map((p) => ({ key: p.id, label: `${p.date} · ${p.label} · ${privacyLevel === "visible" ? formatMoney(p.amount, locale) : c.figures.masked}` }))]}
                />
              </Field>
            </div>
            <Field label={t.fields.creditedOn} error={err("payment")}>
              <Select aria-label={t.fields.creditedOn} value={d.payment} onChange={(v) => set({ payment: v })} options={payments.map((p) => ({ key: p.value, label: p.label }))} />
            </Field>
            {dateField}
          </>
        );
      case "reimbursement":
        return (
          <>
            <Field label={t.fields.payer}>
              <TextInput value={d.counterparty} onChange={(v) => set({ counterparty: v })} placeholder={t.fields.payerPlaceholder} maxLength={120} />
            </Field>
            <Field label={t.fields.concerned} optional={c.optional}>
              <Select
                aria-label={t.fields.concerned}
                value={d.linkedTo ?? ""}
                onChange={(v) => set({ linkedTo: v || null })}
                options={[{ key: "", label: t.fields.chooseOriginal }, ...opts.purchases.map((p) => ({ key: p.id, label: `${p.date} · ${p.label}` }))]}
              />
            </Field>
            {d.linkedTo ? null : categoryField("expense")}
            <Field label={t.fields.status} help={d.expected ? t.fields.expectedHelp : undefined}>
              <Segmented
                aria-label={t.fields.status}
                value={d.expected ? "expected" : "received"}
                onChange={(v) => set({ expected: v === "expected" })}
                options={[
                  { value: "received", label: t.fields.received },
                  { value: "expected", label: t.fields.expected },
                ]}
              />
            </Field>
            {d.expected ? null : accountField(t.fields.account)}
            {dateField}
          </>
        );
      case "loan_in":
      case "debt_in":
        return (
          <>
            {commitmentField(k === "loan_in" ? "loan" : "debt", k === "debt_in")}
            {accountField(t.fields.creditedAccount)}
            {dateField}
          </>
        );
      case "loan_pay":
        return (
          <>
            {commitmentField("loan", false)}
            <div className="cm-wide en-split">
              {(["principal", "interest", "fees"] as const).map((key) => (
                <Field key={key} label={t.fields[key]} error={key === "principal" ? err("components") : null}>
                  <div className="ex-amount-input">
                    <TextInput
                      value={d.components?.[key] ?? ""}
                      onChange={(v) => set({ components: { principal: "", interest: "", fees: "", ...d.components, [key]: v } })}
                      inputMode="decimal"
                      dir="ltr"
                      aria-label={t.fields[key]}
                    />
                    <span className="ex-amount-input__cur">₪</span>
                  </div>
                </Field>
              ))}
            </div>
            {built ? (
              <div className="cm-wide">
                <Alert severity="info">
                  {t.fields.repaymentSum} <Amount value={built.transaction.amount} t={c.figures} />
                </Alert>
              </div>
            ) : null}
            {accountField(t.fields.debitedAccount)}
            {dateField}
          </>
        );
      case "debt_pay":
      case "recv_pay":
        return (
          <>
            {commitmentField(k === "debt_pay" ? "debt" : "receivable", false)}
            {accountField(t.fields.account)}
            {dateField}
          </>
        );
      case "lent":
        return (
          <>
            {commitmentField("receivable", true)}
            {accountField(t.fields.debitedAccount)}
            {dateField}
          </>
        );
      case "installment": {
        const inst = d.installments ?? { count: "", first: opts.today, fees: "" };
        const setInst = (p: Partial<typeof inst>) => set({ installments: { ...inst, ...p } });
        return (
          <>
            {merchantFields}
            {categoryField("expense")}
            {/* UI-037: count and card, purchase date and first debit, fees with their explanation — in pairs */}
            <div className="cm-wide en-pair">
              <Field label={t.fields.installmentCount} error={err("installments")}>
                <TextInput value={inst.count} onChange={(v) => setInst({ count: v.replace(/\D/g, "").slice(0, 3) })} inputMode="numeric" dir="ltr" placeholder="12" aria-label={t.fields.installmentCount} />
              </Field>
              <Field label={t.fields.card} error={err("payment")}>
                <Select
                  aria-label={t.fields.card}
                  value={d.payment.startsWith("card:") ? d.payment : ""}
                  onChange={(v) => set({ payment: v })}
                  options={[{ key: "", label: t.fields.chooseAccount }, ...opts.cards.map((x) => ({ key: `card:${x.id}`, label: x.label }))]}
                />
              </Field>
            </div>
            {dateField}
            <div className="cm-wide en-pair">
              <Field label={t.fields.firstDebit}>
                <TextInput type="date" value={inst.first} onChange={(v) => v && setInst({ first: v })} aria-label={t.fields.firstDebit} />
              </Field>
              <Field label={t.fields.financingFees} optional={c.optional} help={t.fields.financingHelp}>
                <TextInput value={inst.fees} onChange={(v) => setInst({ fees: v })} inputMode="decimal" dir="ltr" placeholder="0,00" aria-label={t.fields.financingFees} />
              </Field>
            </div>
            {built && built.transaction.settlements.length ? (
              <div className="cm-wide">
                <div className="title-sm" style={{ marginBottom: 4 }}>
                  {t.fields.schedule}
                </div>
                <div className="en-sched">
                  {built.transaction.settlements.slice(0, 12).map((s, i) => (
                    <span key={i}>
                      {s.date}
                      <b>
                        <Amount value={s.amount} t={c.figures} />
                      </b>
                    </span>
                  ))}
                  {built.transaction.settlements.length > 12 ? <span>{plural(t.fields.more, { n: built.transaction.settlements.length - 12 }, locale)}</span> : null}
                </div>
              </div>
            ) : null}
          </>
        );
      }
      case "thirdparty":
        return (
          <>
            <Field label={t.fields.paidBy} error={err("counterparty")}>
              <TextInput value={d.counterparty} onChange={(v) => set({ counterparty: v })} placeholder={t.fields.payerPlaceholder} maxLength={120} />
            </Field>
            {categoryField("expense")}
            {merchantFields}
            {dateField}
          </>
        );
      case "adjust":
        return (
          <>
            {accountField(t.fields.account)}
            <div className="cm-wide">
              <Field label={t.fields.reason} error={err("reason")}>
                <TextInput value={d.note} onChange={(v) => set({ note: v })} placeholder={t.fields.reasonPlaceholder} maxLength={300} />
              </Field>
            </div>
            {dateField}
          </>
        );
    }
  }

  function tools() {
    if (!d || k !== "expense") return null;
    const tool = (on: boolean, icon: React.ReactNode, label: string, onClick: () => void) => (
      <Button variant={on ? "primary" : "secondary"} size="sm" icon={icon} onClick={onClick}>
        {label}
      </Button>
    );
    return (
      <div className="ex-row en-tools">
        {tool(!!d.liters, <Fuel className={ic} />, t.tools.liters, () => set({ liters: d.liters ? null : { quantity: "", pricePerLiter: "" } }))}
        {tool(!!d.lines, <List className={ic} />, t.tools.lines, () => set({ lines: d.lines ? null : [{ label: "", amount: "" }], split: null }))}
        {tool(!!d.split, <Split className={ic} />, t.tools.split + (d.split ? ` (${d.split.length})` : ""), () =>
          set({ split: d.split ? null : [{ categoryId: d.categoryId, amount: d.amount }, { categoryId: null, amount: "" }], lines: null }),
        )}
      </div>
    );
  }

  function toolPanels() {
    if (!d || !opts) return null;
    return (
      <>
        {d.liters ? (
          <div className="en-tool en-tool--col" data-testid="fuel-tool">
            <div className="en-fuel">
              <Fuel className={ic} aria-hidden />
              <Field label={t.liters.quantity} error={err("liters")}>
                <TextInput value={d.liters.quantity} onChange={(v) => set({ liters: { ...d.liters!, quantity: v } })} inputMode="decimal" dir="ltr" placeholder="32,4" aria-label={t.liters.quantity} />
              </Field>
              <Field label={t.liters.price}>
                <TextInput value={d.liters.pricePerLiter} onChange={(v) => set({ liters: { ...d.liters!, pricePerLiter: v } })} inputMode="decimal" dir="ltr" placeholder="7,05" aria-label={t.liters.price} />
              </Field>
            </div>
            {/* UI-043: a read-only result, not an input */}
            <div className="en-fuel__result" role="status" aria-live="polite" data-testid="fuel-result">
              <span className="ex-subtle">{t.liters.computed}</span>
              {fuel ? (
                <b>
                  <Sensitive t={c.figures}>{`${(fuel.litersMilli / 1000).toLocaleString(locale === "he" ? "he-IL" : locale === "fr" ? "fr-FR" : "en-GB", { maximumFractionDigits: 3 })} L`}</Sensitive> × <Amount value={fuel.pricePerLiter} t={c.figures} /> = <Amount value={fuel.gross} t={c.figures} />
                </b>
              ) : (
                <span className="ex-subtle">{t.errors.liters}</span>
              )}
            </div>
          </div>
        ) : null}
        {d.lines ? (
          <div className="en-tool en-tool--col">
            <div className="ex-row">
              <b style={{ flex: 1, fontSize: 13 }}>
                <List className={ic} aria-hidden /> {t.lines.title}
              </b>
              <LinesRest rows={d.lines.map((x) => ({ amount: x.amount }))} total={d.amount} t={t} c={c} />
            </div>
            {d.lines.map((row, i) => (
              <div className="en-line" key={i}>
                <TextInput value={row.label} onChange={(v) => set({ lines: d.lines!.map((x, j) => (j === i ? { ...x, label: v } : x)) })} placeholder={t.lines.label} aria-label={t.lines.label} maxLength={120} />
                <TextInput value={row.amount} onChange={(v) => set({ lines: d.lines!.map((x, j) => (j === i ? { ...x, amount: v } : x)) })} placeholder={t.lines.amount} aria-label={t.lines.amount} inputMode="decimal" dir="ltr" />
                <Button variant="ghost" size="sm" iconOnly label={t.lines.remove} icon={<X className={ic} />} onClick={() => set({ lines: d.lines!.length > 1 ? d.lines!.filter((_, j) => j !== i) : null })} />
              </div>
            ))}
            <Button variant="ghost" size="sm" icon={<Plus className={ic} />} onClick={() => set({ lines: [...d.lines!, { label: "", amount: "" }] })}>
              {t.lines.add}
            </Button>
            {err("lines") ? <span className="ex-error">{err("lines")}</span> : null}
          </div>
        ) : null}
        {d.split ? (
          <div className="en-tool en-tool--col">
            <div className="ex-row">
              <b style={{ flex: 1, fontSize: 13 }}>
                <Split className={ic} aria-hidden /> {t.split.title}
              </b>
              <LinesRest rows={d.split.map((x) => ({ amount: x.amount, categoryId: x.categoryId }))} total={d.amount} t={t} c={c} split />
            </div>
            {d.split.map((row, i) => (
              <div className="en-line" key={i}>
                <Select
                  aria-label={t.split.category}
                  value={row.categoryId ?? ""}
                  onChange={(v) => set({ split: d.split!.map((x, j) => (j === i ? { ...x, categoryId: v || null } : x)) })}
                  options={[{ key: "", label: t.fields.allCategories }, ...cats("expense").map((x) => ({ key: x.id, label: x.label }))]}
                />
                <TextInput value={row.amount} onChange={(v) => set({ split: d.split!.map((x, j) => (j === i ? { ...x, amount: v } : x)) })} placeholder={t.split.amount} aria-label={t.split.amount} inputMode="decimal" dir="ltr" />
                <Button variant="ghost" size="sm" iconOnly label={t.split.remove} icon={<X className={ic} />} disabled={d.split!.length <= 2} onClick={() => set({ split: d.split!.filter((_, j) => j !== i) })} />
              </div>
            ))}
            <Button variant="ghost" size="sm" icon={<Plus className={ic} />} onClick={() => set({ split: [...d.split!, { categoryId: null, amount: "" }] })}>
              {t.split.add}
            </Button>
            <span className="ex-help">{t.split.ignored}</span>
            {err("split") ? <span className="ex-error">{err("split")}</span> : null}
          </div>
        ) : null}
        {(() => {
          const r = d.liters ? (fuel ? { paid: fuel.paid, diff: fuel.rounding } : null) : built ? { paid: built.transaction.amount, diff: built.transaction.cashRounding } : null;
          return r && r.diff !== 0 ? (
            <div className="en-tool" data-testid="cash-rounding">
              <Coins className={ic} aria-hidden />
              <span style={{ fontSize: 13, flex: 1 }}>
                {t.cashRounding.split("{paid}")[0]}
                <Amount value={r.paid} t={c.figures} />
                {t.cashRounding.split("{paid}")[1]?.split("{diff}")[0]}
                <Amount value={r.diff} t={c.figures} sign="always" />
                {t.cashRounding.split("{diff}")[1]}
              </span>
            </div>
          ) : null;
        })()}
      </>
    );
  }

  function advanced() {
    if (!d || !opts) return null;
    const folds = ["expense", "income", "installment", "thirdparty"].includes(k);
    const notes = (
      <div className="cm-wide">
        <Field label={t.advanced.notes} optional={c.optional}>
          <TextInput value={k === "adjust" ? "" : d.note} onChange={(v) => set({ note: v })} placeholder={t.advanced.notesPlaceholder} maxLength={300} />
        </Field>
      </div>
    );
    if (!folds) return k === "adjust" ? null : notes;
    // UI-031: the debit date from the date and the payment method only — shown whether or not the rest of the form is complete
    const debit = debitDateOf(d, opts.cards);
    const debitDay = (iso: string | null) => (iso ? formatDay(iso, locale, { today: opts.today }) : "—");
    const summary = [
      debit.kind === "not_applicable"
        ? t.advanced.summaryNoDebit
        : k === "income"
          ? null
          : debit.kind === "schedule"
            ? // QA11-12: the instalment schedule itself, never the card's ordinary debit date
              debit.count && debit.date
              ? plural(t.advanced.summarySchedule, { n: debit.count, date: debitDay(debit.date) }, locale)
              : t.advanced.summaryScheduleIncomplete
            : debit.kind === "immediate"
              ? t.advanced.summaryImmediate
              : plural(t.advanced.summaryDeferred, { date: debitDay(debit.date) }, locale),
      d.fixedVariable === "fixed" ? t.advanced.fixed.toLowerCase() : t.advanced.variable.toLowerCase(),
      d.recurring || recurrence ? t.advanced.summaryRecurring : null,
    ]
      .filter(Boolean)
      .join(", ");
    return (
      <>
        <div className="cm-wide">
          {/* UI-049: the collapsed summary wraps inside the dialog (below the heading on a phone), never widens it */}
          <Button variant="ghost" size="sm" className="en-more" icon={<ChevronDown className={`${ic} ${adv ? "" : "ov-closed"}`} />} onClick={() => setAdv(!adv)}>
            <span className="en-more__label">{t.advanced.more}</span>
            {adv ? null : (
              <>
                <span className="en-more__sep ex-subtle">·</span>
                <span className="en-more__summary ex-subtle" data-testid="advanced-summary">
                  {summary}
                </span>
              </>
            )}
          </Button>
        </div>
        {adv ? (
          <div className="en-adv cm-wide en-grid">
            {k === "expense" || k === "refund" || k === "thirdparty" ? (
              <Field
                label={t.advanced.debitDate}
                help={
                  debit.kind === "estimated" && card?.debitDay
                    ? plural(t.advanced.computed, { day: card.debitDay }, locale)
                    : debit.kind === "immediate"
                      ? t.advanced.debitImmediate
                      : debit.kind === "manual"
                        ? t.advanced.debitManual
                        : t.advanced.debitNotApplicable
                }
              >
                {debit.kind === "not_applicable" ? (
                  <div className="ex-input en-readonly" data-testid="debit-date">
                    {t.advanced.summaryNoDebit}
                  </div>
                ) : (
                  <div className="ex-row" style={{ gap: 6 }} data-testid="debit-date" data-debit={debit.kind}>
                    <div style={{ width: 170 }}>
                      <TextInput type="date" value={debit.date ?? ""} onChange={(v) => set({ settlementDate: v || null })} aria-label={t.advanced.debitDate} />
                    </div>
                    {d.settlementDate ? (
                      <Button variant="ghost" size="sm" onClick={() => set({ settlementDate: null })}>
                        {t.advanced.auto}
                      </Button>
                    ) : null}
                  </div>
                )}
              </Field>
            ) : null}
            {(k === "expense" || k === "installment") && built?.transaction.accountId ? (
              <Field label={t.advanced.accountCard} help={t.advanced.accountCardHelp}>
                <div className="ex-input" style={{ display: "flex", alignItems: "center", background: "var(--surface-sunken)" }}>
                  {opts.accounts.find((a) => a.id === built.transaction.accountId)?.name}
                  {card ? ` · ${card.label}` : ""}
                </div>
              </Field>
            ) : null}
            <Field label={t.advanced.nature}>
              <Segmented
                aria-label={t.advanced.nature}
                value={d.fixedVariable ?? "variable"}
                onChange={(v) => set({ fixedVariable: v })}
                options={[
                  { value: "variable", label: t.advanced.variable },
                  { value: "fixed", label: t.advanced.fixed },
                ]}
              />
            </Field>
            {!edit && (RECURRING_KINDS as readonly string[]).includes(k) ? (
              <Field label={t.advanced.recurrence} help={recurrence ? t.advanced.recurrenceHelp : undefined}>
                <Select
                  aria-label={t.advanced.recurrence}
                  value={recurrence}
                  onChange={(v) => setRecurrence(v as typeof recurrence)}
                  options={[
                    { key: "", label: t.advanced.recurrenceNone },
                    ...(["m1", "m2", "m3", "y1", "w1"] as const).map((f) => ({ key: f, label: t.advanced.recurrences[f] })),
                  ]}
                />
              </Field>
            ) : k !== "installment" ? (
              <Field label={t.advanced.recurring} help={t.advanced.recurringHelp}>
                <Checkbox checked={d.recurring} onChange={(v) => set({ recurring: v })}>
                  {t.advanced.recurring}
                </Checkbox>
              </Field>
            ) : null}
            {(k === "expense" || k === "refund") && opts.envelopes.length ? (
              <Field label={t.advanced.envelope} help={t.advanced.envelopeHelp}>
                <Select
                  aria-label={t.advanced.envelope}
                  value={d.envelopeId ?? ""}
                  onChange={(v) => {
                    setEnvelopeTouched(true);
                    set({ envelopeId: v || null });
                  }}
                  options={[{ key: "", label: t.advanced.envelopeNone }, ...opts.envelopes.map((e) => ({ key: e.id, label: e.name }))]}
                />
              </Field>
            ) : null}
            {k === "expense" && !edit ? (
              // UI-036: an action, not a field: its own row, so no label wraps next to the recurrence
              <div className="cm-wide">
                <Button variant="secondary" size="sm" onClick={() => set({ kind: "installment", installments: { count: "", first: opts.today, fees: "" }, payment: d.payment.startsWith("card:") ? d.payment : (opts.cards[0] ? `card:${opts.cards[0].id}` : d.payment) })}>
                  {t.advanced.switchToInstallment}
                </Button>
              </div>
            ) : null}
            {notes}
          </div>
        ) : null}
      </>
    );
  }

  function effects() {
    if (!d) return null;
    const E = t.effects.byKind[k];
    const sign = k === "adjust" ? Math.sign(parseShekels(d.amount) ?? 1) : 1;
    const dir = entryDirection(k, sign);
    return (
      <div className="en-eff">
        <Button className="en-eff__h" variant="ghost" onClick={() => setEffOpen(!effOpen)}>
          <ChevronDown className={`${ic} ${effOpen ? "" : "ov-closed"}`} aria-hidden />
          <b>{t.effects.title}</b>
          <Badge tone={dir === "in" ? "info" : "neutral"}>{t.effects.directions[dir]}</Badge>
        </Button>
        {effOpen ? (
          <div className="en-eff__b">
            {d.envelopeId && opts ? (
              <div className="en-eff__r">
                <span>{plural(t.advanced.envelopeEffect, { name: opts.envelopes.find((e) => e.id === d.envelopeId)?.name ?? "" }, locale)}</span>
                <b>{k === "refund" ? "+" : "−"}</b>
              </div>
            ) : null}
            {d.envelopeId && k === "expense" && /^(card|pm|bank):/.test(d.payment) ? (
              <div className="en-eff__r" data-testid="to-return-effect">
                <span>{t.advanced.toReturnEffect}</span>
                <b>{built ? <Amount value={built.transaction.amount} t={c.figures} /> : "—"}</b>
              </div>
            ) : null}
            {(Object.keys(t.effects.rows) as EffectKey[]).map((key) => (
              <div className="en-eff__r" key={key}>
                <span>{t.effects.rows[key]}</span>
                <b className={E[key].startsWith("—") ? "ex-subtle" : ""}>{E[key]}</b>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  const amountLabel = k === "installment" ? t.amountTotal : k === "thirdparty" ? t.purchaseValue : k === "adjust" ? t.signedAmount : t.amount;
  const showFavs = !edit && opts && (k === "expense" || k === "transfer") && opts.favorites.length > 0;
  const body = loadError ? (
    <Alert severity="danger">{t.loadError}</Alert>
  ) : !d || !opts ? (
    <div className="ex-subtle">{t.loading}</div>
  ) : (
    <div className="ex-stack en-modal">
      {showFavs ? (
        <div className="ex-row en-favs" style={{ flexWrap: "wrap", gap: 6 }}>
          <span className="ex-subtle" style={{ fontSize: 12 }}>
            {t.favorites}
          </span>
          {opts.favorites.map((f) => (
            <Button
              key={f.id}
              variant="ghost"
              size="sm"
              className={`ex-chip ${favName === f.name ? "ex-chip--active" : ""}`}
              icon={<Star className={`${ic} ov-pin`} />}
              onClick={() => {
                const fd = draftFromFavorite(f.template, opts.today, opts.defaults.payment);
                setD(fd);
                setMerchantText(fd.merchantId ? (opts.merchants.find((m) => m.id === fd.merchantId)?.name ?? "") : "");
                setFavName(f.name);
                setDateMode("today");
                setTried(false);
              }}
            >
              {f.name}
            </Button>
          ))}
          <Link className="ex-btn ex-btn--link" style={{ fontSize: 12 }} href="/settings/favorites" onClick={close}>
            {t.manageFavorites}
          </Link>
        </div>
      ) : null}
      <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
        <Segmented
          aria-label={t.kindLabel}
          value={isOther ? "" : k}
          onChange={(v) => set({ kind: v as EntryKind, linkedTo: null })}
          options={MAIN_ENTRY_KINDS.map((x) => ({ value: x, label: t.kinds[x].label }))}
        />
        <Dropdown>
          <Dropdown.Trigger className={`ex-btn ${isOther ? "ex-btn--primary" : "ex-btn--secondary"} ex-btn--sm`} aria-label={t.other}>
            {isOther ? t.kinds[k].label : t.other}
            <ChevronDown className={ic} aria-hidden />
          </Dropdown.Trigger>
          <MenuPopover>
            <Dropdown.Menu
              aria-label={t.other}
              selectionMode="single"
              selectedKeys={isOther ? [k] : []}
              onSelectionChange={(keys) => {
                const [x] = keys as Set<EntryKind>;
                if (x) set({ kind: x, linkedTo: null, ...(x === "installment" && !d.installments ? { installments: { count: "", first: opts.today, fees: "" } } : {}) });
              }}
            >
              {ENTRY_KINDS.filter((x) => !MAIN_ENTRY_KINDS.includes(x as (typeof MAIN_ENTRY_KINDS)[number])).map((x) => (
                <Dropdown.Item key={x} id={x} textValue={t.kinds[x].label}>
                  <span>
                    {t.kinds[x].label}
                    <span className="ex-menu__sub" style={{ display: "block" }}>
                      {t.kinds[x].hint}
                    </span>
                  </span>
                  <Dropdown.ItemIndicator />
                </Dropdown.Item>
              ))}
            </Dropdown.Menu>
          </MenuPopover>
        </Dropdown>
      </div>
      {favName ? <Alert severity="info" quiet>{plural(t.favoriteBanner, { name: favName }, locale) + (d.amount ? "" : ` · ${t.favoriteBannerAmount}`)}</Alert> : null}
      {k === "loan_pay" ? null : d.liters && (k === "expense" || k === "thirdparty") ? (
        // FIN-005 / UI-043: in litres the amount is a computed result, shown read-only — never a stale typed amount
        <div className="ex-field" data-testid="fuel-amount">
          <div className="en-amount en-amount--computed">
            {fuel ? <Amount value={fuel.paid} t={c.figures} /> : <span className="ex-subtle">—</span>}
          </div>
          <span className="ex-help">{t.fromLiters}</span>
        </div>
      ) : (
        <div className="ex-field">
          <div className={`ex-amount-input en-amount ${err("amount") ? "ex-input--invalid" : ""}`}>
            <TextInput value={d.amount} onChange={(v) => set({ amount: v })} inputMode="decimal" dir="ltr" placeholder={amountLabel} aria-label={amountLabel} autoFocus />
            <span className="ex-amount-input__cur">₪</span>
          </div>
          {err("amount") ? (
            <span className="ex-error" role="alert">
              {err("amount")}
            </span>
          ) : null}
        </div>
      )}
      {tools()}
      {toolPanels()}
      <div className="en-grid">
        {typeFields()}
        {advanced()}
      </div>
      {effects()}
      {serverError ? <Alert severity="danger">{serverError}</Alert> : null}
      {!edit && saveFav.on ? (
        <div className="en-tool en-tool--col">
          <Field label={t.footer.favoriteName}>
            <TextInput value={saveFav.name} onChange={(v) => setSaveFav({ ...saveFav, name: v })} maxLength={60} aria-label={t.footer.favoriteName} />
          </Field>
          <span className="ex-label">{t.footer.favoriteKeep}</span>
          <div className="ex-row" style={{ gap: 10, flexWrap: "wrap" }}>
            {FAVORITE_FIELDS.map((f) => (
              <Checkbox key={f} checked={saveFav.keep.includes(f)} onChange={(v) => setSaveFav({ ...saveFav, keep: v ? [...saveFav.keep, f] : saveFav.keep.filter((x) => x !== f) })}>
                {t.footer.keep[f]}
              </Checkbox>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );

  return (
    <SimpleModal
      isOpen={open}
      onClose={close}
      // UI-019: the same width for every operation type, about 720 px on a desktop (two columns of fields)
      size="xl"
      title={edit ? t.editTitle : t.newTitle}
      isDismissable={!busy}
      footer={
        // UI-019 / UI-042: favourite at the start, Cancel then Add and continue · Add at the end — one line when there is room, two compact rows on a phone
        <ModalActions
          start={
            !edit ? (
              <Checkbox checked={saveFav.on} onChange={(v) => setSaveFav({ ...saveFav, on: v, name: saveFav.name || merchantText })}>
                {t.footer.saveFavorite}
              </Checkbox>
            ) : undefined
          }
          cancel={
            <Button variant="ghost" onClick={close} disabled={busy}>
              {t.footer.cancel}
            </Button>
          }
        >
          {!edit ? (
            <Button variant="secondary" onClick={() => void save(true)} disabled={busy || (tried && errors.size > 0)}>
              {t.footer.addMore}
            </Button>
          ) : null}
          <Button variant="primary" onClick={() => void save(false)} disabled={busy || (tried && errors.size > 0)}>
            {edit ? t.footer.save : t.footer.add}
          </Button>
        </ModalActions>
      }
    >
      {body}
    </SimpleModal>
  );
}

/** Remaining amount to detail / allocate (lines and split share it). */
function LinesRest({ rows, total, t, c, split }: { rows: { amount: string; categoryId?: string | null }[]; total: string; t: QuickAddTexts; c: CommonTexts; split?: boolean }) {
  // UI-032 / UI-034 / UI-035: positive amounts, an excess said as such, complete only when nothing is missing
  const r = allocationState(total, rows, { categories: !!split });
  if (r.state === "no_total") return null;
  const ok = r.state === "complete";
  const text =
    r.state === "remaining" ? (split ? t.split.remaining : t.lines.rest) : r.state === "excess" ? (split ? t.split.excess : t.lines.excess) : r.state === "missing_categories" ? t.split.missingCategories : split ? t.split.allocated : t.lines.complete;
  return (
    <span className={ok ? "ex-subtle" : "ex-error"} style={{ fontSize: 12 }} role="status" data-testid="allocation-state" data-state={r.state}>
      {text}
      {r.amount ? (
        <>
          {" "}
          <Amount value={r.amount} t={c.figures} />
        </>
      ) : null}
    </span>
  );
}
