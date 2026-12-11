"use client";

/**
 * Category editor (design `catEditor`): a page with a save / cancel bar.
 * Creation chooses type and level; afterwards type and parent are fixed (a
 * merge moves transactions). A sub-category has no icon of its own and may
 * inherit its parent's nature.
 */

import { usePrivacy } from "../../_ui/privacy";
import { plural } from "@/domain/format";
import { Info } from "lucide-react";
import { useState } from "react";

import { createCategoryAction, updateCategoryAction } from "../../actions";
import { Button, Checkbox, Field, Segmented, Select, TextInput } from "../../_ui/controls";
import { useAction } from "../../_ui/feedback";
import { CATEGORY_ICON_CHOICES, CategoryIcon } from "../../_ui/icons";
import { useToast } from "../../_ui/Toast";
import { type CommonTexts, SaveBar, useUnsavedGuard } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";
import { useAppRouter } from "../../_ui/navigation";

export interface CategoryEditorTexts {
  newTitle: string;
  newSubTitle: string;
  editTitle: string;
  name: string;
  namePlaceholder: string;
  nameRequired: string;
  nameTooLong: string;
  nameTaken: string;
  type: string;
  expense: string;
  income: string;
  subOf: string;
  typeFixed: string;
  level: string;
  topLevel: string;
  levelHelp: string;
  icon: string;
  nature: string;
  natureHelp: string;
  sameAsParent: string;
  fixed: string;
  variable: string;
  recurring: string;
  renameNote: string;
  created: string;
  saved: string;
}

export interface EditedCategory {
  id: string;
  kind: "expense" | "income";
  parentId: string | null;
  parentLabel: string | null;
  label: string;
  icon: string;
  fixedVariable: "fixed" | "variable" | null;
  recurringDefault: boolean;
  transactions: number;
}

