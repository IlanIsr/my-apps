"use client";

/** Create or edit a product (spec §16.4): its default category only applies to later purchases. */

import { useState } from "react";

import { AISLES, type Aisle } from "@/domain/products";

import { useCommerceTexts } from "../../_ui/commerce-texts";
import { Field, Select, TextInput } from "../../_ui/controls";
import { ConfirmDialog } from "../../_ui/feedback";
import { useToast } from "../../_ui/Toast";
import type { CommonTexts } from "../../settings/_components/common";
import { createProductAction, updateProductAction } from "../actions";
import { useAppRouter } from "../../_ui/navigation";

export interface EditableProduct {
  id: string;
  revision: number;
  name: string;
  unit: "unit" | "kg";
  aisle: Aisle | null;
  defaultCategoryId: string | null;
  contentMilli: number | null;
  contentUnit: "l" | "kg" | null;
  barcodes: string[];
}

export function ProductEditor({ product, categories, c, onClose }: { product: EditableProduct | null; categories: { id: string; label: string }[]; c: CommonTexts; onClose: () => void }) {
  const t = useCommerceTexts().products;
  const e = t.editor;
  const router = useAppRouter();
  const toast = useToast();
  const [name, setName] = useState(product?.name ?? "");
  const [unit, setUnit] = useState<"unit" | "kg">(product?.unit ?? "unit");
  const [aisle, setAisle] = useState<string>(product?.aisle ?? "");
  const [category, setCategory] = useState(product?.defaultCategoryId ?? "");
  const [content, setContent] = useState(product?.contentMilli ? String(product.contentMilli / 1000).replace(".", ",") : "");
  const [contentUnit, setContentUnit] = useState<"l" | "kg">(product?.contentUnit ?? "l");
  const [codes, setCodes] = useState(product?.barcodes.join(" ") ?? "");
  const [error, setError] = useState<string | null>(null);
  const contentMilli = content.trim() ? Math.round(Number(content.replace(",", ".")) * 1000) : null;
  const barcodes = codes.split(/[\s,;]+/).filter(Boolean);
  const valid = !!name.trim() && (contentMilli === null || (Number.isFinite(contentMilli) && contentMilli > 0)) && barcodes.every((b) => /^[0-9]{3,32}$/.test(b));
  async function save() {
    setError(null);
    const input = {
      name: name.trim(),
      unit,
      aisle: (aisle || null) as Aisle | null,
      defaultCategoryId: category || null,
      contentMilli: unit === "unit" ? contentMilli : null,
      contentUnit: unit === "unit" && contentMilli ? contentUnit : null,
      barcodes,
    };
    const r = product ? await updateProductAction(product.id, product.revision, input) : await createProductAction(input);
    if (!r.ok) return setError(c.errors[r.error]);
    toast(product ? e.saved : e.created);
    onClose();
    router.refresh();
  }
  return (
    <ConfirmDialog isOpen onClose={onClose} title={product ? e.title : e.newTitle} confirmLabel={product ? c.save : c.create} cancelLabel={c.cancel} confirmDisabled={!valid} onConfirm={save} error={error}>
      <div className="ex-stack">
        <Field label={e.name}>
          <TextInput value={name} onChange={setName} autoFocus />
        </Field>
        <div className="cm-form">
          <Field label={e.unit}>
            <Select aria-label={e.unit} value={unit} onChange={(v) => setUnit(v as "unit" | "kg")} options={[{ key: "unit", label: e.units.unit }, { key: "kg", label: e.units.kg }]} />
          </Field>
          <Field label={e.aisle}>
            <Select aria-label={e.aisle} value={aisle} onChange={setAisle} options={[{ key: "", label: e.noAisle }, ...AISLES.map((a) => ({ key: a, label: t.aisles[a] }))]} />
          </Field>
        </div>
        <Field label={e.category} help={e.categoryHelp}>
          <Select aria-label={e.category} value={category} onChange={setCategory} options={[{ key: "", label: e.noCategory }, ...categories.map((x) => ({ key: x.id, label: x.label }))]} />
        </Field>
        {unit === "unit" ? (
          <div className="cm-form">
            <Field label={e.content} optional={c.optional} help={e.contentHelp}>
              <TextInput value={content} onChange={setContent} inputMode="decimal" invalid={contentMilli !== null && !(contentMilli > 0)} />
            </Field>
            <Field label={e.contentUnit}>
              <Select aria-label={e.contentUnit} value={contentUnit} onChange={(v) => setContentUnit(v as "l" | "kg")} options={[{ key: "l", label: "L" }, { key: "kg", label: "kg" }]} />
            </Field>
          </div>
        ) : null}
        <Field label={e.barcodes} optional={c.optional} help={e.barcodesHelp}>
          <TextInput value={codes} onChange={setCodes} inputMode="numeric" invalid={!barcodes.every((b) => /^[0-9]{3,32}$/.test(b))} />
        </Field>
      </div>
    </ConfirmDialog>
  );
}
