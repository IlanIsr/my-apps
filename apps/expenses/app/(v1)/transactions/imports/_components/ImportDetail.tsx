"use client";

/**
 * An applied import (design `FPAGES.importDetail`): its file identity,
 * period, original lines with their outcome and reconciliation link, and the
 * conflict-aware rollback (every later change needs an explicit « keep »).
 */

import { FileText, Undo2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { formatDay, formatMonth } from "@/domain/format";
import { NO_DETAIL_FILTER, activeDetailFilters, detailStatuses, filterDetailLines, isPendingDetailLine } from "@/domain/imports/detail";
import { operationHref } from "@/domain/stats/drill";

import { Button, Checkbox, Field, Select, TextInput } from "../../../_ui/controls";
import { Alert, Badge, ConfirmDialog } from "../../../_ui/feedback";
import { useImportTexts } from "../../../_ui/import-texts";
import { Amount, type FigureTexts, usePrivacy } from "../../../_ui/privacy";
import { useToast } from "../../../_ui/Toast";
import type { CommonTexts } from "../../../settings/_components/common";
import { PageHead } from "../../../statistics/finances/_components/head";
import { rollbackImportAction, rollbackPreviewAction } from "../actions";
import { useAppRouter } from "../../../_ui/navigation";
import { Section } from "../../../_ui/Section";

export interface DetailBatch {
  id: string;
  revision: number;
  status: "draft" | "applied" | "rolled_back";
  sourceLabel: string;
  fileName: string;
  fileSize: number;
  fileSha256: string;
  periodFrom: string | null;
  periodTo: string | null;
  appliedAt: string | null;
}

export interface DetailLine {
  id: string;
  row: number;
  date: string;
  amount: number;
  description: string;
  kind: string;
  outcome: "matched" | "created" | "bill" | "bill_created" | "occurrence" | "already" | "ignored" | "later" | null;
  transactionId: string | null;
  state: "draft" | "applied" | "rolled_back" | "superseded";
  /** QA11-04: left « later », then resolved on its own (the earlier attempt is the row's history). */
  resolvedLater?: boolean;
}

type Preview = Extract<Awaited<ReturnType<typeof rollbackPreviewAction>>, { ok: true }>["data"];

export function ImportDetail({ batch, lines, c, fig, today }: { batch: DetailBatch; lines: DetailLine[]; c: CommonTexts; fig: FigureTexts; today: string }) {
  const t = useImportTexts();
  const router = useAppRouter();
  const toast = useToast();
  const { locale } = usePrivacy();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [open, setOpen] = useState(false);
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const day = (d: string) => formatDay(d, locale, { today, year: true });
  const conflicted = preview?.items.filter((i) => i.conflicts.length) ?? [];
  // REAL-039: the whole import is here — search and filters run on it, with the count of what matches
  const [f, setF] = useState(NO_DETAIL_FILTER);
  const shown = useMemo(() => filterDetailLines(lines, f), [lines, f]);
  const choices = useMemo(() => detailStatuses(lines), [lines]);
  const active = activeDetailFilters(f);
  const p = t.pendingLines;
  return (
    <div className="ov-page">
      <PageHead
        back={{ href: "/transactions/imports", label: t.title }}
        crumbs={[t.title]}
        title={batch.fileName}
        icon={FileText}
        badges={<Badge tone={batch.status === "applied" ? "success" : "outline"}>{t.history.status[batch.status]}</Badge>}
        sub={`${batch.sourceLabel}${batch.periodFrom && batch.periodTo ? ` · ${day(batch.periodFrom)} → ${day(batch.periodTo)}` : ""} · ${t.detail.file(batch.fileName, `${Math.ceil(batch.fileSize / 1024)} Ko`, batch.fileSha256.slice(0, 12))}`}
        actions={
          batch.status === "applied" ? (
            <Button
              size="sm"
              variant="secondary"
              icon={<Undo2 className="ex-ic ex-ic--sm" aria-hidden />}
              onClick={async () => {
                setError(null);
                setKeep(new Set());
                setOpen(true);
                const r = await rollbackPreviewAction(batch.id);
                if (!r.ok) return setError(c.errors[r.error]);
                setPreview(r.data);
              }}
            >
              {t.detail.rollback}
            </Button>
          ) : null
        }
      />
      {batch.status === "rolled_back" ? <Alert severity="info">{t.detail.rolledBack}</Alert> : null}
      <Section id="sec:import-detail:detail-lines" title={t.detail.lines} count={active ? p.count(shown.length, lines.length) : lines.length} flush style={{ marginTop: 12 }}>
        <div className="ex-toolbar" role="search" aria-label={t.detail.filtersTitle} data-testid="detail-filters">
          <Field label={p.filters.search}>
            <TextInput value={f.q} onChange={(q) => setF({ ...f, q })} placeholder={p.filters.searchPlaceholder} maxLength={80} />
          </Field>
          {choices.outcomes.length > 1 ? (
            <Field label={t.detail.status}>
              <Select
                aria-label={t.detail.status}
                value={f.outcome ?? ""}
                onChange={(v) => setF({ ...f, outcome: v || null })}
                options={[{ key: "", label: p.filters.any }, ...choices.outcomes.map((o) => ({ key: o, label: t.detail.outcomes[o as keyof typeof t.detail.outcomes] ?? o }))]}
              />
            </Field>
          ) : null}
          {choices.kinds.length > 1 ? (
            <Field label={p.filters.kind}>
              <Select aria-label={p.filters.kind} value={f.kind ?? ""} onChange={(v) => setF({ ...f, kind: v || null })} options={[{ key: "", label: p.filters.any }, ...choices.kinds.map((k) => ({ key: k, label: t.kinds[k as keyof typeof t.kinds] ?? k }))]} />
            </Field>
          ) : null}
          <Field label={p.filters.from}>
            <TextInput type="date" value={f.from ?? ""} onChange={(v) => setF({ ...f, from: v || null })} />
          </Field>
          <Field label={p.filters.to}>
            <TextInput type="date" value={f.to ?? ""} onChange={(v) => setF({ ...f, to: v || null })} />
          </Field>
          <Button variant="ghost" disabled={!active} onClick={() => setF(NO_DETAIL_FILTER)}>
            {p.filters.reset}
          </Button>
        </div>
        <p className="ex-listcount" role="status" data-testid="detail-count">
          {p.count(shown.length, lines.length)}
        </p>
        {shown.length === 0 ? (
          <div className="ex-subtle" style={{ padding: "0 16px 16px" }}>
            {p.filters.nothing}
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="ex-table cm-table">
              <thead>
                <tr>
                  <th>{t.detail.cols.row}</th>
                  <th>{t.detail.cols.date}</th>
                  <th>{t.detail.cols.label}</th>
                  <th className="ex-num">{t.detail.cols.amount}</th>
                  <th>{t.detail.cols.kind}</th>
                  <th>{t.detail.cols.status}</th>
                  <th>
                    <span className="ex-sr">{t.detail.cols.link}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((l) => (
                  <tr key={l.id} data-testid="detail-line">
                    <td className="ex-subtle">{l.row}</td>
                    <td>{day(l.date)}</td>
                    <td className="cm-raw" dir="auto">
                      {l.description}
                    </td>
                    <td className="num">
                      <Amount value={l.amount} t={fig} direction={l.amount > 0 ? "in" : undefined} />
                    </td>
                    <td>{t.kinds[l.kind as keyof typeof t.kinds] ?? l.kind}</td>
                    <td>
                      {l.outcome ? <Badge tone={l.outcome === "later" ? "warning" : l.outcome === "ignored" || l.outcome === "already" ? "neutral" : "success"}>{t.detail.outcomes[l.outcome]}</Badge> : null}
                      {l.resolvedLater ? (
                        <div className="ex-subtle" style={{ fontSize: 12 }}>
                          {t.detail.resolvedLater}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      {l.transactionId && l.state === "applied" ? (
                        <Link href={operationHref(l.transactionId)} className="ex-btn ex-btn--link ex-btn--sm">
                          {t.detail.openTx}
                        </Link>
                      ) : isPendingDetailLine(l) ? (
                        <Link href={`/transactions/imports/lines/${l.id}`} className="ex-btn ex-btn--link ex-btn--sm" data-testid="detail-pending-link">
                          {t.detail.openPending}
                        </Link>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <ConfirmDialog
        isOpen={open}
        onClose={() => setOpen(false)}
        title={t.rollback.title}
        description={t.rollback.text}
        confirmLabel={t.rollback.confirm}
        cancelLabel={c.cancel}
        danger
        confirmDisabled={!preview || conflicted.some((i) => !keep.has(i.effectId))}
        error={error}
        onConfirm={async () => {
          const r = await rollbackImportAction(batch.id, batch.revision, [...keep]);
          if (!r.ok) return setError(c.errors[r.error]);
          toast(t.rollback.done(r.data.undone, r.data.kept));
          setOpen(false);
          router.refresh();
        }}
      >
        {preview ? (
          <div className="ex-stack" data-testid="rollback-dialog">
            {preview.closedMonths.length ? <Alert severity="warning">{t.rollback.closed(preview.closedMonths.map((m) => formatMonth(m, locale)).join(", "))}</Alert> : null}
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              {preview.items
                .filter((i) => !i.conflicts.length)
                .map((i) => (
                  <li key={i.effectId}>
                    {t.rollback.effects[i.effect as keyof typeof t.rollback.effects]} — {i.action === "delete" ? t.rollback.delete : t.rollback.restore}
                  </li>
                ))}
            </ul>
            {conflicted.map((i) => (
              <div key={i.effectId} className="cm-cand ex-stack" style={{ gap: 4 }} data-testid="rollback-conflict">
                <b>
                  {t.rollback.effects[i.effect as keyof typeof t.rollback.effects]} · {i.conflicts.map((x) => t.rollback.conflicts[x]).join(", ")}
                </b>
                <Checkbox checked={keep.has(i.effectId)} onChange={(v) => setKeep((k) => (v ? new Set(k).add(i.effectId) : new Set([...k].filter((x) => x !== i.effectId))))}>
                  {t.rollback.keep}
                </Checkbox>
                <span className="ex-help">{t.rollback.keepHelp}</span>
              </div>
            ))}
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
