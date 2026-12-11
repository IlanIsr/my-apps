"use client";

/**
 * Settings › Analyses et projections › Vues et analyses enregistrées
 * (SET-15; design `SPAGES.views`): a view saves filters, never data —
 * opening it always shows the current transactions. Relative periods follow
 * today; fixed ones keep their dates. Open, rename / change the period,
 * duplicate, delete. (Custom analyses join this list in Phase 8.)
 */

import { usePrivacy } from "../../_ui/privacy";
import { plural } from "@/domain/format";
import { Copy, Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { activeFilterCount, type RegisterFilters } from "@/domain/register";
import type { ViewRange } from "@/domain/views";

import { deleteListViewAction, duplicateListViewAction, renameListViewAction } from "../../commerce/actions";
import { deleteViewAction, duplicateViewAction, updateViewAction } from "../../transactions/actions";
import { Button, Field, Select, TextInput } from "../../_ui/controls";
import { Badge, ConfirmDialog } from "../../_ui/feedback";
import { useToast } from "../../_ui/Toast";
import type { CommonTexts } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";
import { useAppRouter } from "../../_ui/navigation";

export interface ViewsTexts {
  sub: string;
  name: string;
  kind: string;
  kindTransactions: string;
  period: string;
  relative: string;
  fixed: string;
  filters: string;
  filtersValue: string;
  noFilter: string;
  open: string;
  copy: string;
  empty: string;
  footnote: string;
  ranges: Record<ViewRange, string>;
  editDialog: { title: string; name: string; range: string; fixedHelp: string };
  deleteDialog: { title: string; body: string; confirm: string };
  saved: string;
  deleted: string;
  duplicated: string;
  /** Phase 11 (SET-15 / P7-04): saved views of the Commerce lists. */
  lists: { title: string; kinds: Record<"products" | "receipts", string>; empty: string; rename: string; renamed: string };
}

type View = { id: string; name: string; config: { range: ViewRange; filters: RegisterFilters } & Record<string, unknown> };
const ic = "ex-ic ex-ic--sm";

type ListViewRow = { id: string; scope: "products" | "receipts"; name: string; summary: string };

export function ViewsView({ views, lists = [], t, c, nav, kinds }: { views: View[]; lists?: ListViewRow[]; t: ViewsTexts; c: CommonTexts; nav: SettingsNavTexts; kinds: Record<ChangeKind, ChangeKindTexts> }) {
  const { locale } = usePrivacy();
  const router = useAppRouter();
  const toast = useToast();
  const [edit, setEdit] = useState<{ id: string; name: string; range: ViewRange; config: View["config"] } | null>(null);
  const [del, setDel] = useState<View | null>(null);
  const done = (m: string) => {
    toast(m);
    router.refresh();
  };
  return (
    <div>
      <StHead page="views" nav={nav} kinds={kinds} sub={t.sub} />
      <div className="ex-card" style={{ overflow: "hidden" }}>
        <div className="ov-tablewrap">
          <table className="ex-table cm-table">
            <thead>
              <tr>
                <th>{t.name}</th>
                <th>{t.kind}</th>
                <th>{t.period}</th>
                <th>{t.filters}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {views.length === 0 ? (
                <tr>
                  <td colSpan={5} className="ex-subtle">
                    {t.empty}
                  </td>
                </tr>
              ) : (
                views.map((v) => {
                  const n = activeFilterCount({ ...v.config.filters, from: null, to: null });
                  return (
                    <tr key={v.id} data-view={v.id}>
                      <td>
                        <b style={{ fontWeight: 500 }}>{v.name}</b>
                      </td>
                      <td>{t.kindTransactions}</td>
                      <td>
                        <Badge tone={v.config.range === "fixed" ? "neutral" : "info"}>{v.config.range === "fixed" ? t.fixed : t.relative}</Badge>
                        <div className="st-meta">{v.config.range === "fixed" ? `${v.config.filters.from ?? "…"} → ${v.config.filters.to ?? "…"}` : t.ranges[v.config.range]}</div>
                      </td>
                      <td className="ex-subtle" style={{ fontSize: 13 }}>
                        {n ? plural(t.filtersValue, { n }, locale) : t.noFilter}
                      </td>
                      <td>
                        <div className="ex-row" style={{ gap: 2, justifyContent: "flex-end" }}>
                          <Link className="ex-btn ex-btn--secondary ex-btn--sm" href={`/transactions?view=${v.id}`}>
                            {t.open}
                          </Link>
                          <Button variant="ghost" size="sm" iconOnly label={c.edit} icon={<Pencil className={ic} />} onClick={() => setEdit({ id: v.id, name: v.name, range: v.config.range, config: v.config })} />
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            label={t.copy}
                            icon={<Copy className={ic} />}
                            onClick={async () => {
                              const r = await duplicateViewAction(v.id, t.copy.toLowerCase());
                              if (r.ok) done(plural(t.duplicated, { name: r.data.name }, locale));
                              else toast(c.errors[r.error]);
                            }}
                          />
                          <Button variant="ghost" size="sm" iconOnly label={t.deleteDialog.confirm} icon={<Trash2 className={ic} />} onClick={() => setDel(v)} />
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      <div className="ex-subtle" style={{ fontSize: 12, marginTop: 8 }}>
        {t.footnote}
      </div>

      {edit ? (
        <ConfirmDialog
          isOpen
          onClose={() => setEdit(null)}
          title={t.editDialog.title}
          cancelLabel={c.cancel}
          confirmLabel={c.save}
          confirmDisabled={!edit.name.trim()}
          onConfirm={async () => {
            const r = await updateViewAction(edit.id, { name: edit.name, config: { ...edit.config, range: edit.range } });
            if (!r.ok) return toast(c.errors[r.error]);
            setEdit(null);
            done(t.saved);
          }}
        >
          <div className="ex-stack">
            <Field label={t.editDialog.name}>
              <TextInput value={edit.name} onChange={(v) => setEdit({ ...edit, name: v })} maxLength={60} autoFocus />
            </Field>
            <Field label={t.editDialog.range} help={edit.range === "fixed" ? t.editDialog.fixedHelp : undefined}>
              <Select aria-label={t.editDialog.range} value={edit.range} onChange={(v) => setEdit({ ...edit, range: v as ViewRange })} options={(Object.keys(t.ranges) as ViewRange[]).map((k) => ({ key: k, label: t.ranges[k] }))} />
            </Field>
          </div>
        </ConfirmDialog>
      ) : null}

      <ListViewsSection lists={lists} t={t} c={c} />
      <ConfirmDialog
        isOpen={!!del}
        onClose={() => setDel(null)}
        title={del ? plural(t.deleteDialog.title, { name: del.name }, locale) : ""}
        description={t.deleteDialog.body}
        cancelLabel={c.cancel}
        confirmLabel={t.deleteDialog.confirm}
        danger
        onConfirm={async () => {
          if (!del) return;
          const r = await deleteViewAction(del.id);
          if (!r.ok) return toast(c.errors[r.error]);
          setDel(null);
          done(t.deleted);
        }}
      />
    </div>
  );
}

/** Saved views of the product catalogue and the receipts list: open, rename, duplicate, delete. */
function ListViewsSection({ lists, t, c }: { lists: ListViewRow[]; t: ViewsTexts; c: CommonTexts }) {
  const { locale } = usePrivacy();
  const router = useAppRouter();
  const toast = useToast();
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<ListViewRow | null>(null);
  const done = (m: string) => {
    toast(m);
    router.refresh();
  };
  return (
    <section className="ex-card" style={{ marginTop: 14, overflow: "hidden" }} data-testid="list-views">
      <div className="ex-card__head">
        <span className="ex-card__title">{t.lists.title}</span>
      </div>
      {lists.length === 0 ? (
        <div className="ex-card__body ex-subtle">{t.lists.empty}</div>
      ) : (
        <div className="ov-tablewrap">
          <table className="ex-table cm-table">
            <thead>
              <tr>
                <th>{t.name}</th>
                <th>{t.kind}</th>
                <th>{t.filters}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lists.map((v) => (
                <tr key={v.id} data-list-view={v.id}>
                  <td>
                    <b style={{ fontWeight: 500 }}>{v.name}</b>
                  </td>
                  <td>{t.lists.kinds[v.scope]}</td>
                  <td className="ex-subtle">{v.summary || t.noFilter}</td>
                  <td>
                    <div className="ex-row" style={{ gap: 4, justifyContent: "flex-end" }}>
                      <Link className="ex-btn ex-btn--secondary ex-btn--sm" href={v.scope === "products" ? `/commerce/products?saved=${v.id}` : `/commerce/stores?view=receipts&saved=${v.id}`}>
                        {t.open}
                      </Link>
                      <Button variant="ghost" size="sm" onClick={() => setRenaming({ id: v.id, name: v.name })}>
                        {t.lists.rename}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={async () => {
                          const r = await duplicateListViewAction(v.id, t.copy.toLowerCase());
                          if (r.ok) done(plural(t.duplicated, { name: r.data.name }, locale));
                          else toast(c.errors[r.error]);
                        }}
                      >
                        {t.copy}
                      </Button>
                      <Button variant="ghost" size="sm" iconOnly label={t.deleteDialog.confirm} icon={<Trash2 className={ic} />} onClick={() => setRemoving(v)} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfirmDialog
        isOpen={!!renaming}
        onClose={() => setRenaming(null)}
        title={t.lists.rename}
        cancelLabel={c.cancel}
        confirmLabel={t.lists.rename}
        confirmDisabled={!renaming?.name.trim()}
        onConfirm={async () => {
          if (!renaming) return;
          const r = await renameListViewAction(renaming.id, renaming.name);
          if (!r.ok) return toast(c.errors[r.error]);
          setRenaming(null);
          done(t.lists.renamed);
        }}
      >
        <Field label={t.editDialog.name}>
          <TextInput value={renaming?.name ?? ""} onChange={(name) => setRenaming((x) => (x ? { ...x, name } : x))} maxLength={60} />
        </Field>
      </ConfirmDialog>
      <ConfirmDialog
        isOpen={!!removing}
        onClose={() => setRemoving(null)}
        title={removing ? plural(t.deleteDialog.title, { name: removing.name }, locale) : ""}
        description={t.deleteDialog.body}
        cancelLabel={c.cancel}
        confirmLabel={t.deleteDialog.confirm}
        danger
        onConfirm={async () => {
          if (!removing) return;
          const r = await deleteListViewAction(removing.id);
          if (!r.ok) return toast(c.errors[r.error]);
          setRemoving(null);
          done(t.deleted);
        }}
      />
    </section>
  );
}