export function CategoryEditor({
  category,
  initialKind,
  initialParent,
  parents,
  t,
  c,
  nav,
  kinds,
}: {
  category: EditedCategory | null;
  initialKind: "expense" | "income";
  initialParent: string | null;
  /** Active top-level categories (id, kind, label) for the level picker. */
  parents: { id: string; kind: "expense" | "income"; label: string }[];
  t: CategoryEditorTexts;
  c: CommonTexts;
  nav: SettingsNavTexts;
  kinds: Record<ChangeKind, ChangeKindTexts>;
}) {
  const { locale } = usePrivacy();
  const router = useAppRouter();
  const toast = useToast();
  const init = {
    name: category?.label ?? "",
    kind: category?.kind ?? initialKind,
    parentId: category?.parentId ?? initialParent ?? "",
    icon: category?.icon ?? "tag",
    nature: (category ? (category.fixedVariable ?? "") : initialParent ? "" : "variable") as "" | "fixed" | "variable",
    recur: category?.recurringDefault ?? false,
  };
  const [f, setF] = useState(init);
  const [tried, setTried] = useState(false);
  const [serverErr, setServerErr] = useState<string | null>(null);
  const { pending, start } = useAction();
  const dirty = JSON.stringify(f) !== JSON.stringify(init);
  const guard = useUnsavedGuard(dirty && !pending, c);
  const isSub = !!f.parentId;
  const name = f.name.trim();
  const nameErr = !tried ? null : !name ? t.nameRequired : name.length > 40 ? t.nameTooLong : serverErr;
  const renamed = category && name && name !== category.label;
  const parentOptions = parents.filter((p) => p.kind === f.kind && p.id !== category?.id);

  function save() {
    setTried(true);
    setServerErr(null);
    if (!name || name.length > 40) return;
    start(async () => {
      const common = { name, fixedVariable: f.nature || null, recurringDefault: f.recur, ...(isSub ? {} : { icon: f.icon }) };
      const r = category ? await updateCategoryAction(category.id, common) : await createCategoryAction({ ...common, kind: f.kind, parentId: f.parentId || null });
      if (!r.ok) return setServerErr(r.error === "conflict" ? t.nameTaken : c.errors[r.error]);
      toast(category ? t.saved : plural(t.created, { name }, locale));
      router.push("/settings/categories");
    });
  }

  const title = category ? plural(t.editTitle, { name: category.label }, locale) : isSub ? t.newSubTitle : t.newTitle;
  return (
    <div>
      <StHead page="categories" nav={nav} kinds={kinds} record={category ? (category.parentLabel ? `${category.parentLabel} › ${category.label}` : category.label) : title} title={title} kind="reference" />
      <div className="ex-card">
        <div className="ex-card__body st-grid">
          <Field label={t.name} error={nameErr}>
            <TextInput value={f.name} onChange={(v) => setF({ ...f, name: v })} placeholder={t.namePlaceholder} maxLength={60} invalid={!!nameErr} autoFocus />
          </Field>
          {category ? (
            <Field label={t.type} help={t.typeFixed}>
              <div className="ex-input" style={{ background: "var(--surface-sunken)", display: "flex", alignItems: "center" }}>
                {f.kind === "income" ? t.income : t.expense}
                {category.parentLabel ? ` · ${plural(t.subOf, { name: category.parentLabel }, locale)}` : ""}
              </div>
            </Field>
          ) : (
            <>
              <Field label={t.type}>
                <Segmented
                  aria-label={t.type}
                  value={f.kind}
                  onChange={(v) => setF({ ...f, kind: v, parentId: "" })}
                  options={[
                    { value: "expense", label: t.expense },
                    { value: "income", label: t.income },
                  ]}
                />
              </Field>
              <Field label={t.level} help={t.levelHelp}>
                <Select
                  aria-label={t.level}
                  value={f.parentId}
                  onChange={(v) => setF({ ...f, parentId: v, nature: v ? "" : f.nature || "variable" })}
                  options={[{ key: "", label: t.topLevel }, ...parentOptions.map((p) => ({ key: p.id, label: plural(t.subOf, { name: p.label }, locale) }))]}
                />
              </Field>
            </>
          )}
          {isSub ? null : (
            <div className="cm-wide">
              <Field label={t.icon}>
                <div className="ex-row" style={{ gap: 4, flexWrap: "wrap" }} role="radiogroup" aria-label={t.icon}>
                  {CATEGORY_ICON_CHOICES.map((i) => (
                    <Button
                      key={i}
                      variant={f.icon === i ? "secondary" : "ghost"}
                      size="sm"
                      iconOnly
                      label={i}
                      icon={<CategoryIcon name={i} className="ex-ic ex-ic--sm" />}
                      onClick={() => setF({ ...f, icon: i })}
                    />
                  ))}
                </div>
              </Field>
            </div>
          )}
          <Field label={t.nature} help={t.natureHelp}>
            <Select
              aria-label={t.nature}
              value={f.nature}
              onChange={(v) => setF({ ...f, nature: v as typeof f.nature })}
              options={
                isSub
                  ? [
                      { key: "", label: t.sameAsParent },
                      { key: "fixed", label: t.fixed },
                      { key: "variable", label: t.variable },
                    ]
                  : [
                      { key: "variable", label: t.variable },
                      { key: "fixed", label: t.fixed },
                    ]
              }
            />
          </Field>
          <div style={{ alignSelf: "end" }}>
            <Checkbox checked={f.recur} onChange={(v) => setF({ ...f, recur: v })}>
              {t.recurring}
            </Checkbox>
          </div>
        </div>
      </div>
      {renamed ? (
        <div className="ex-alert ex-alert--info ex-alert--inline" style={{ marginTop: 12 }}>
          <Info className="ex-ic" aria-hidden />
          <div className="ex-alert__body">{plural(t.renameNote, { n: category.transactions, name }, locale)}</div>
        </div>
      ) : null}
      <SaveBar dirty={dirty} c={c} onCancel={() => router.push("/settings/categories")} onSave={save} disabled={pending} saveLabel={category ? c.save : c.create} />
      {guard}
    </div>
  );
}
