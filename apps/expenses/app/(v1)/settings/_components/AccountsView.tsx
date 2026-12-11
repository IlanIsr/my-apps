"use client";

/**
 * Settings › Comptes, cartes et moyens de paiement (design SPAGES.accts,
 * set-accounts.js, fin-accounts.js dialogs): accounts (type, institution,
 * last four digits, liquidity), cards (account, immediate / deferred debit
 * and day — versioned by effective month, approved decision §11.4), other
 * payment methods (Bit, PayBox…) and the default payment sources. Only four
 * digits are ever kept. Balances are declared from each account's page
 * (Phase 4).
 */

import { Archive, ArchiveRestore, CreditCard, EyeOff, History, Info, Landmark, Pencil, Plus, ReceiptText, ShieldCheck, Smartphone, Star, Wallet } from "lucide-react";
import { useState } from "react";

import { isDebitDay } from "@/domain/cards";
import { formatMonth, plural } from "@/domain/format";

import {
  archiveAccountAction,
  archiveCardAction,
  archivePaymentMethodAction,
  changeCardConfigAction,
  createAccountAction,
  createCardAction,
  createPaymentMethodAction,
  savePreferencesAction,
  updateAccountAction,
  updateCardAction,
} from "../../actions";
import { Button, Field, Segmented, Select, TextInput, Toggle } from "../../_ui/controls";
import { Badge, ConfirmDialog, useAction } from "../../_ui/feedback";
import { usePrivacy } from "../../_ui/privacy";
import { Section } from "../../_ui/Section";
import { useToast } from "../../_ui/Toast";
import type { CommonTexts } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";

export type AccountType = "bank" | "joint" | "cash" | "savings" | "cibus" | "other";
const ACCOUNT_TYPES: AccountType[] = ["bank", "savings", "cash", "cibus", "joint", "other"];

export interface AccountItem {
  id: string;
  name: string;
  type: AccountType;
  institution: string | null;
  numberLast4: string | null;
  liquid: boolean;
  archived: boolean;
}

export interface CardItem {
  id: string;
  accountId: string;
  name: string;
  last4: string;
  archived: boolean;
  versions: { effectiveMonth: string; debitType: "immediate" | "deferred"; debitDay: number | null }[];
}

export interface MethodItem {
  id: string;
  name: string;
  accountId: string;
  archived: boolean;
}

export interface AccountsTexts {
  sub: string;
  newAccount: string;
  newCard: string;
  security: string;
  showArchived: string;
  accounts: { title: string; summary: string; account: string; type: string; number: string; liquid: string; included: string; no: string; empty: string };
  cards: { title: string; summary: string; card: string; account: string; debit: string; empty: string; note: string; since: string };
  methods: { title: string; summary: string; method: string; type: string; source: string; debit: string; note: string; add: string; makeDefault: string; kinds: { card: string; cash: string; cibus: string; other: string } };
  defaults: { title: string; payment: string; paymentHelp: string; account: string; accountHelp: string; noAccount: string; saved: string };
  cash: string;
  cibus: string;
  immediate: string;
  deferredOn: string;
  defaultBadge: string;
  archivedBadge: string;
  archivedFemBadge: string;
  types: Record<AccountType, string>;
  accountDialog: {
    newTitle: string;
    editTitle: string;
    name: string;
    namePlaceholder: string;
    nameRequired: string;
    institution: string;
    type: string;
    number: string;
    numberPlaceholder: string;
    numberInvalid: string;
    liquid: string;
    txUnchanged: string;
    unchanged: string;
    liquidity: string;
    liquidityIncluded: string;
    liquidityExcluded: string;
    create: string;
    created: string;
    saved: string;
  };
  cardDialog: {
    newTitle: string;
    editTitle: string;
    name: string;
    namePlaceholder: string;
    nameRequired: string;
    last4: string;
    last4Invalid: string;
    account: string;
    debit: string;
    deferred: string;
    immediate: string;
    day: string;
    dayInvalid: string;
    dayHelp: string;
    from: string;
    current: string;
    next: string;
    custom: string;
    month: string;
    monthInvalid: string;
    editNote: string;
    retroactive: string;
    create: string;
    created: string;
    saved: string;
  };
  methodDialog: { title: string; name: string; namePlaceholder: string; nameRequired: string; fullNumber: string; exists: string; account: string; note: string; created: string };
  archiveAccount: { title: string; tx: string; txValue: string; cards: string; cardsValue: string; note: string; done: string; reactivated: string };
  archiveCard: { title: string; tx: string; txValue: string; defaultRow: string; defaultValue: string; entry: string; entryValue: string; done: string; reactivated: string };
  methodArchived: string;
  methodReactivated: string;
}

