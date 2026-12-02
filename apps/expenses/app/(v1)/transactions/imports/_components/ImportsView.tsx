"use client";

/**
 * Transactions › Imports (design `importsView`): the import history and the
 * statement coverage of the last months, by required account or card.
 */

import { FileUp, History } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { formatDay, formatMonth, formatPercent } from "@/domain/format";
import type { Coverage } from "@/domain/imports/coverage";

import { Toggle } from "../../../_ui/controls";
import { Badge, EmptyState } from "../../../_ui/feedback";
import { useImportTexts } from "../../../_ui/import-texts";
import { usePrivacy } from "../../../_ui/privacy";
import { setStatementsRequiredAction } from "../actions";

export interface HistoryRow {
  id: string;
  createdAt: string;
  status: "draft" | "applied" | "rolled_back";
  source: string;
  fileName: string;
  periodFrom: string | null;
  periodTo: string | null;
  lineCount: number;
  counts: Record<string, number>;
}

export interface SourceRow {
  key: string;
  label: string;
  kind: "account" | "card";
  required: boolean;
}

export function ImportsView({ history, coverage, sources, today }: { history: HistoryRow[]; coverage: Coverage[]; sources: SourceRow[]; today: string }) {
  const t = useImportTexts();
  const { locale } = usePrivacy();
  const router = useRouter();
  const [pending, start] = useTransition();
  const day = (d: string) => formatDay(d, locale, { today, year: true });
  const labelOf = (key: string) => sources.find((s) => s.key === key)?.label ?? "—";
  return (
    <div className="ov-page">
      <div className="ov-controls" style={{ marginBottom: 12 }}>
        <h1 className="title-lg" style={{ margin: 0 }}>
          {t.title}
        </h1>
        <span style={{ flex: 1 }} />
        <Link href="/transactions/imports/new" className="ex-btn ex-btn--primary ex-btn--sm">
          <FileUp className="ex-ic ex-ic--sm" aria-hidden />
          {t.newImport}
        </Link>
      </div>

      <section className="ex-card" style={{ marginBottom: 14 }} data-testid="coverage">
        <div className="ex-card__head">
          <span className="ex-card__title">{t.coverage.title}</span>
        </div>
        <div className="ex-card__body ex-stack">
          <span className="ex-help">{t.coverage.text}</span>
          {sources.some((s) => s.required) ? (
            <table className="ex-table">
              <thead>
                <tr>
                  <th />
                  {coverage.map((c) => (
                    <th key={c.month}>{formatMonth(c.month, locale)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sources
                  .filter((s) => s.required)
                  .map((s) => (
                    <tr key={s.key}>
                      <td>{s.label}</td>
                      {coverage.map((c) => {
                        const x = c.sources.find((y) => y.key === s.key);
                        if (!x) return <td key={c.month}>—</td>;
                        const ratio = x.days ? x.covered / x.days : 0;
                        return (
                          <td key={c.month} title={x.missing.map((m) => t.coverage.missing(day(m.from), day(m.to))).join(" · ")}>
                            {ratio === 1 ? <Badge tone="success">{t.coverage.complete}</Badge> : ratio === 0 ? <Badge tone="neutral">{t.coverage.none}</Badge> : <Badge tone="warning">{t.coverage.partial(formatPercent(ratio, locale))}</Badge>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                <tr>
                  <td>
                    <b>{t.coverage.total}</b>
                  </td>
                  {coverage.map((c) => (
                    <td key={c.month}>
                      {c.complete ? <Badge tone="success">{t.coverage.complete}</Badge> : c.ratio === 0 ? <Badge tone="neutral">{t.coverage.none}</Badge> : <Badge tone="warning">{t.coverage.partial(formatPercent(c.ratio, locale))}</Badge>}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          ) : (
            <p className="ex-subtle">{t.coverage.noSources}</p>
          )}
          <div className="ex-row" style={{ gap: 16, flexWrap: "wrap" }}>
            <b style={{ fontSize: 13 }}>{t.coverage.required}</b>
            {sources.map((s) => (
              <Toggle
                key={s.key}
                checked={s.required}
                disabled={pending}
                onChange={(v) =>
                  start(async () => {
                    await setStatementsRequiredAction(s.key, v);
                    router.refresh();
                  })
                }
              >
                {s.label}
              </Toggle>
            ))}
          </div>
        </div>
      </section>

      <section className="ex-card">
        <div className="ex-card__head">
          <span className="ex-card__title">
            <History className="ex-ic ex-ic--sm" aria-hidden /> {t.history.title}
          </span>
        </div>
        {history.length === 0 ? (
          <EmptyState icon={<FileUp className="ex-ic ex-ic--lg" aria-hidden />} title={t.history.empty}>
            {t.history.emptyText}
          </EmptyState>
        ) : (
          <div className="ex-card__body" style={{ padding: 0, overflowX: "auto" }}>
            <table className="ex-table cm-table">
              <thead>
                <tr>
                  <th>{t.history.cols.date}</th>
                  <th>{t.history.cols.source}</th>
                  <th>{t.history.cols.file}</th>
                  <th>{t.history.cols.period}</th>
                  <th>{t.history.cols.lines}</th>
                  <th>{t.history.cols.status}</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id} className="cm-tr" data-testid="import-row" onClick={() => router.push(`/transactions/imports/${h.id}`)}>
                    <td>
                      <Link href={`/transactions/imports/${h.id}`}>{day(h.createdAt.slice(0, 10))}</Link>
                    </td>
                    <td>{labelOf(h.source)}</td>
                    <td className="cm-raw">{h.fileName}</td>
                    <td>{h.periodFrom && h.periodTo ? `${day(h.periodFrom)} → ${day(h.periodTo)}` : "—"}</td>
                    <td>{h.status === "draft" ? h.lineCount : t.history.counts((h.counts.matched ?? 0) + (h.counts.bill ?? 0), (h.counts.created ?? 0) + (h.counts.bill_created ?? 0) + (h.counts.occurrence ?? 0), h.counts.later ?? 0, h.counts.already ?? 0)}</td>
                    <td>
                      <Badge tone={h.status === "applied" ? (h.counts.later ? "warning" : "success") : h.status === "draft" ? "info" : "outline"}>{t.history.status[h.status]}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
