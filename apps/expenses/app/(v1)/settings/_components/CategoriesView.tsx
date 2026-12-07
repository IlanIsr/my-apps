"use client";

/**
 * Settings › Catégories et sous-catégories (design SPAGES.cats, set-refs.js):
 * expenses / income, two levels, usage, reorder, edit, add a sub-category,
 * merge (full impact preview + explicit confirmation), archive / reactivate.
 */

import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  CornerDownRight,
  EyeOff,
  History,
  Merge,
  Pencil,
  Plus,
  ReceiptText,
  Repeat,
  Split,
  Store,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { formatMonth, plural } from "@/domain/format";

import { archiveCategoryAction, mergeCategoriesAction, previewCategoryMergeAction, reorderCategoriesAction } from "../../actions";
import { Button, Checkbox, Field, Segmented, Select, TextInput, Toggle } from "../../_ui/controls";
import { Badge, ConfirmDialog, useAction } from "../../_ui/feedback";
import { CategoryIcon } from "../../_ui/icons";
import { Amount, usePrivacy } from "../../_ui/privacy";
import { useToast } from "../../_ui/Toast";
import type { CommonTexts } from "./common";
import { categoryLabel } from "./labels";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type MergeChoicesState, type MergeDecisionTexts, MergeDecisions } from "./MergeDecisions";
import { type ChangeKindTexts, StHead } from "./StHead";

export interface CategoryItem {
  id: string;
  kind: "expense" | "income";
  parentId: string | null;
  defaultKey: string | null;
  name: string | null;
  icon: string;
  position: number;
  fixedVariable: "fixed" | "variable" | null;
  recurringDefault: boolean;
  archived: boolean;
  mergedIntoId: string | null;
  transactions: number;
  total: number;
}

export interface CategoriesTexts {
  newCategory: string;
  addSub: string;
  expenses: string;
  income: string;
  kind: string;
  showArchived: string;
  empty: string;
  footnote: string;
  fixed: string;
  variable: string;
  recurring: string;
  archivedBadge: string;
  mergedInto: string;
  noTransactions: string;
  transactions: string;
  subCount: string;
  moveUp: string;
  moveDown: string;
  reactivate: string;
  reactivateParentFirst: string;
  archiveDialog: { title: string; entry: string; entryHidden: string; entryHiddenSubs: string; tx: string; txKept: string; history: string; unchanged: string; done: string; confirm: string };
  mergeDialog: {
    title: string;
    intro: string;
    /** QA11-03: why a merge was refused, in words. */
    refused: { stale: string; decision: string; rule: string };
    target: string;
    choose: string;
    targetHelpTop: string;
    targetHelpSub: string;
    impact: string;
    element: string;
    count: string;
    effect: string;
    txRow: string;
    moved: string;
    linesRow: string;
    linesShared: string;
    merchantsRow: string;
    /** SET-06: the other references that follow the merge; budgets stay (decision pending). */
    refRows: Record<"receiptLines" | "receipts" | "recurring" | "importRules" | "products" | "envelopes" | "favorites" | "views" | "budgets", string>;
    budgetsNote: string;
    subsRow: string;
    subMoved: string;
    subJoined: string;
    closedRow: string;
    closedNone: string;
    /** SET-06: budget and envelope decisions, closed months. */
    decisions: MergeDecisionTexts;
    reason: string;
    reasonPlaceholder: string;
    check: string;
    confirm: string;
    done: string;
  };
  names: Record<string, string>;
}