const current = (c: CardItem) => c.versions.at(-1);

type AccountForm = { name: string; institution: string; type: AccountType; number: string; liquid: boolean };
type CardForm = { name: string; last4: string; accountId: string; debitType: "immediate" | "deferred"; day: string; from: "current" | "next" | "custom"; month: string };
type Dialog =
  | { k: "account"; id: string | null; f: AccountForm; tried: boolean }
  | { k: "card"; id: string | null; f: CardForm; tried: boolean }
  | { k: "method"; f: { name: string; accountId: string }; tried: boolean }
  | { k: "archAccount"; id: string }
  | { k: "archCard"; id: string };

export function AccountsView({
  accounts,
  cards,
  methods,
  defaults,
  t,
  c,
  nav,
  kinds,
}: {
  accounts: AccountItem[];
  cards: CardItem[];
  methods: MethodItem[];
  defaults: { payment: string; accountId: string | null };
  t: AccountsTexts;
  c: CommonTexts;
  nav: SettingsNavTexts;
  kinds: Record<ChangeKind, ChangeKindTexts>;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const [dlg, setDlg] = useState<Dialog | null>(null);
  const [def, setDef] = useState(defaults);
  const { pending, error, setError, start } = useAction();
  const toast = useToast();
  const { locale } = usePrivacy();
  const ic = "ex-ic ex-ic--sm";
  const accountOf = new Map(accounts.map((a) => [a.id, a]));
  const activeAccounts = accounts.filter((a) => !a.archived);
  const shownAccounts = accounts.filter((a) => showArchived || !a.archived);
  const shownCards = cards.filter((x) => showArchived || !x.archived);
  const shownMethods = methods.filter((m) => showArchived || !m.archived);
  const debitLabel = (v: CardItem["versions"][number] | undefined) => (!v || v.debitType === "immediate" ? t.immediate : plural(t.deferredOn, { day: v.debitDay ?? "" }, locale));

  const payments = [
    { key: "cash", label: t.cash },
    ...cards.filter((x) => !x.archived).map((x) => ({ key: `card:${x.id}`, label: `${x.name} ••${x.last4}` })),
    { key: "cibus", label: t.cibus },
    ...methods.filter((m) => !m.archived).map((m) => ({ key: `pm:${m.id}`, label: m.name })),
  ];
  const paymentLabel = payments.find((p) => p.key === def.payment)?.label ?? t.cash;

  function setDefault(patch: Partial<typeof def>) {
    const next = { ...def, ...patch };
    setDef(next);
    start(async () => {
      const r = await savePreferencesAction({ transactionDefaults: patch });
      toast(r.ok ? t.defaults.saved : c.errors[r.error]);
    });
  }

  function toggleArchive(kind: "account" | "card" | "method", id: string, archived: boolean, done: string) {
    start(async () => {
      const r =
        kind === "account" ? await archiveAccountAction(id, archived) : kind === "card" ? await archiveCardAction(id, archived) : await archivePaymentMethodAction(id, archived);
      if (!r.ok) {
        if (dlg) setError(c.errors[r.error]);
        else toast(c.errors[r.error]);
        return;
      }
      toast(done);
      setDlg(null);
      if (archived && kind === "card" && def.payment === `card:${id}`) setDef({ ...def, payment: "cash" });
      if (archived && kind === "method" && def.payment === `pm:${id}`) setDef({ ...def, payment: "cash" });
      if (archived && kind === "account" && def.accountId === id) setDef({ ...def, accountId: null });
    });
  }

  function openAccount(a: AccountItem | null) {
    setError(null);
    setDlg({
      k: "account",
      id: a?.id ?? null,
      tried: false,
      f: { name: a?.name ?? "", institution: a?.institution ?? "", type: a?.type ?? "bank", number: a?.numberLast4 ?? "", liquid: a?.liquid ?? true },
    });
  }
  function openCard(x: CardItem | null) {
    setError(null);
    const v = x ? current(x) : undefined;
    setDlg({
      k: "card",
      id: x?.id ?? null,
      tried: false,
      f: {
        name: x?.name ?? "",
        last4: x?.last4 ?? "",
        accountId: x?.accountId ?? activeAccounts.find((a) => a.type !== "cash")?.id ?? "",
        debitType: v?.debitType ?? "deferred",
        day: String(v?.debitDay ?? 10),
        from: "current",
        month: "",
      },
    });
  }

  // ── account dialog ──
  let dialog: React.ReactNode = null;
  if (dlg?.k === "account") {
    const T = t.accountDialog;
    const f = dlg.f;
    const errs = { name: !f.name.trim() ? T.nameRequired : null, number: f.number && !/^\d{4}$/.test(f.number) ? T.numberInvalid : null };
    const set = (p: Partial<AccountForm>) => setDlg({ ...dlg, f: { ...f, ...p } });
    dialog = (
      <ConfirmDialog
        isOpen
        onClose={() => setDlg(null)}
        title={dlg.id ? T.editTitle : T.newTitle}
        cancelLabel={c.cancel}
        confirmLabel={dlg.id ? c.save : T.create}
        error={error}
        onConfirm={async () => {
          setDlg({ ...dlg, tried: true });
          if (errs.name || errs.number) return;
          const input = { name: f.name.trim(), institution: f.institution.trim() || null, type: f.type, numberLast4: f.number || null, liquid: f.liquid };
          const r = dlg.id ? await updateAccountAction(dlg.id, input) : await createAccountAction(input);
          if (!r.ok) return setError(c.errors[r.error]);
          toast(dlg.id ? T.saved : plural(T.created, { name: input.name }, locale));
          setDlg(null);
        }}
      >
        <div className="cm-form">
          <Field label={T.name} error={dlg.tried ? errs.name : null}>
            <TextInput value={f.name} onChange={(v) => set({ name: v })} placeholder={T.namePlaceholder} maxLength={60} invalid={dlg.tried && !!errs.name} autoFocus />
          </Field>
          <Field label={T.institution} optional={c.optional}>
            <TextInput value={f.institution} onChange={(v) => set({ institution: v })} maxLength={60} />
          </Field>
          <Field label={T.type}>
            <Select
              aria-label={T.type}
              value={f.type}
              onChange={(v) => set({ type: v as AccountType, liquid: dlg.id ? f.liquid : v !== "savings" })}
              options={ACCOUNT_TYPES.map((k) => ({ key: k, label: t.types[k] }))}
            />
          </Field>
          <Field label={T.number} optional={c.optional} error={dlg.tried ? errs.number : null}>
            <TextInput value={f.number} onChange={(v) => set({ number: v.replace(/\D/g, "").slice(0, 4) })} placeholder={T.numberPlaceholder} inputMode="numeric" dir="ltr" maxLength={4} invalid={dlg.tried && !!errs.number} />
          </Field>
          <div className="cm-wide">
            <Toggle checked={f.liquid} onChange={(v) => set({ liquid: v })}>
              {T.liquid}
            </Toggle>
          </div>
        </div>
        <div className="ex-impact">
          <div className="ex-impact__row">
            <ReceiptText className={ic} aria-hidden />
            <span>{T.txUnchanged}</span>
            <b>{T.unchanged}</b>
          </div>
          <div className="ex-impact__row">
            <Wallet className={ic} aria-hidden />
            <span>{T.liquidity}</span>
            <b>{f.liquid ? T.liquidityIncluded : T.liquidityExcluded}</b>
          </div>
        </div>
      </ConfirmDialog>
    );
  } else if (dlg?.k === "card") {
    const T = t.cardDialog;
    const f = dlg.f;
    const existing = dlg.id ? cards.find((x) => x.id === dlg.id)! : null;
    const v = existing ? current(existing) : undefined;
    const configChanged = !existing || f.debitType !== v?.debitType || (f.debitType === "deferred" && Number(f.day) !== v?.debitDay);
    const errs = {
      name: !f.name.trim() ? T.nameRequired : null,
      last4: !/^\d{4}$/.test(f.last4) ? T.last4Invalid : null,
      day: f.debitType === "deferred" && !(/^\d+$/.test(f.day) && isDebitDay(+f.day)) ? T.dayInvalid : null,
      month: configChanged && f.from === "custom" && !/^\d{4}-(0[1-9]|1[0-2])$/.test(f.month) ? T.monthInvalid : null,
    };
    const set = (p: Partial<CardForm>) => setDlg({ ...dlg, f: { ...f, ...p } });
    const config = { debitType: f.debitType, debitDay: f.debitType === "deferred" ? Number(f.day) : null };
    const from = f.from === "custom" ? { mode: "custom" as const, month: f.month } : { mode: f.from };
    dialog = (
      <ConfirmDialog
        isOpen
        onClose={() => setDlg(null)}
        title={existing ? T.editTitle : T.newTitle}
        cancelLabel={c.cancel}
        confirmLabel={existing ? c.save : T.create}
        error={error}
        onConfirm={async () => {
          setDlg({ ...dlg, tried: true });
          if (Object.values(errs).some(Boolean)) return;
          if (!existing) {
            const r = await createCardAction({ accountId: f.accountId, name: f.name.trim(), last4: f.last4, config, effectiveFrom: from });
            if (!r.ok) return setError(c.errors[r.error]);
            toast(plural(T.created, { name: f.name.trim() }, locale));
            return setDlg(null);
          }
          const r = await updateCardAction(existing.id, { name: f.name.trim(), last4: f.last4, accountId: f.accountId });
          if (!r.ok) return setError(c.errors[r.error]);
          if (configChanged) {
            const r2 = await changeCardConfigAction(existing.id, config, from);
            if (!r2.ok) return setError(c.errors[r2.error]);
            if (r2.data.affectedPastMonths.length) {
              toast(plural(T.retroactive, { months: r2.data.affectedPastMonths.map((m) => formatMonth(m, locale)).join(", ") }, locale));
              return setDlg(null);
            }
          }
          toast(T.saved);
          setDlg(null);
        }}
      >
        <div className="cm-form">
          <Field label={T.name} error={dlg.tried ? errs.name : null}>
            <TextInput value={f.name} onChange={(x) => set({ name: x })} placeholder={T.namePlaceholder} maxLength={60} invalid={dlg.tried && !!errs.name} autoFocus />
          </Field>
          <Field label={T.last4} error={dlg.tried ? errs.last4 : null}>
            <TextInput value={f.last4} onChange={(x) => set({ last4: x.replace(/\D/g, "").slice(0, 4) })} inputMode="numeric" dir="ltr" maxLength={4} invalid={dlg.tried && !!errs.last4} />
          </Field>
          <Field label={T.account}>
            <Select
              aria-label={T.account}
              value={f.accountId}
              onChange={(x) => set({ accountId: x })}
              options={activeAccounts.filter((a) => a.type !== "cash").map((a) => ({ key: a.id, label: a.name }))}
            />
          </Field>
          <Field label={T.debit}>
            <Segmented
              aria-label={T.debit}
              value={f.debitType}
              onChange={(x) => set({ debitType: x })}
              options={[
                { value: "deferred", label: T.deferred },
                { value: "immediate", label: T.immediate },
              ]}
            />
          </Field>
          {f.debitType === "deferred" ? (
            <Field label={T.day} help={T.dayHelp} error={dlg.tried ? errs.day : null}>
              <div style={{ width: 90 }}>
                <TextInput value={f.day} onChange={(x) => set({ day: x.replace(/\D/g, "").slice(0, 2) })} inputMode="numeric" dir="ltr" invalid={dlg.tried && !!errs.day} aria-label={T.day} />
              </div>
            </Field>
          ) : null}
          {configChanged ? (
            <div className="cm-wide">
              <Field label={T.from} error={dlg.tried ? errs.month : null}>
                <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <Segmented
                    aria-label={T.from}
                    value={f.from}
                    onChange={(x) => set({ from: x })}
                    options={[
                      { value: "current", label: T.current },
                      { value: "next", label: T.next },
                      { value: "custom", label: T.custom },
                    ]}
                  />
                  {f.from === "custom" ? (
                    <div style={{ width: 130 }}>
                      <TextInput value={f.month} onChange={(x) => set({ month: x })} placeholder="2026-01" dir="ltr" aria-label={T.month} invalid={dlg.tried && !!errs.month} />
                    </div>
                  ) : null}
                </div>
              </Field>
            </div>
          ) : null}
        </div>
        {existing ? (
          <div className="ex-alert ex-alert--info ex-alert--inline">
            <Info className="ex-ic" aria-hidden />
            <div className="ex-alert__body">{T.editNote}</div>
          </div>
        ) : null}
      </ConfirmDialog>
    );
  } else if (dlg?.k === "method") {
    const T = t.methodDialog;
    const f = dlg.f;
    const name = f.name.trim();
    const nameErr = !name
      ? T.nameRequired
      : /\d{5,}/.test(name)
        ? T.fullNumber
        : methods.some((m) => !m.archived && m.name.toLowerCase() === name.toLowerCase())
          ? T.exists
          : null;
    dialog = (
      <ConfirmDialog
        isOpen
        onClose={() => setDlg(null)}
        title={T.title}
        cancelLabel={c.cancel}
        confirmLabel={c.add}
        error={error}
        onConfirm={async () => {
          setDlg({ ...dlg, tried: true });
          if (nameErr || !f.accountId) return;
          const r = await createPaymentMethodAction({ name, accountId: f.accountId });
          if (!r.ok) return setError(c.errors[r.error]);
          toast(plural(T.created, { name }, locale));
          setDlg(null);
        }}
      >
        <div className="cm-form">
          <Field label={T.name} error={dlg.tried ? nameErr : null}>
            <TextInput value={f.name} onChange={(x) => setDlg({ ...dlg, f: { ...f, name: x } })} placeholder={T.namePlaceholder} maxLength={60} invalid={dlg.tried && !!nameErr} autoFocus />
          </Field>
          <Field label={T.account}>
            <Select aria-label={T.account} value={f.accountId} onChange={(x) => setDlg({ ...dlg, f: { ...f, accountId: x } })} options={activeAccounts.map((a) => ({ key: a.id, label: a.name }))} />
          </Field>
        </div>
        <div className="ex-subtle" style={{ fontSize: 13 }}>
          {T.note}
        </div>
      </ConfirmDialog>
    );
  } else if (dlg?.k === "archAccount") {
    const a = accountOf.get(dlg.id)!;
    const T = t.archiveAccount;
    const linked = cards.filter((x) => !x.archived && x.accountId === a.id);
    dialog = (
      <ConfirmDialog
        isOpen
        onClose={() => setDlg(null)}
        title={plural(T.title, { name: a.name }, locale)}
        cancelLabel={c.cancel}
        confirmLabel={c.archive}
        confirmDisabled={linked.length > 0 || pending}
        error={error}
        impact={[
          { label: <><ReceiptText className={ic} aria-hidden /> {T.tx}</>, to: T.txValue },
          ...(linked.length ? [{ label: <><CreditCard className={ic} aria-hidden /> {T.cards}</>, note: <Badge tone="danger">{plural(T.cardsValue, { names: linked.map((x) => x.name).join(", ") }, locale)}</Badge> }] : []),
        ]}
        onConfirm={() => toggleArchive("account", a.id, true, plural(T.done, { name: a.name }, locale))}
      >
        <p className="ex-subtle" style={{ fontSize: 13, margin: 0 }}>
          {T.note}
        </p>
      </ConfirmDialog>
    );
  } else if (dlg?.k === "archCard") {
    const x = cards.find((y) => y.id === dlg.id)!;
    const T = t.archiveCard;
    dialog = (
      <ConfirmDialog
        isOpen
        onClose={() => setDlg(null)}
        title={plural(T.title, { name: x.name }, locale)}
        cancelLabel={c.cancel}
        confirmLabel={c.archive}
        error={error}
        impact={[
          { label: <><ReceiptText className={ic} aria-hidden /> {T.tx}</>, to: T.txValue },
          ...(def.payment === `card:${x.id}` ? [{ label: <><Star className={ic} aria-hidden /> {T.defaultRow}</>, note: <Badge tone="warning">{T.defaultValue}</Badge> }] : []),
          { label: <><EyeOff className={ic} aria-hidden /> {T.entry}</>, to: T.entryValue },
        ]}
        onConfirm={() => toggleArchive("card", x.id, true, T.done)}
      />
    );
  }

  const tool = (label: string, icon: React.ReactNode, onClick: () => void) => <Button variant="ghost" size="sm" iconOnly label={label} icon={icon} onClick={onClick} />;
  const restore = (onClick: () => void) => (
    <Button variant="ghost" size="sm" icon={<ArchiveRestore className={ic} />} disabled={pending} onClick={onClick}>
      {c.reactivate}
    </Button>
  );

  return (
    <div>
      <StHead
        page="accounts"
        nav={nav}
        kinds={kinds}
        sub={t.sub}
        actions={
          <>
            <Button variant="secondary" size="sm" icon={<CreditCard className={ic} />} disabled={!activeAccounts.some((a) => a.type !== "cash")} onClick={() => openCard(null)}>
              {t.newCard}
            </Button>
            <Button variant="primary" size="sm" icon={<Plus className={ic} />} onClick={() => openAccount(null)}>
              {t.newAccount}
            </Button>
          </>
        }
      />
      <div className="ex-alert ex-alert--info ex-alert--inline" style={{ marginBottom: 12 }}>
        <ShieldCheck className="ex-ic" aria-hidden />
        <div className="ex-alert__body">{t.security}</div>
      </div>
      <div className="ex-row" style={{ marginBottom: 10 }}>
        <span style={{ flex: 1 }} />
        <Toggle checked={showArchived} onChange={setShowArchived}>
          {t.showArchived}
        </Toggle>
      </div>
      <div className="ex-stack" style={{ gap: "var(--space-3)" }}>
        <Section id="set:a-acc" title={t.accounts.title} icon={Landmark} summary={plural(t.accounts.summary, { n: shownAccounts.length }, locale)} flush>
          <div className="ov-tablewrap">
            <table className="ex-table cm-table">
              <thead>
                <tr>
                  <th>{t.accounts.account}</th>
                  <th>{t.accounts.type}</th>
                  <th>{t.accounts.number}</th>
                  <th>{t.accounts.liquid}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shownAccounts.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="ex-subtle">
                      {t.accounts.empty}
                    </td>
                  </tr>
                ) : (
                  shownAccounts.map((a) => (
                    <tr key={a.id} className={a.archived ? "fn-superseded" : ""} data-account={a.id}>
                      <td>
                        <b style={{ fontWeight: 500 }} dir="auto">
                          {a.name}
                        </b>
                        {a.archived ? (
                          <>
                            {" "}
                            <Badge tone="outline" icon={<Archive className={ic} />}>
                              {t.archivedBadge}
                            </Badge>
                          </>
                        ) : null}
                        <div className="st-meta" dir="auto">
                          {a.institution || "—"}
                        </div>
                      </td>
                      <td>{t.types[a.type]}</td>
                      <td dir="ltr">{a.numberLast4 ? `••${a.numberLast4}` : "—"}</td>
                      <td>{a.liquid ? <Badge tone="success">{t.accounts.included}</Badge> : <span className="ex-subtle">{t.accounts.no}</span>}</td>
                      <td>
                        <div className="ex-row" style={{ gap: 2, justifyContent: "flex-end" }}>
                          {tool(c.edit, <Pencil className={ic} />, () => openAccount(a))}
                          {a.archived
                            ? restore(() => toggleArchive("account", a.id, false, plural(t.archiveAccount.reactivated, { name: a.name }, locale)))
                            : tool(c.archive, <Archive className={ic} />, () => {
                                setError(null);
                                setDlg({ k: "archAccount", id: a.id });
                              })}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Section>

        <Section id="set:a-card" title={t.cards.title} icon={CreditCard} summary={plural(t.cards.summary, { n: shownCards.length }, locale)} flush>
          <div className="ov-tablewrap">
            <table className="ex-table cm-table">
              <thead>
                <tr>
                  <th>{t.cards.card}</th>
                  <th>{t.cards.account}</th>
                  <th>{t.cards.debit}</th>
                  <th />
                  <th />
                </tr>
              </thead>
              <tbody>
                {shownCards.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="ex-subtle">
                      {t.cards.empty}
                    </td>
                  </tr>
                ) : (
                  shownCards.map((x) => {
                    const v = current(x);
                    return (
                      <tr key={x.id} className={x.archived ? "fn-superseded" : ""} data-card={x.id}>
                        <td>
                          <b style={{ fontWeight: 500 }} dir="auto">
                            {x.name}
                          </b>{" "}
                          <span className="ex-subtle" dir="ltr">
                            ••{x.last4}
                          </span>
                          {x.archived ? (
                            <>
                              {" "}
                              <Badge tone="outline" icon={<Archive className={ic} />}>
                                {t.archivedFemBadge}
                              </Badge>
                            </>
                          ) : null}
                        </td>
                        <td dir="auto">{accountOf.get(x.accountId)?.name ?? "—"}</td>
                        <td>
                          {debitLabel(v)}
                          {x.versions.length > 1 && v ? (
                            <div className="st-meta">
                              <History className={ic} aria-hidden /> {plural(t.cards.since, { month: formatMonth(v.effectiveMonth, locale) }, locale)}
                            </div>
                          ) : null}
                        </td>
                        <td>{def.payment === `card:${x.id}` ? <Badge tone="brand" icon={<Star className={ic} />}>{t.defaultBadge}</Badge> : null}</td>
                        <td>
                          <div className="ex-row" style={{ gap: 2, justifyContent: "flex-end" }}>
                            {tool(c.edit, <Pencil className={ic} />, () => openCard(x))}
                            {x.archived
                              ? restore(() => toggleArchive("card", x.id, false, t.archiveCard.reactivated))
                              : tool(c.archive, <Archive className={ic} />, () => {
                                  setError(null);
                                  setDlg({ k: "archCard", id: x.id });
                                })}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <div className="ex-subtle" style={{ padding: "8px 16px 12px", fontSize: 13 }}>
            {t.cards.note}
          </div>
        </Section>

        <Section id="set:a-pay" title={t.methods.title} icon={Wallet} summary={plural(t.methods.summary, { n: payments.length }, locale)} flush>
          <div className="ov-tablewrap">
            <table className="ex-table cm-table">
              <thead>
                <tr>
                  <th>{t.methods.method}</th>
                  <th>{t.methods.type}</th>
                  <th>{t.methods.source}</th>
                  <th>{t.methods.debit}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {[
                  ...shownCards.map((x) => ({
                    key: `card:${x.id}`,
                    name: `${x.name} ••${x.last4}`,
                    icon: CreditCard,
                    kind: t.methods.kinds.card,
                    source: accountOf.get(x.accountId)?.name ?? "—",
                    debit: debitLabel(current(x)),
                    archived: x.archived,
                    archive: null,
                  })),
                  { key: "cash", name: t.cash, icon: Wallet, kind: t.methods.kinds.cash, source: "—", debit: t.immediate, archived: false, archive: null },
                  { key: "cibus", name: t.cibus, icon: Wallet, kind: t.methods.kinds.cibus, source: "—", debit: t.immediate, archived: false, archive: null },
                  ...shownMethods.map((m) => ({
                    key: `pm:${m.id}`,
                    name: m.name,
                    icon: Smartphone,
                    kind: t.methods.kinds.other,
                    source: accountOf.get(m.accountId)?.name ?? "—",
                    debit: t.immediate,
                    archived: m.archived,
                    archive: m,
                  })),
                ].map((p) => (
                  <tr key={p.key} className={p.archived ? "fn-superseded" : ""}>
                    <td>
                      <p.icon className={ic} aria-hidden /> <span dir="auto">{p.name}</span>
                    </td>
                    <td>{p.kind}</td>
                    <td dir="auto">{p.source}</td>
                    <td>{p.debit}</td>
                    <td style={{ textAlign: "end" }}>
                      <div className="ex-row" style={{ gap: 2, justifyContent: "flex-end" }}>
                        {p.archived ? null : def.payment === p.key ? (
                          <Badge tone="brand" icon={<Star className={ic} />}>
                            {t.defaultBadge}
                          </Badge>
                        ) : (
                          <Button variant="ghost" size="sm" disabled={pending} onClick={() => setDefault({ payment: p.key })}>
                            {t.methods.makeDefault}
                          </Button>
                        )}
                        {p.archive
                          ? p.archive.archived
                            ? restore(() => toggleArchive("method", p.archive!.id, false, t.methodReactivated))
                            : tool(c.archive, <Archive className={ic} />, () => toggleArchive("method", p.archive!.id, true, t.methodArchived))
                          : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ex-row" style={{ padding: "8px 16px 12px", gap: 8 }}>
            <span className="ex-subtle" style={{ fontSize: 13 }}>
              {t.methods.note}
            </span>
            <span style={{ flex: 1 }} />
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus className={ic} />}
              disabled={!activeAccounts.length}
              onClick={() => {
                setError(null);
                setDlg({ k: "method", tried: false, f: { name: "", accountId: def.accountId ?? activeAccounts[0]?.id ?? "" } });
              }}
            >
              {t.methods.add}
            </Button>
          </div>
        </Section>

        <Section
          id="set:a-def"
          title={t.defaults.title}
          icon={Star}
          summary={`${paymentLabel} · ${def.accountId ? (accountOf.get(def.accountId)?.name ?? "—") : t.defaults.noAccount}`}
        >
          <div className="st-grid">
            <Field label={t.defaults.payment} help={t.defaults.paymentHelp}>
              <Select aria-label={t.defaults.payment} value={def.payment} onChange={(v) => setDefault({ payment: v })} options={payments} />
            </Field>
            <Field label={t.defaults.account} help={t.defaults.accountHelp}>
              <Select
                aria-label={t.defaults.account}
                value={def.accountId ?? ""}
                onChange={(v) => setDefault({ accountId: v || null })}
                options={[{ key: "", label: t.defaults.noAccount }, ...activeAccounts.map((a) => ({ key: a.id, label: a.name }))]}
              />
            </Field>
          </div>
        </Section>
      </div>
      {dialog}
    </div>
  );
}
