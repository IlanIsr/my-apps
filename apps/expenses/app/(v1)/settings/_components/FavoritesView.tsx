"use client";

/**
 * Settings › Automatisation › Favoris de saisie (SET-12, TX-13; design
 * `SPAGES.favorites`): the same ordered list as quick add. Create, edit,
 * duplicate, reorder, delete; a preview shows what the prefilled form will
 * hold (amount empty unless kept; today's date; never a receipt, a
 * reconciliation or the original date). Using a favourite always opens the
 * form to confirm.
 */

import { ArrowDown, ArrowUp, Copy, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { useState } from "react";

import { type EntryKind, ENTRY_KINDS, type FavoriteTemplate, draftFromFavorite } from "@/domain/entry";
import { parseShekels } from "@/domain/money";

import { createFavoriteAction, deleteFavoriteAction, duplicateFavoriteAction, reorderFavoritesAction, updateFavoriteAction } from "../../transactions/actions";
import { openQuickAdd, type QuickAddTexts } from "../../transactions/_components/QuickAdd";
import { Button, Checkbox, Chips, Field, Select, TextInput } from "../../_ui/controls";
import { Badge, ConfirmDialog } from "../../_ui/feedback";
import { Amount, type FigureTexts } from "../../_ui/privacy";
import { Section } from "../../_ui/Section";
import { useToast } from "../../_ui/Toast";
import type { CommonTexts } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";
import { useAppRouter } from "../../_ui/navigation";

export interface FavoritesTexts {
  sub: string;
  newFavorite: string;
  empty: string;
  name: string;
  type: string;
  kept: string;
  use: string;
  moveUp: string;
  moveDown: string;
  copy: string;
  amountEmpty: string;
  preview: {
    title: string;
    amount: string;
    date: string;
    today: string;
    merchant: string;
    category: string;
    payment: string;
    history: string;
    never: string;
    toEnter: string;
    toChoose: string;
    fromFavorite: string;
    byDefault: string;
    note: string;
    /** UI-028: the other retained fields, and the recalculated debit date (UI-031). */
    store: string;
    counterparty: string;
    accounts: string;
    nature: string;
    recurring: string;
    yes: string;
    noteField: string;
    debit: string;
    debitRecalculated: string;
  };
  dialog: { newTitle: string; editTitle: string; amount: string; amountHelp: string; category: string; merchant: string; payment: string; defaultPayment: string; none: string; recurring: string; note: string };
  deleteDialog: { title: string; body: string; confirm: string };
  created: string;
  saved: string;
  deleted: string;
}

interface Opts {
  today: string;
  defaultPayment: string;
  categories: { id: string; label: string }[];
  merchants: { id: string; name: string }[];
  payments: { value: string; label: string }[];
}

type Fav = { id: string; name: string; template: FavoriteTemplate };
const ic = "ex-ic ex-ic--sm";

export function FavoritesView({ favorites, opts, t, q, c, nav, kinds }: { favorites: Fav[]; opts: Opts & { stores?: { id: string; name: string }[]; accounts?: { id: string; name: string }[] }; t: FavoritesTexts; q: QuickAddTexts; c: CommonTexts & { figures: FigureTexts }; nav: SettingsNavTexts; kinds: Record<ChangeKind, ChangeKindTexts> }) {
  const router = useAppRouter();
  const toast = useToast();
  const [sel, setSel] = useState<string | null>(favorites[0]?.id ?? null);
  const [edit, setEdit] = useState<{ id: string | null; name: string; template: FavoriteTemplate } | null>(null);
  const [del, setDel] = useState<Fav | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cat = (id: string | null) => opts.categories.find((x) => x.id === id)?.label ?? null;
  const merchant = (id: string | null) => opts.merchants.find((x) => x.id === id)?.name ?? null;
  const pay = (p: string | null) => opts.payments.find((x) => x.value === p)?.label ?? null;
  const after = (msg: string) => {
    toast(msg);
    router.refresh();
  };

  // UI-027: a retained amount through the shared money format (and privacy), never the raw typed text
  const kept = (a: string | null) => (a ? parseShekels(a) : null);
  const money = (a: string | null) => {
    const v = kept(a);
    return v === null ? null : <Amount value={v} t={c.figures} />;
  };
  const summary = (f: FavoriteTemplate) => (
    <>
      {money(f.amount) ?? t.amountEmpty}
      {[merchant(f.merchantId), cat(f.categoryId), pay(f.payment)].filter(Boolean).map((x) => ` · ${x}`)}
    </>
  );
  const store = (id: string | null) => opts.stores?.find((x) => x.id === id)?.name ?? null;
  const account = (id: string | null) => opts.accounts?.find((x) => x.id === id)?.name ?? null;


  const blank: FavoriteTemplate = { kind: "expense", amount: null, categoryId: null, merchantId: null, storeId: null, payment: null, accountId: null, toAccountId: null, counterparty: null, fixedVariable: null, recurring: false, note: null };
  const shown = favorites.find((f) => f.id === sel) ?? favorites[0];

  async function move(i: number, d: -1 | 1) {
    const ids = favorites.map((f) => f.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    const r = await reorderFavoritesAction(ids);
    if (r.ok) router.refresh();
    else toast(c.errors[r.error]);
  }

  // (wraps on a phone: the label above, the value and its source below — geometry audit)
  const previewRow = (label: string, value: React.ReactNode, src: "fav" | "def" | null) => (
    <div className="ex-row" style={{ gap: "4px 10px", padding: "6px 0", borderBottom: "1px solid var(--border)", flexWrap: "wrap" }}>
      <span style={{ flex: "0 1 170px", minWidth: 0 }} className="ex-subtle">
        {label}
      </span>
      <span style={{ flex: "1 1 140px", minWidth: 0, overflowWrap: "anywhere" }}>{value}</span>
      {src ? <Badge tone={src === "fav" ? "brand" : "neutral"}>{src === "fav" ? t.preview.fromFavorite : t.preview.byDefault}</Badge> : null}
    </div>
  );

  return (
    <div>
      <StHead
        page="favorites"
        nav={nav}
        kinds={kinds}
        sub={t.sub}
        actions={
          <Button variant="primary" size="sm" icon={<Plus className={ic} />} onClick={() => setEdit({ id: null, name: "", template: blank })}>
            {t.newFavorite}
          </Button>
        }
      />
      <div className="ex-stack" style={{ gap: "var(--space-3)" }}>
        <div className="ex-card" style={{ overflow: "hidden" }}>
          <div className="ov-tablewrap">
            <table className="ex-table cm-table">
              <thead>
                <tr>
                  <th>{t.name}</th>
                  <th>{t.type}</th>
                  <th>{t.kept}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {favorites.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="ex-subtle">
                      {t.empty}
                    </td>
                  </tr>
                ) : (
                  favorites.map((f, i) => (
                    <tr key={f.id} data-favorite={f.id}>
                      <td>
                        <Star className={`${ic} ov-pin`} aria-hidden /> <b style={{ fontWeight: 500 }}>{f.name}</b>
                      </td>
                      <td>{q.kinds[f.template.kind].label}</td>
                      <td className="ex-subtle" style={{ fontSize: 13 }}>
                        {summary(f.template)}
                      </td>
                      <td>
                        <div className="ex-row" style={{ gap: 2, justifyContent: "flex-end" }}>
                          <Button variant="secondary" size="sm" onClick={() => openQuickAdd({ draft: draftFromFavorite(f.template, opts.today, opts.defaultPayment), favoriteName: f.name })}>
                            {t.use}
                          </Button>
                          <Button variant="ghost" size="sm" iconOnly label={t.moveUp} icon={<ArrowUp className={ic} />} disabled={i === 0} onClick={() => void move(i, -1)} />
                          <Button variant="ghost" size="sm" iconOnly label={t.moveDown} icon={<ArrowDown className={ic} />} disabled={i === favorites.length - 1} onClick={() => void move(i, 1)} />
                          <Button variant="ghost" size="sm" iconOnly label={c.edit} icon={<Pencil className={ic} />} onClick={() => setEdit({ id: f.id, name: f.name, template: f.template })} />
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            label={t.copy}
                            icon={<Copy className={ic} />}
                            onClick={async () => {
                              const r = await duplicateFavoriteAction(f.id, t.copy.toLowerCase());
                              if (r.ok) after(t.created.replace("{name}", r.data.name));
                              else toast(c.errors[r.error]);
                            }}
                          />
                          <Button variant="ghost" size="sm" iconOnly label={t.deleteDialog.confirm} icon={<Trash2 className={ic} />} onClick={() => setDel(f)} />
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {shown ? (
          <Section id="set:fv-prev" title={t.preview.title} icon={Star} summary={shown.name}>
            <div className="ex-stack">
              {/* UI-015: the favourite shown is one choice among several — the shared chips (mark + accent) */}
              <Chips aria-label={t.preview.title} value={shown.id} onChange={setSel} options={favorites.map((f) => ({ value: f.id, label: f.name }))} />
              {/* UI-028: every retained field, told apart from the dynamic defaults; nothing suggests a field not kept is copied */}
              <div className="st-preview" data-testid="favorite-preview">
                {previewRow(t.type, q.kinds[shown.template.kind].label, "fav")}
                {previewRow(t.preview.amount, money(shown.template.amount) ?? <span className="ex-subtle">{t.preview.toEnter}</span>, kept(shown.template.amount) !== null ? "fav" : null)}
                {previewRow(t.preview.date, t.preview.today, "def")}
                {previewRow(t.preview.merchant, merchant(shown.template.merchantId) ?? <span className="ex-subtle">{t.preview.toEnter}</span>, shown.template.merchantId ? "fav" : null)}
                {shown.template.storeId ? previewRow(t.preview.store, store(shown.template.storeId) ?? "—", "fav") : null}
                {previewRow(t.preview.category, cat(shown.template.categoryId) ?? <span className="ex-subtle">{t.preview.toChoose}</span>, shown.template.categoryId ? "fav" : null)}
                {shown.template.counterparty ? previewRow(t.preview.counterparty, <bdi dir="auto">{shown.template.counterparty}</bdi>, "fav") : null}
                {shown.template.accountId || shown.template.toAccountId
                  ? previewRow(t.preview.accounts, [account(shown.template.accountId), account(shown.template.toAccountId)].filter(Boolean).join(" → ") || "—", "fav")
                  : null}
                {previewRow(t.preview.payment, pay(shown.template.payment ?? opts.defaultPayment) ?? "—", shown.template.payment ? "fav" : "def")}
                {previewRow(t.preview.debit, <span className="ex-subtle">{t.preview.debitRecalculated}</span>, "def")}
                {shown.template.fixedVariable ? previewRow(t.preview.nature, shown.template.fixedVariable === "fixed" ? q.advanced.fixed : q.advanced.variable, "fav") : null}
                {shown.template.recurring ? previewRow(t.preview.recurring, t.preview.yes, "fav") : null}
                {shown.template.note ? previewRow(t.preview.noteField, <bdi dir="auto">{shown.template.note}</bdi>, "fav") : null}
                {previewRow(t.preview.history, <span className="ex-subtle">{t.preview.never}</span>, null)}
              </div>
              <div className="ex-row">
                <span className="ex-subtle" style={{ fontSize: 12, flex: 1 }}>
                  {t.preview.note}
                </span>
                <Button variant="secondary" size="sm" onClick={() => openQuickAdd({ draft: draftFromFavorite(shown.template, opts.today, opts.defaultPayment), favoriteName: shown.name })}>
                  {t.use}
                </Button>
              </div>
            </div>
          </Section>
        ) : null}
      </div>

      {edit ? (
        <ConfirmDialog
          isOpen
          onClose={() => setEdit(null)}
          title={edit.id ? t.dialog.editTitle : t.dialog.newTitle}
          cancelLabel={c.cancel}
          confirmLabel={edit.id ? c.save : c.create}
          confirmDisabled={!edit.name.trim()}
          error={error}
          onConfirm={async () => {
            const r = edit.id ? await updateFavoriteAction(edit.id, { name: edit.name, template: edit.template }) : await createFavoriteAction(edit.name, edit.template);
            if (!r.ok) return setError(r.error === "conflict" ? c.errors.conflict : c.errors[r.error]);
            setError(null);
            setEdit(null);
            after(edit.id ? t.saved : t.created.replace("{name}", edit.name));
          }}
        >
          <div className="cm-form">
            <Field label={t.name}>
              <TextInput value={edit.name} onChange={(v) => setEdit({ ...edit, name: v })} maxLength={60} autoFocus />
            </Field>
            <Field label={t.type}>
              <Select
                aria-label={t.type}
                value={edit.template.kind}
                onChange={(v) => setEdit({ ...edit, template: { ...edit.template, kind: v as EntryKind } })}
                options={ENTRY_KINDS.map((k) => ({ key: k, label: q.kinds[k].label }))}
              />
            </Field>
            <Field label={t.dialog.amount} optional={c.optional} help={t.dialog.amountHelp}>
              <TextInput value={edit.template.amount ?? ""} onChange={(v) => setEdit({ ...edit, template: { ...edit.template, amount: v.trim() ? v : null } })} inputMode="decimal" dir="ltr" />
            </Field>
            <Field label={t.dialog.category}>
              <Select
                aria-label={t.dialog.category}
                value={edit.template.categoryId ?? ""}
                onChange={(v) => setEdit({ ...edit, template: { ...edit.template, categoryId: v || null } })}
                options={[{ key: "", label: t.dialog.none }, ...opts.categories.map((x) => ({ key: x.id, label: x.label }))]}
              />
            </Field>
            <Field label={t.dialog.merchant}>
              <Select
                aria-label={t.dialog.merchant}
                value={edit.template.merchantId ?? ""}
                onChange={(v) => setEdit({ ...edit, template: { ...edit.template, merchantId: v || null, storeId: null } })}
                options={[{ key: "", label: t.dialog.none }, ...opts.merchants.map((x) => ({ key: x.id, label: x.name }))]}
              />
            </Field>
            <Field label={t.dialog.payment}>
              <Select
                aria-label={t.dialog.payment}
                value={edit.template.payment ?? ""}
                onChange={(v) => setEdit({ ...edit, template: { ...edit.template, payment: v || null } })}
                options={[{ key: "", label: t.dialog.defaultPayment }, ...opts.payments.map((p) => ({ key: p.value, label: p.label }))]}
              />
            </Field>
            <Field label={t.dialog.note} optional={c.optional}>
              <TextInput value={edit.template.note ?? ""} onChange={(v) => setEdit({ ...edit, template: { ...edit.template, note: v.trim() ? v : null } })} maxLength={300} />
            </Field>
            <div style={{ alignSelf: "end" }}>
              <Checkbox checked={edit.template.recurring} onChange={(v) => setEdit({ ...edit, template: { ...edit.template, recurring: v } })}>
                {t.dialog.recurring}
              </Checkbox>
            </div>
          </div>
        </ConfirmDialog>
      ) : null}

      <ConfirmDialog
        isOpen={!!del}
        onClose={() => setDel(null)}
        title={del ? t.deleteDialog.title.replace("{name}", del.name) : ""}
        description={t.deleteDialog.body}
        cancelLabel={c.cancel}
        confirmLabel={t.deleteDialog.confirm}
        danger
        onConfirm={async () => {
          if (!del) return;
          const r = await deleteFavoriteAction(del.id);
          if (!r.ok) return toast(c.errors[r.error]);
          setDel(null);
          after(t.deleted);
        }}
      />
    </div>
  );
}