export function CategoriesView({
  items,
  t,
  c,
  nav,
  kinds,
}: {
  items: CategoryItem[];
  t: CategoriesTexts;
  c: CommonTexts;
  nav: SettingsNavTexts;
  kinds: Record<ChangeKind, ChangeKindTexts>;
}) {
  const [kind, setKind] = useState<"expense" | "income">("expense");
  const [showArchived, setShowArchived] = useState(false);
  const [archiving, setArchiving] = useState<CategoryItem | null>(null);
  const [merge, setMerge] = useState<{ source: CategoryItem; targetId: string; reason: string; ok: boolean } | null>(null);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewCategoryMergeAction>> | null>(null);
  const [choices, setChoices] = useState<MergeChoicesState>({ budgets: {}, envelopes: {} });
  const { pending, error, setError, start } = useAction();
  const toast = useToast();
  const { locale } = usePrivacy();

  const label = (x: Pick<CategoryItem, "name" | "defaultKey">) => categoryLabel(x, t.names);
  const byId = new Map(items.map((x) => [x.id, x]));
  const live = items.filter((x) => !x.mergedIntoId || showArchived);
  const tops = (k: string) => live.filter((x) => x.kind === k && !x.parentId).sort((a, b) => a.position - b.position);
  const kids = (id: string) => live.filter((x) => x.parentId === id).sort((a, b) => a.position - b.position);
  const visibleTops = tops(kind).filter((x) => showArchived || !x.archived);
  const archivedCount = items.filter((x) => x.kind === kind && x.archived).length;
  const activeCount = (k: string) => items.filter((x) => x.kind === k && !x.parentId && !x.archived).length;
  const path = (x: CategoryItem) => (x.parentId ? `${label(byId.get(x.parentId)!)} › ${label(x)}` : label(x));

  function move(x: CategoryItem, dir: -1 | 1) {
    const siblings = (x.parentId ? kids(x.parentId) : tops(x.kind)).filter((y) => !y.archived);
    const i = siblings.findIndex((y) => y.id === x.id);
    const j = i + dir;
    if (j < 0 || j >= siblings.length) return;
    const ordered = items.filter((y) => !y.mergedIntoId).sort((a, b) => a.position - b.position).map((y) => y.id);
    const a = ordered.indexOf(siblings[i]!.id);
    const b = ordered.indexOf(siblings[j]!.id);
    [ordered[a], ordered[b]] = [ordered[b]!, ordered[a]!];
    start(async () => {
      const r = await reorderCategoriesAction(ordered);
      if (!r.ok) toast(c.errors[r.error]);
    });
  }

  function openMerge(x: CategoryItem) {
    setError(null);
    setPreview(null);
    setChoices({ budgets: {}, envelopes: {} });
    setMerge({ source: x, targetId: "", reason: "", ok: false });
  }
  /** A decision changes the resulting budget and totals: the preview is recomputed with it (nothing is written). */
  function choose(next: MergeChoicesState) {
    if (!merge?.targetId) return;
    setChoices(next);
    start(async () => setPreview(await previewCategoryMergeAction(merge.source.id, merge.targetId, next)));
  }
  function pickTarget(targetId: string) {
    if (!merge) return;
    setMerge({ ...merge, targetId, ok: false });
    setPreview(null);
    setChoices({ budgets: {}, envelopes: {} });
    if (targetId) start(async () => setPreview(await previewCategoryMergeAction(merge.source.id, targetId, {})));
  }

  const row = (x: CategoryItem, i: number, siblings: CategoryItem[]) => {
    const parent = x.parentId ? byId.get(x.parentId) : null;
    const into = x.mergedIntoId ? byId.get(x.mergedIntoId) : null;
    const subs = !x.parentId ? kids(x.id).filter((k) => !k.archived).length : 0;
    return (
      <div key={x.id} className={`st-trow ${x.parentId ? "st-trow--sub" : ""} ${x.archived ? "st-trow--arch" : ""}`} data-cat={x.id}>
        {x.parentId ? (
          <CornerDownRight className="ex-ic ex-ic--sm" aria-hidden />
        ) : (
          <span className="cm-avatar cm-avatar--sm">
            <CategoryIcon name={x.icon} className="ex-ic ex-ic--sm" />
          </span>
        )}
        <div className="st-trow__n">
          <div className="ex-row" style={{ gap: 6, flexWrap: "wrap" }}>
            <b style={{ fontWeight: x.parentId ? 400 : 500 }}>{label(x)}</b>
            {x.archived ? <Badge tone="outline" icon={<Archive className="ex-ic ex-ic--sm" />}>{into ? plural(t.mergedInto, { name: path(into) }, locale) : t.archivedBadge}</Badge> : null}
            {x.fixedVariable ? <Badge tone="neutral">{x.fixedVariable === "fixed" ? t.fixed : t.variable}</Badge> : null}
            {x.recurringDefault ? <Badge tone="info" icon={<Repeat className="ex-ic ex-ic--sm" />}>{t.recurring}</Badge> : null}
          </div>
          <div className="st-meta">
            {x.transactions ? (
              <>
                {plural(t.transactions, { n: x.transactions }, locale)} · <Amount value={x.total} t={c.figures} whole />
              </>
            ) : (
              t.noTransactions
            )}
            {!x.parentId ? ` · ${plural(t.subCount, { n: subs }, locale)}` : null}
          </div>
        </div>
        <div className="st-trow__tools">
          {x.archived ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<ArchiveRestore className="ex-ic ex-ic--sm" />}
              disabled={!!parent?.archived || pending}
              onClick={() =>
                start(async () => {
                  const r = await archiveCategoryAction(x.id, false);
                  toast(r.ok ? c.reactivate : c.errors[r.error]);
                })
              }
            >
              {parent?.archived ? t.reactivateParentFirst : t.reactivate}
            </Button>
          ) : (
            <>
              <Button variant="ghost" size="sm" iconOnly label={t.moveUp} icon={<ArrowUp className="ex-ic ex-ic--sm" />} disabled={i === 0 || pending} onClick={() => move(x, -1)} />
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                label={t.moveDown}
                icon={<ArrowDown className="ex-ic ex-ic--sm" />}
                disabled={i === siblings.length - 1 || pending}
                onClick={() => move(x, 1)}
              />
              <Link className="ex-btn ex-btn--ghost ex-btn--icon ex-btn--sm" href={`/settings/categories/${x.id}`} aria-label={c.edit} title={c.edit}>
                <Pencil className="ex-ic ex-ic--sm" aria-hidden />
              </Link>
              {!x.parentId ? (
                <Link className="ex-btn ex-btn--ghost ex-btn--icon ex-btn--sm" href={`/settings/categories/new?parent=${x.id}`} aria-label={t.addSub} title={t.addSub}>
                  <Plus className="ex-ic ex-ic--sm" aria-hidden />
                </Link>
              ) : null}
              <Button variant="ghost" size="sm" iconOnly label={c.merge} icon={<Merge className="ex-ic ex-ic--sm" />} onClick={() => openMerge(x)} />
              <Button variant="ghost" size="sm" iconOnly label={c.archive} icon={<Archive className="ex-ic ex-ic--sm" />} onClick={() => setArchiving(x)} />
            </>
          )}
        </div>
      </div>
    );
  };

  const src = merge?.source;
  const targets = src
    ? items.filter((y) => y.id !== src.id && !y.archived && !y.mergedIntoId && y.kind === src.kind && !!y.parentId === !!src.parentId)
    : [];
  const pv = preview?.ok ? preview.data : null;
  const mt = t.mergeDialog;

  return (
    <div>
      <StHead
        page="categories"
        nav={nav}
        kinds={kinds}
        actions={
          <Link className="ex-btn ex-btn--primary ex-btn--sm" href={`/settings/categories/new?kind=${kind}`}>
            <Plus className="ex-ic ex-ic--sm" aria-hidden />
            {t.newCategory}
          </Link>
        }
      />
      <div className="ex-row" style={{ gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
        <Segmented
          aria-label={t.kind}
          value={kind}
          onChange={setKind}
          options={[
            { value: "expense", label: `${t.expenses} · ${activeCount("expense")}` },
            { value: "income", label: `${t.income} · ${activeCount("income")}` },
          ]}
        />
        <span style={{ flex: 1 }} />
        <Toggle checked={showArchived} onChange={setShowArchived}>
          {plural(t.showArchived, { n: archivedCount }, locale)}
        </Toggle>
      </div>
      <div className="ex-card st-tree" style={{ overflow: "hidden" }}>
        {visibleTops.length === 0 ? (
          <div className="ex-empty">
            <div className="ex-empty__title">{t.empty}</div>
          </div>
        ) : (
          visibleTops.flatMap((x, i) => {
            const subs = kids(x.id).filter((k) => showArchived || !k.archived);
            return [row(x, i, visibleTops), ...subs.map((k, j) => row(k, j, subs))];
          })
        )}
      </div>
      <div className="ex-subtle" style={{ fontSize: 12, marginTop: 8 }}>
        {t.footnote}
      </div>

      <ConfirmDialog
        isOpen={!!archiving}
        onClose={() => setArchiving(null)}
        title={archiving ? plural(t.archiveDialog.title, { name: path(archiving) }, locale) : ""}
        cancelLabel={c.cancel}
        confirmLabel={t.archiveDialog.confirm}
        impact={
          archiving
            ? [
                {
                  label: (
                    <>
                      <EyeOff className="ex-ic ex-ic--sm" aria-hidden /> {t.archiveDialog.entry}
                    </>
                  ),
                  to: archiving.parentId ? t.archiveDialog.entryHidden : plural(t.archiveDialog.entryHiddenSubs, { n: kids(archiving.id).filter((k) => !k.archived).length }, locale),
                },
                {
                  label: (
                    <>
                      <ReceiptText className="ex-ic ex-ic--sm" aria-hidden /> {t.archiveDialog.tx}
                    </>
                  ),
                  to: plural(t.archiveDialog.txKept, { n: archiving.transactions }, locale),
                },
                {
                  label: (
                    <>
                      <History className="ex-ic ex-ic--sm" aria-hidden /> {t.archiveDialog.history}
                    </>
                  ),
                  to: t.archiveDialog.unchanged,
                },
              ]
            : []
        }
        onConfirm={async () => {
          if (!archiving) return;
          const r = await archiveCategoryAction(archiving.id, true);
          if (!r.ok) return toast(c.errors[r.error]);
          toast(plural(t.archiveDialog.done, { name: label(archiving) }, locale));
          setArchiving(null);
          setShowArchived(true);
        }}
      />

      <ConfirmDialog
        isOpen={!!merge}
        onClose={() => setMerge(null)}
        title={src ? plural(mt.title, { name: path(src) }, locale) : ""}
        cancelLabel={c.cancel}
        confirmLabel={mt.confirm}
        danger
        confirmDisabled={!pv || !merge?.ok || pv.pending.length > 0 || pending}
        size="lg"
        error={error ?? (preview && !preview.ok ? c.errors[preview.error] : null)}
        description={src ? plural(mt.intro, { name: path(src) }, locale) : null}
        onConfirm={async () => {
          if (!merge || !pv) return;
          setError(null);
          const r = await mergeCategoriesAction(merge.source.id, merge.targetId, { token: pv.token }, choices, merge.reason);
          if (!r.ok) {
            // QA11-03: a meaningful reason; a stale preview is recomputed for a new look before confirming again
            if (r.error === "stale") {
              setError(mt.refused.stale);
              return choose(choices);
            }
            return setError(r.error === "invalid" ? (r.detail ? plural(mt.refused.rule, { rule: r.detail }, locale) : mt.refused.decision) : c.errors[r.error]);
          }
          toast(plural(mt.done, { n: pv.transactions }, locale));
          setMerge(null);
        }}
      >
        {merge && src ? (
          <div className="ex-stack">
            <Field label={mt.target} help={src.parentId ? mt.targetHelpSub : mt.targetHelpTop}>
              <Select aria-label={mt.target} value={merge.targetId} onChange={pickTarget} options={[{ key: "", label: mt.choose }, ...targets.map((y) => ({ key: y.id, label: path(y) }))]} />
            </Field>
            {pv ? (
              <>
                <div className="title-sm">{mt.impact}</div>
                <div className="ov-tablewrap">
                  <table className="ex-table cm-table">
                    <thead>
                      <tr>
                        <th />
                        <th>{mt.element}</th>
                        <th className="ex-num">{mt.count}</th>
                        <th>{mt.effect}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>
                          <ReceiptText className="ex-ic ex-ic--sm" aria-hidden />
                        </td>
                        <td>{mt.txRow}</td>
                        <td className="ex-num">{pv.transactions}</td>
                        <td className="ex-subtle" style={{ fontSize: 12 }}>
                          <Amount value={pv.allocatedTotal} t={c.figures} /> {mt.moved} {pv.months.map((m) => formatMonth(m, locale)).join(", ")}
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <Split className="ex-ic ex-ic--sm" aria-hidden />
                        </td>
                        <td>{mt.linesRow}</td>
                        <td className="ex-num">{pv.allocations}</td>
                        <td className="ex-subtle" style={{ fontSize: 12 }}>
                          {pv.sharedTransactions ? plural(mt.linesShared, { n: pv.sharedTransactions }, locale) : ""}
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <Store className="ex-ic ex-ic--sm" aria-hidden />
                        </td>
                        <td>{mt.merchantsRow}</td>
                        <td className="ex-num">{pv.merchantDefaults}</td>
                        <td />
                      </tr>
                      {(Object.keys(mt.refRows) as (keyof typeof mt.refRows)[])
                        .filter((k) => pv.references[k] > 0)
                        .map((k) => (
                          <tr key={k} data-ref={k}>
                            <td />
                            <td>{mt.refRows[k]}</td>
                            <td className="ex-num">{pv.references[k]}</td>
                            <td className="ex-subtle" style={{ fontSize: 12 }}>
                              {k === "budgets" ? mt.budgetsNote : ""}
                            </td>
                          </tr>
                        ))}
                      {!src.parentId ? (
                        <tr>
                          <td>
                            <CornerDownRight className="ex-ic ex-ic--sm" aria-hidden />
                          </td>
                          <td>{mt.subsRow}</td>
                          <td className="ex-num">{pv.children.length}</td>
                          <td className="ex-subtle" style={{ fontSize: 12 }}>
                            {pv.children.map((k) => `${label(byId.get(k.id)!)} ${k.into ? mt.subJoined : mt.subMoved}`).join(", ")}
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
                <MergeDecisions pv={pv} choices={choices} onChoices={choose} name={(id) => (byId.get(id) ? path(byId.get(id)!) : "")} t={mt.decisions} fig={c.figures} />
                <Field label={mt.reason} optional={c.optional}>
                  <TextInput value={merge.reason} onChange={(v) => setMerge({ ...merge, reason: v })} placeholder={mt.reasonPlaceholder} maxLength={200} />
                </Field>
                <Checkbox checked={merge.ok} onChange={(v) => setMerge({ ...merge, ok: v })}>
                  {plural(mt.check, { n: pv.transactions }, locale)}
                </Checkbox>
              </>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
