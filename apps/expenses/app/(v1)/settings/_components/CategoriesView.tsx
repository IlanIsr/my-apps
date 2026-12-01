"use client";

/**
 * Settings › Catégories: two-level tree per kind (expenses / income),
 * create, edit (name, icon, parent, defaults), archive, reorder, merge with
 * an impact preview. Defaults apply to new transactions only.
 */

import { ArrowDown, ArrowUp, Archive, ArchiveRestore, Merge, Pencil, Plus } from "lucide-react";
import { useMemo, useState } from "react";

import { SimpleModal } from "@repo/ui/modal";

import {
  archiveCategoryAction,
  createCategoryAction,
  mergeCategoriesAction,
  previewCategoryMergeAction,
  reorderCategoriesAction,
  updateCategoryAction,
} from "../../actions";
import { Button, Checkbox, Field, Segmented, Select, TextInput } from "../../_ui/controls";
import { Alert, Badge, ConfirmDialog, EmptyState, useAction } from "../../_ui/feedback";
import { CATEGORY_ICONS, CategoryIcon } from "../../_ui/icons";
import { Amount } from "../../_ui/privacy";
import { type CommonTexts, PageHead } from "./common";

export interface CategoryItem {
  id: string;
  kind: "expense" | "income";
  parentId: string | null;
  defaultKey: string | null;
  name: string | null;
  icon: string;
  position: number;
  fixedVariable: "fixed" | "variable" | null;
  recurringDefault: boolean | null;
  archived: boolean;
  mergedIntoId: string | null;
}

export interface CategoriesTexts {
  title: string;
  description: string;
  expenses: string;
  income: string;
  kind: string;
  showArchived: string;
  add: string;
  empty: string;
  form: {
    createTitle: string;
    editTitle: string;
    name: string;
    icon: string;
    parent: string;
    noParent: string;
    fixedVariable: string;
    none: string;
    fixed: string;
    variable: string;
    recurring: string;
    defaultsHelp: string;
  };
  moveUp: string;
  moveDown: string;
  sub: string;
  merge: {
    title: string;
    target: string;
    description: string;
    allocations: string;
    total: string;
    children: string;
    merchantDefaults: string;
    revalidate: string;
    confirm: string;
  };
  names: Record<string, string>;
}

export function categoryLabel(c: Pick<CategoryItem, "name" | "defaultKey">, names: Record<string, string>): string {
  return c.name ?? (c.defaultKey ? (names[c.defaultKey] ?? c.defaultKey) : "—");
}

type FormState = {
  id: string | null;
  kind: "expense" | "income";
  name: string;
  icon: string;
  parentId: string;
  fixedVariable: "" | "fixed" | "variable";
  recurringDefault: boolean;
};

