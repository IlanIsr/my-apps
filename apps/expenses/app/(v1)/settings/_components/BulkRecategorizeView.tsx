"use client";

/**
 * Settings › Administration des données › Recatégorisation en masse
 * (SET-18): select by category, period and merchant, then the same impact
 * preview and confirmation as the register's bulk edit (split transactions
 * and other kinds are left untouched, with their reason).
 */

import { usePrivacy } from "../../_ui/privacy";
import { plural } from "@/domain/format";
import { useState, useTransition } from "react";

import type { CommonTexts } from "./common";
import { BulkDialog, type BulkTexts } from "../../transactions/_components/BulkDialog";
import { bulkSelectAction } from "../../transactions/actions";
import { Alert } from "../../_ui/feedback";
import { Button, Field, Select, TextInput } from "../../_ui/controls";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";

export interface BulkPageTexts {
  sub: string;
  source: string;
  chooseSource: string;
  from: string;
  to: string;
  merchant: string;
  anyMerchant: string;
  select: string;
  found: string;
  none: string;
  limit: string;
}

export function BulkRecategorizeView({
  categories,
  merchants,
  t,
  b,
  c,
  nav,
  kinds,
}: {
  categories: { id: string; label: string; kind: "expense" | "income" }[];
  merchants: { id: string; name: string }[];
  t: BulkPageTexts;
  b: BulkTexts;
  c: CommonTexts;
  nav: SettingsNavTexts;
  kinds: Record<ChangeKind, ChangeKindTexts>;
}) {
  const { locale } = usePrivacy();
  const [f, setF] = useState({ categoryId: "", from: "", to: "", merchantId: "" });
  const [ids, setIds] = useState<string[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div>
      <StHead page="bulk" nav={nav} kinds={kinds} sub={t.sub} />
      <div className="ex-card">
        <div className="ex-card__body st-grid">
          <Field label={t.source}>
            <Select aria-label={t.source} value={f.categoryId} onChange={(v) => setF({ ...f, categoryId: v })} options={[{ key: "", label: t.chooseSource }, ...categories.map((x) => ({ key: x.id, label: x.label }))]} />
          </Field>
          <Field label={t.merchant}>
            <Select aria-label={t.merchant} value={f.merchantId} onChange={(v) => setF({ ...f, merchantId: v })} options={[{ key: "", label: t.anyMerchant }, ...merchants.map((m) => ({ key: m.id, label: m.name }))]} />
          </Field>
          <Field label={t.from}>
            <TextInput type="date" value={f.from} onChange={(v) => setF({ ...f, from: v })} aria-label={t.from} />
          </Field>
          <Field label={t.to}>
            <TextInput type="date" value={f.to} onChange={(v) => setF({ ...f, to: v })} aria-label={t.to} />
          </Field>
        </div>
        <div className="st-foot" style={{ position: "static" }}>
          <span style={{ flex: 1 }}>{ids ? (ids.length ? plural(t.found, { n: ids.length }, locale) : t.none) : null}</span>
          <Button
            variant="primary"
            disabled={!f.categoryId || pending}
            onClick={() =>
              start(async () => {
                const r = await bulkSelectAction({ categoryIds: [f.categoryId], merchantIds: f.merchantId ? [f.merchantId] : [], from: f.from || null, to: f.to || null });
                if (!r.ok) return setError(c.errors[r.error]);
                setError(null);
                setIds(r.data.ids);
                setTruncated(r.data.truncated);
                if (r.data.ids.length) setOpen(true);
              })
            }
          >
            {t.select}
          </Button>
        </div>
      </div>
      {truncated ? <Alert severity="warning">{t.limit}</Alert> : null}
      {error ? <Alert severity="danger">{error}</Alert> : null}
      {open && ids?.length ? <BulkDialog kind="category" ids={ids} categories={categories} t={b} c={c} onClose={() => setOpen(false)} onDone={() => { setOpen(false); setIds(null); }} /> : null}
    </div>
  );
}
