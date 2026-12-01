"use client";

/**
 * Settings › Comptes et cartes: accounts (bank, cash, savings, Cibus…), the
 * cards debited from them (last four digits only) and each card's debit
 * configuration, versioned by effective month (current by default, next,
 * or a chosen month; earlier months keep theirs).
 */

import { Archive, ArchiveRestore, CalendarClock, CreditCard, Pencil, Plus } from "lucide-react";
import { useState } from "react";

import {
  archiveAccountAction,
  archiveCardAction,
  changeCardConfigAction,
  createAccountAction,
  createCardAction,
  updateAccountAction,
  updateCardAction,
} from "../../actions";
import { Button, Checkbox, Field, Segmented, Select, TextInput } from "../../_ui/controls";
import { Alert, Badge, Collapsible, ConfirmDialog, EmptyState, useAction } from "../../_ui/feedback";
import { type CommonTexts, PageHead } from "./common";

type AccountType = "bank" | "joint" | "cash" | "savings" | "cibus" | "other";

export interface AccountItem {
  id: string;
  name: string;
  type: AccountType;
  archived: boolean;
  cards: {
    id: string;
    name: string;
    last4: string | null;
    archived: boolean;
    versions: { effectiveMonth: string; debitType: "immediate" | "deferred"; debitDay: number | null }[];
  }[];
}

export interface AccountsTexts {
  title: string;
  description: string;
  newAccount: string;
  accountName: string;
  accountType: string;
  types: Record<AccountType, string>;
  add: string;
  showArchived: string;
  empty: string;
  emptyHelp: string;
  rename: string;
  cards: string;
  noCards: string;
  addCard: string;
  card: { name: string; last4: string; last4Help: string; debitType: string; immediate: string; deferred: string; debitDay: string; deferredOn: string };
  config: {
    change: string;
    title: string;
    from: string;
    current: string;
    next: string;
    custom: string;
    month: string;
    history: string;
    since: string;
    retroactive: string;
  };
}

type ConfigForm = { debitType: "immediate" | "deferred"; debitDay: string; from: "current" | "next" | "custom"; month: string };

const emptyConfig = (): ConfigForm => ({ debitType: "immediate", debitDay: "", from: "current", month: "" });

