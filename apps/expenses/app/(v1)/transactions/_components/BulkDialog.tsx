"use client";

/**
 * Bulk edit with impact preview (spec §24, TX-06, SET-18): records changed,
 * amounts by month and by current category, records left untouched with
 * their reason (split, other kind…), closed months to revalidate. Applying
 * is refused as stale when the selection changed since the preview.
 */

import { Lock, ReceiptText, TriangleAlert } from "lucide-react";
import { useEffect, useState, useTransition } from "react";

import { formatMonth, plural } from "@/domain/format";

import type { BulkChange, BulkPreview, SkipReason } from "@/server/bulk";
import type { CommonTexts } from "../../settings/_components/common";
import { Checkbox, Field, Segmented, Select, TextInput } from "../../_ui/controls";
import { ConfirmDialog } from "../../_ui/feedback";
import { Amount, usePrivacy } from "../../_ui/privacy";
import { useToast } from "../../_ui/Toast";
import { bulkApplyAction, bulkPreviewAction } from "../actions";

export interface BulkTexts {
  titles: Record<"category" | "nature" | "note" | "delete", string>;
  target: string;
  choose: string;
  natures: { fixed: string; variable: string; none: string };
  note: string;
  notePlaceholder: string;
  impact: string;
  records: string;
  recordsValue: string;
  months: string;
  from: string;
  skipped: string;
  reasons: Record<SkipReason, string>;
  closed: string;
  closedNone: string;
  amountsUnchanged: string;
  deleteCheck: string;
  apply: Record<"category" | "nature" | "note" | "delete", string>;
  done: string;
}

const ic = "ex-ic ex-ic--sm";

export function BulkDialog({
  kind,
  ids,
  categories,
  t,
  c,
  onClose,
  onDone,
}: {
  kind: "category" | "nature" | "note" | "delete";
  ids: string[];
  categories: { id: string; label: string; kind: "expense" | "income" }[];
  t: BulkTexts;
  c: CommonTexts;
  onClose: () => void;
  onDone: () => void;
}) {
  const { locale } = usePrivacy();
  const toast = useToast();
  const [value, setValue] = useState<string>(kind === "nature" ? "fixed" : "");
  // results are kept with the change they answer: a new change never shows a stale preview
  const [stored, setStored] = useState<{ key: string; data: BulkPreview } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [okFor, setOkFor] = useState<string | null>(null);
  const [, start] = useTransition();

  const change: BulkChange | null =
    kind === "delete"
      ? { type: "delete" }
      : kind === "category"
        ? value
          ? { type: "category", categoryId: value }
          : null
        : kind === "nature"
          ? { type: "nature", value: value === "none" ? null : (value as "fixed" | "variable") }
          : value.trim()
            ? { type: "note", value: value.trim() }
            : null;
  const key = JSON.stringify(change);
  const preview = stored && stored.key === key ? stored.data : null;
  const ok = okFor === key;
  const setOk = (v: boolean) => setOkFor(v ? key : null);

  useEffect(() => {
    if (!change) return;
    const h = setTimeout(
      () =>
        start(async () => {
          const r = await bulkPreviewAction(ids, change);
          if (r.ok) {
            setStored({ key, data: r.data });
            setError(null);
          } else setError(c.errors[r.error]);
        }),
      kind === "note" ? 300 : 0,
    );
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const catName = (id: string | null) => categories.find((x) => x.id === id)?.label ?? "—";
  return (
    <ConfirmDialog
      isOpen
      onClose={onClose}
      title={plural(t.titles[kind], { n: ids.length }, locale)}
      cancelLabel={c.cancel}
      confirmLabel={t.apply[kind]}
      danger={kind === "delete"}
      error={error}
      confirmDisabled={!preview || preview.eligible.length === 0 || (kind === "delete" && !ok)}
      onConfirm={async () => {
        if (!change || !preview) return;
        const r = await bulkApplyAction(ids, change, { eligible: preview.eligible.length, total: preview.total });
        if (!r.ok) return setError(c.errors[r.error]);
        toast(plural(t.done, { n: r.data.eligible.length }, locale));
        onDone();
      }}
    >
      <div className="ex-stack">
        {kind === "category" ? (
          <Field label={t.target}>
            <Select aria-label={t.target} value={value} onChange={setValue} options={[{ key: "", label: t.choose }, ...categories.map((x) => ({ key: x.id, label: x.label }))]} />
          </Field>
        ) : kind === "nature" ? (
          <Field label={t.target}>
            <Segmented
              aria-label={t.target}
              value={value}
              onChange={setValue}
              options={[
                { value: "fixed", label: t.natures.fixed },
                { value: "variable", label: t.natures.variable },
                { value: "none", label: t.natures.none },
              ]}
            />
          </Field>
        ) : kind === "note" ? (
          <Field label={t.note}>
            <TextInput value={value} onChange={setValue} placeholder={t.notePlaceholder} maxLength={120} autoFocus />
          </Field>
        ) : null}
        {preview ? (
          <>
            <div className="title-sm">{t.impact}</div>
            <div className="ex-impact">
              <div className="ex-impact__row">
                <ReceiptText className={ic} aria-hidden />
                <span>{t.records}</span>
                <b>
                  {plural(t.recordsValue, { n: preview.eligible.length }, locale)} · <Amount value={preview.total} t={c.figures} />
                </b>
              </div>
              {preview.byMonth.length ? (
                <div className="ex-impact__row">
                  <span />
                  <span>{t.months}</span>
                  <b>
                    {preview.byMonth.map((m, i) => (
                      <span key={m.month}>
                        {i ? " · " : ""}
                        {formatMonth(m.month, locale)} <Amount value={m.amount} t={c.figures} />
                      </span>
                    ))}
                  </b>
                </div>
              ) : null}
              {kind === "category" && preview.fromCategories.length ? (
                <div className="ex-impact__row">
                  <span />
                  <span>{t.from}</span>
                  <b>
                    {preview.fromCategories.map((f, i) => (
                      <span key={f.categoryId ?? "none"}>
                        {i ? " · " : ""}
                        {catName(f.categoryId)} ({f.count})
                      </span>
                    ))}
                  </b>
                </div>
              ) : null}
              {preview.skipped.length ? (
                <div className="ex-impact__row" style={{ color: "var(--warning)" }}>
                  <TriangleAlert className={ic} aria-hidden />
                  <span>{t.skipped}</span>
                  <b>
                    {Object.entries(
                      preview.skipped.reduce<Record<string, number>>((acc, s) => ({ ...acc, [s.reason]: (acc[s.reason] ?? 0) + 1 }), {}),
                    )
                      .map(([r, n]) => `${n} · ${t.reasons[r as SkipReason]}`)
                      .join(" ; ")}
                  </b>
                </div>
              ) : null}
              <div className="ex-impact__row">
                <Lock className={ic} aria-hidden />
                <span>{t.closed}</span>
                <b>{t.closedNone}</b>
              </div>
            </div>
            {kind !== "delete" ? <span className="ex-help">{t.amountsUnchanged}</span> : null}
            {kind === "delete" && preview.eligible.length ? (
              <Checkbox checked={ok} onChange={setOk}>
                {plural(t.deleteCheck, { n: preview.eligible.length }, locale)}
              </Checkbox>
            ) : null}
          </>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