export function CategoriesView({ items, t, c }: { items: CategoryItem[]; t: CategoriesTexts; c: CommonTexts }) {
  const [kind, setKind] = useState<"expense" | "income">("expense");
  const [showArchived, setShowArchived] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const [merging, setMerging] = useState<{ sourceId: string; targetId: string } | null>(null);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewCategoryMergeAction>> | null>(null);
  const { pending, error, setError, start } = useAction();

  const label = (x: CategoryItem) => categoryLabel(x, t.names);
  const visible = items.filter((x) => x.kind === kind && !x.mergedIntoId && (showArchived || !x.archived));
  const tops = visible.filter((x) => !x.parentId).sort((a, b) => a.position - b.position);
  const childrenOf = (id: string) => visible.filter((x) => x.parentId === id).sort((a, b) => a.position - b.position);
  const ordered = useMemo(
    () => items.filter((x) => !x.mergedIntoId).sort((a, b) => a.position - b.position),
    [items],
  );

  function openCreate() {
    setError(null);
    setForm({ id: null, kind, name: "", icon: "circle", parentId: "", fixedVariable: "", recurringDefault: false });
  }
  function openEdit(x: CategoryItem) {
    setError(null);
    setForm({
      id: x.id,
      kind: x.kind,
      name: label(x),
      icon: x.icon,
      parentId: x.parentId ?? "",
      fixedVariable: x.fixedVariable ?? "",
      recurringDefault: x.recurringDefault ?? false,
    });
  }
  function submit() {
    if (!form) return;
    start(async () => {
      const common = {
        name: form.name,
        icon: form.icon,
        parentId: form.parentId || null,
        fixedVariable: form.fixedVariable || null,
        recurringDefault: form.recurringDefault,
      };
      const r = form.id ? await updateCategoryAction(form.id, common) : await createCategoryAction({ ...common, kind: form.kind });
      if (!r.ok) return setError(c.errors[r.error]);
      setForm(null);
    });
  }
  function move(x: CategoryItem, dir: -1 | 1) {
    const siblings = ordered.filter((y) => y.kind === x.kind && y.parentId === x.parentId);
    const i = siblings.findIndex((y) => y.id === x.id);
    const j = i + dir;
    if (j < 0 || j >= siblings.length) return;
    const ids = ordered.map((y) => y.id);
    const a = ids.indexOf(siblings[i]!.id);
    const b = ids.indexOf(siblings[j]!.id);
    [ids[a], ids[b]] = [ids[b]!, ids[a]!];
    start(async () => {
      const r = await reorderCategoriesAction(ids);
      if (!r.ok) setError(c.errors[r.error]);
    });
  }
  function archive(x: CategoryItem) {
    start(async () => {
      const r = await archiveCategoryAction(x.id, !x.archived);
      if (!r.ok) setError(c.errors[r.error]);
    });
  }
  function startMerge(x: CategoryItem) {
    setError(null);
    setPreview(null);
    const target = items.find((y) => y.kind === x.kind && y.id !== x.id && !y.mergedIntoId && !y.archived && y.parentId !== x.id);
    setMerging({ sourceId: x.id, targetId: target?.id ?? "" });
    if (target) start(async () => setPreview(await previewCategoryMergeAction(x.id, target.id)));
  }
  function changeTarget(targetId: string) {
    if (!merging) return;
    setMerging({ ...merging, targetId });
    setPreview(null);
    start(async () => setPreview(await previewCategoryMergeAction(merging.sourceId, targetId)));
  }

  const parentOptions = form
    ? [
        { key: "", label: t.form.noParent },
        ...items
          .filter((x) => x.kind === form.kind && !x.parentId && x.id !== form.id && !x.mergedIntoId && !x.archived)
          .map((x) => ({ key: x.id, label: label(x) })),
      ]
    : [];
  const source = merging ? items.find((x) => x.id === merging.sourceId) : null;

  function row(x: CategoryItem, depth: number) {
    return (
      <li key={x.id} className="flex items-center gap-2 border-b border-[var(--border)] py-2" style={{ paddingInlineStart: depth * 28 }}>
        <CategoryIcon name={x.icon} />
        <span className={`flex-1 ${x.archived ? "ex-subtle" : ""}`}>
          {label(x)}
          {x.fixedVariable ? <span className="ex-subtle caption"> · {x.fixedVariable === "fixed" ? t.form.fixed : t.form.variable}</span> : null}
        </span>
        {x.archived ? <Badge tone="outline">{c.archived}</Badge> : null}
        <Button variant="ghost" size="sm" iconOnly label={t.moveUp} icon={<ArrowUp className="ex-ic ex-ic--sm" />} onClick={() => move(x, -1)} disabled={pending} />
        <Button variant="ghost" size="sm" iconOnly label={t.moveDown} icon={<ArrowDown className="ex-ic ex-ic--sm" />} onClick={() => move(x, 1)} disabled={pending} />
        <Button variant="ghost" size="sm" iconOnly label={c.edit} icon={<Pencil className="ex-ic ex-ic--sm" />} onClick={() => openEdit(x)} />
        <Button variant="ghost" size="sm" iconOnly label={c.merge} icon={<Merge className="ex-ic ex-ic--sm" />} onClick={() => startMerge(x)} />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          label={x.archived ? c.unarchive : c.archive}
          icon={x.archived ? <ArchiveRestore className="ex-ic ex-ic--sm" /> : <Archive className="ex-ic ex-ic--sm" />}
          onClick={() => archive(x)}
          disabled={pending}
        />
      </li>
    );
  }

  return (
    <div>
      <PageHead title={t.title} description={t.description} kind="reference" t={c} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented aria-label={t.kind} value={kind} onChange={setKind} options={[{ value: "expense", label: t.expenses }, { value: "income", label: t.income }]} />
        <Checkbox checked={showArchived} onChange={setShowArchived}>
          {t.showArchived}
        </Checkbox>
        <span className="flex-1" />
        <Button variant="primary" icon={<Plus className="ex-ic ex-ic--sm" />} onClick={openCreate}>
          {t.add}
        </Button>
      </div>
      {error && !form && !merging ? <Alert severity="danger">{error}</Alert> : null}
      {tops.length === 0 ? (
        <EmptyState icon={<Plus className="ex-ic ex-ic--lg" />} title={t.empty} />
      ) : (
        <ul className="ex-card ex-card__body">{tops.flatMap((x) => [row(x, 0), ...childrenOf(x.id).map((y) => row(y, 1))])}</ul>
      )}

      <SimpleModal
        isOpen={!!form}
        onClose={() => setForm(null)}
        title={form?.id ? t.form.editTitle : t.form.createTitle}
        isDismissable={!pending}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setForm(null)} disabled={pending}>
              {c.cancel}
            </Button>
            <Button variant="primary" onClick={submit} disabled={pending || !form?.name.trim()}>
              {c.save}
            </Button>
          </div>
        }
      >
        {form ? (
          <div className="ex-stack">
            <Field label={t.form.name}>
              <TextInput value={form.name} onChange={(v) => setForm({ ...form, name: v })} maxLength={40} autoFocus />
            </Field>
            <Field label={t.form.icon}>
              <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={t.form.icon}>
                {Object.keys(CATEGORY_ICONS).map((name) => (
                  <Button
                    key={name}
                    variant={form.icon === name ? "primary" : "ghost"}
                    size="sm"
                    iconOnly
                    label={name}
                    icon={<CategoryIcon name={name} className="ex-ic ex-ic--sm" />}
                    onClick={() => setForm({ ...form, icon: name })}
                  />
                ))}
              </div>
            </Field>
            <Field label={t.form.parent} optional={c.optional}>
              <Select aria-label={t.form.parent} value={form.parentId} onChange={(v) => setForm({ ...form, parentId: v })} options={parentOptions} />
            </Field>
            <Field label={t.form.fixedVariable} optional={c.optional} help={t.form.defaultsHelp}>
              <Select
                aria-label={t.form.fixedVariable}
                value={form.fixedVariable}
                onChange={(v) => setForm({ ...form, fixedVariable: v as FormState["fixedVariable"] })}
                options={[
                  { key: "", label: t.form.none },
                  { key: "fixed", label: t.form.fixed },
                  { key: "variable", label: t.form.variable },
                ]}
              />
            </Field>
            <Checkbox checked={form.recurringDefault} onChange={(v) => setForm({ ...form, recurringDefault: v })}>
              {t.form.recurring}
            </Checkbox>
            {error ? <Alert severity="danger">{error}</Alert> : null}
          </div>
        ) : null}
      </SimpleModal>

      <ConfirmDialog
        isOpen={!!merging}
        onClose={() => setMerging(null)}
        title={t.merge.title}
        cancelLabel={c.cancel}
        confirmLabel={t.merge.confirm}
        danger
        confirmDisabled={!preview?.ok}
        error={error ?? (preview && !preview.ok ? c.errors[preview.error] : null)}
        description={source ? t.merge.description.replace("{name}", label(source)) : null}
        impact={
          preview?.ok
            ? [
                { label: t.merge.allocations, to: preview.data.allocations },
                { label: t.merge.total, to: <Amount value={preview.data.allocatedTotal} t={c.figures} /> },
                { label: t.merge.children, to: preview.data.children },
                { label: t.merge.merchantDefaults, to: preview.data.merchantDefaults },
                ...(preview.data.months.length > 0
                  ? [{ label: t.merge.revalidate, note: <Badge tone="warning">{preview.data.months.join(", ")}</Badge> }]
                  : []),
              ]
            : []
        }
        onConfirm={async () => {
          if (!merging || !preview?.ok) return;
          const r = await mergeCategoriesAction(merging.sourceId, merging.targetId, preview.data);
          if (!r.ok) return setError(c.errors[r.error]);
          setMerging(null);
        }}
      >
        {merging && source ? (
          <Field label={t.merge.target}>
            <Select
              aria-label={t.merge.target}
              value={merging.targetId}
              onChange={changeTarget}
              options={items
                .filter((y) => y.kind === source.kind && y.id !== source.id && !y.mergedIntoId && !y.archived && y.parentId !== source.id)
                .map((y) => ({ key: y.id, label: label(y) }))}
            />
          </Field>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