export function AccountsView({ items, t, c, today }: { items: AccountItem[]; t: AccountsTexts; c: CommonTexts; today: string }) {
  const [showArchived, setShowArchived] = useState(false);
  const [newAccount, setNewAccount] = useState({ name: "", type: "bank" as AccountType });
  const [rename, setRename] = useState<{ kind: "account" | "card"; id: string; name: string; last4?: string } | null>(null);
  const [cardForm, setCardForm] = useState<({ accountId: string; name: string; last4: string } & ConfigForm) | null>(null);
  const [configFor, setConfigFor] = useState<({ cardId: string } & ConfigForm) | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { pending, error, setError, start } = useAction();

  const visible = items.filter((a) => showArchived || !a.archived);
  const currentVersion = (v: AccountItem["cards"][number]["versions"]) => [...v].filter((x) => x.effectiveMonth <= today.slice(0, 7)).pop() ?? null;
  const describe = (v: { debitType: string; debitDay: number | null } | null) =>
    !v ? "—" : v.debitType === "immediate" ? t.card.immediate : t.card.deferredOn.replace("{day}", String(v.debitDay));
  const effectiveFrom = (f: ConfigForm) => (f.from === "custom" ? { mode: "custom" as const, month: f.month } : { mode: f.from });
  const configOf = (f: ConfigForm) => ({ debitType: f.debitType, debitDay: f.debitType === "deferred" ? Number.parseInt(f.debitDay, 10) || null : null });

  const configFields = (f: ConfigForm, set: (f: ConfigForm) => void) => (
    <>
      <Field label={t.card.debitType}>
        <Segmented
          aria-label={t.card.debitType}
          value={f.debitType}
          onChange={(v) => set({ ...f, debitType: v })}
          options={[
            { value: "immediate", label: t.card.immediate },
            { value: "deferred", label: t.card.deferred },
          ]}
        />
      </Field>
      {f.debitType === "deferred" ? (
        <Field label={t.card.debitDay}>
          <TextInput value={f.debitDay} onChange={(v) => set({ ...f, debitDay: v.replace(/\D/g, "").slice(0, 2) })} inputMode="numeric" dir="ltr" />
        </Field>
      ) : null}
      <Field label={t.config.from}>
        <Segmented
          aria-label={t.config.from}
          value={f.from}
          onChange={(v) => set({ ...f, from: v })}
          options={[
            { value: "current", label: t.config.current },
            { value: "next", label: t.config.next },
            { value: "custom", label: t.config.custom },
          ]}
        />
      </Field>
      {f.from === "custom" ? (
        <Field label={t.config.month}>
          <TextInput value={f.month} onChange={(v) => set({ ...f, month: v })} placeholder="2026-09" dir="ltr" maxLength={7} />
        </Field>
      ) : null}
    </>
  );

  return (
    <div>
      <PageHead title={t.title} description={t.description} kind="reference" t={c} />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="min-w-[200px] flex-1">
          <Field label={t.accountName}>
            <TextInput value={newAccount.name} onChange={(v) => setNewAccount({ ...newAccount, name: v })} maxLength={60} />
          </Field>
        </div>
        <Field label={t.accountType}>
          <Select
            aria-label={t.accountType}
            value={newAccount.type}
            onChange={(v) => setNewAccount({ ...newAccount, type: v as AccountType })}
            options={(Object.keys(t.types) as AccountType[]).map((k) => ({ key: k, label: t.types[k] }))}
          />
        </Field>
        <Button
          variant="primary"
          icon={<Plus className="ex-ic ex-ic--sm" />}
          disabled={pending || !newAccount.name.trim()}
          onClick={() =>
            start(async () => {
              setError(null);
              const r = await createAccountAction(newAccount);
              if (!r.ok) return setError(c.errors[r.error]);
              setNewAccount({ name: "", type: "bank" });
            })
          }
        >
          {t.add}
        </Button>
        <Checkbox checked={showArchived} onChange={setShowArchived}>
          {t.showArchived}
        </Checkbox>
      </div>
      {error && !cardForm && !configFor && !rename ? <Alert severity="danger">{error}</Alert> : null}
      {notice ? <Alert severity="warning">{notice}</Alert> : null}

      {visible.length === 0 ? (
        <EmptyState icon={<CreditCard className="ex-ic ex-ic--lg" />} title={t.empty}>
          {t.emptyHelp}
        </EmptyState>
      ) : (
        <div className="ex-stack">
          {visible.map((a) => (
            <Collapsible
              key={a.id}
              defaultOpen
              title={a.name}
              summary={`${t.types[a.type]} · ${a.cards.filter((x) => !x.archived).length} ${t.cards.toLowerCase()}`}
              end={a.archived ? <Badge tone="outline">{c.archived}</Badge> : null}
            >
              <div className="ex-stack">
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="sm" icon={<Pencil className="ex-ic ex-ic--sm" />} onClick={() => setRename({ kind: "account", id: a.id, name: a.name })}>
                    {t.rename}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={a.archived ? <ArchiveRestore className="ex-ic ex-ic--sm" /> : <Archive className="ex-ic ex-ic--sm" />}
                    onClick={() => start(async () => void (await archiveAccountAction(a.id, !a.archived)))}
                  >
                    {a.archived ? c.unarchive : c.archive}
                  </Button>
                </div>
                <div className="title-sm">{t.cards}</div>
                {a.cards.filter((x) => showArchived || !x.archived).length === 0 ? <p className="ex-help">{t.noCards}</p> : null}
                <ul>
                  {a.cards
                    .filter((x) => showArchived || !x.archived)
                    .map((card) => (
                      <li key={card.id} className="border-b border-[var(--border)] py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <CreditCard className="ex-ic ex-ic--sm" aria-hidden />
                          <span className="flex-1">
                            {card.name}
                            {card.last4 ? <span className="mono-sm ex-ltr ex-subtle"> ••{card.last4}</span> : null}
                            <span className="ex-subtle body-sm"> · {describe(currentVersion(card.versions))}</span>
                          </span>
                          {card.archived ? <Badge tone="outline">{c.archived}</Badge> : null}
                          <Button variant="ghost" size="sm" iconOnly label={t.rename} icon={<Pencil className="ex-ic ex-ic--sm" />} onClick={() => setRename({ kind: "card", id: card.id, name: card.name, last4: card.last4 ?? "" })} />
                          <Button variant="ghost" size="sm" iconOnly label={t.config.change} icon={<CalendarClock className="ex-ic ex-ic--sm" />} onClick={() => setConfigFor({ cardId: card.id, ...emptyConfig() })} />
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            label={card.archived ? c.unarchive : c.archive}
                            icon={card.archived ? <ArchiveRestore className="ex-ic ex-ic--sm" /> : <Archive className="ex-ic ex-ic--sm" />}
                            onClick={() => start(async () => void (await archiveCardAction(card.id, !card.archived)))}
                          />
                        </div>
                        {card.versions.length > 1 ? (
                          <div className="caption ex-subtle mt-1">
                            {t.config.history}:{" "}
                            {card.versions.map((v) => `${t.config.since.replace("{month}", v.effectiveMonth)} — ${describe(v)}`).join(" · ")}
                          </div>
                        ) : null}
                      </li>
                    ))}
                </ul>
                <div>
                  <Button variant="secondary" size="sm" icon={<Plus className="ex-ic ex-ic--sm" />} onClick={() => setCardForm({ accountId: a.id, name: "", last4: "", ...emptyConfig() })}>
                    {t.addCard}
                  </Button>
                </div>
              </div>
            </Collapsible>
          ))}
        </div>
      )}

      <ConfirmDialog
        isOpen={!!cardForm}
        onClose={() => setCardForm(null)}
        title={t.addCard}
        cancelLabel={c.cancel}
        confirmLabel={c.save}
        confirmDisabled={!cardForm?.name.trim()}
        error={error}
        onConfirm={async () => {
          if (!cardForm) return;
          const r = await createCardAction({
            accountId: cardForm.accountId,
            name: cardForm.name,
            last4: cardForm.last4 || null,
            config: configOf(cardForm),
            effectiveFrom: effectiveFrom(cardForm),
          });
          if (!r.ok) return setError(c.errors[r.error]);
          setCardForm(null);
        }}
      >
        {cardForm ? (
          <div className="ex-stack">
            <Field label={t.card.name}>
              <TextInput value={cardForm.name} onChange={(v) => setCardForm({ ...cardForm, name: v })} maxLength={60} autoFocus />
            </Field>
            <Field label={t.card.last4} optional={c.optional} help={t.card.last4Help}>
              <TextInput value={cardForm.last4} onChange={(v) => setCardForm({ ...cardForm, last4: v.replace(/\D/g, "").slice(0, 4) })} inputMode="numeric" dir="ltr" />
            </Field>
            {configFields(cardForm, (f) => setCardForm({ ...cardForm, ...f }))}
          </div>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={!!configFor}
        onClose={() => setConfigFor(null)}
        title={t.config.title}
        cancelLabel={c.cancel}
        confirmLabel={c.save}
        error={error}
        onConfirm={async () => {
          if (!configFor) return;
          const r = await changeCardConfigAction(configFor.cardId, configOf(configFor), effectiveFrom(configFor));
          if (!r.ok) return setError(c.errors[r.error]);
          setNotice(r.data.affectedPastMonths.length > 0 ? t.config.retroactive.replace("{months}", r.data.affectedPastMonths.join(", ")) : null);
          setConfigFor(null);
        }}
      >
        {configFor ? <div className="ex-stack">{configFields(configFor, (f) => setConfigFor({ ...configFor, ...f }))}</div> : null}
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={!!rename}
        onClose={() => setRename(null)}
        title={t.rename}
        cancelLabel={c.cancel}
        confirmLabel={c.save}
        confirmDisabled={!rename?.name.trim()}
        error={error}
        onConfirm={async () => {
          if (!rename) return;
          const r =
            rename.kind === "account"
              ? await updateAccountAction(rename.id, { name: rename.name })
              : await updateCardAction(rename.id, { name: rename.name, last4: rename.last4 || null });
          if (!r.ok) return setError(c.errors[r.error]);
          setRename(null);
        }}
      >
        {rename ? (
          <div className="ex-stack">
            <Field label={rename.kind === "account" ? t.accountName : t.card.name}>
              <TextInput value={rename.name} onChange={(v) => setRename({ ...rename, name: v })} maxLength={60} autoFocus />
            </Field>
            {rename.kind === "card" ? (
              <Field label={t.card.last4} optional={c.optional}>
                <TextInput value={rename.last4 ?? ""} onChange={(v) => setRename({ ...rename, last4: v.replace(/\D/g, "").slice(0, 4) })} inputMode="numeric" dir="ltr" />
              </Field>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
