"use client";

/**
 * Transactions › Imports (design `importsView`): the import history and the
 * statement coverage of the last months, by required account or card.
 */

import { ClipboardCheck, FileUp, History } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { formatDay, formatMonth, formatPercent } from "@/domain/format";
import type { Coverage } from "@/domain/imports/coverage";

import { PageHeader } from "../../../_ui/PageHeader";
import { Button, TextInput } from "../../../_ui/controls";
import { Badge, EmptyState } from "../../../_ui/feedback";
import { useImportTexts } from "../../../_ui/import-texts";
import { Amount, type FigureTexts, usePrivacy } from "../../../_ui/privacy";
import { confirmRequirementStartAction, declarePastRequirementAction, endRequirementAction, requireStatementsAction } from "../actions";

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
  /** Requirement periods (history), oldest first. */
  periods: { from: string; to: string | null; startConfirmed: boolean }[];
}

const TONE = { complete: "success", incomplete: "danger", undetermined: "outline", pending: "warning", unknown: "neutral" } as const;

/** One source's requirement periods and the explicit start / end controls. */
function Requirement({ s, today, day }: { s: SourceRow; today: string; day: (d: string) => string }) {
  const t = useImportTexts();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [date, setDate] = useState(today);
  const [past, setPast] = useState<{ from: string; to: string }>({ from: "", to: "" });
  const [error, setError] = useState<string | null>(null);
  const open = s.periods.find((p) => p.to === null);
  const first = s.periods[0];
  const run = (f: () => Promise<{ ok: boolean }>) =>
    start(async () => {
      const r = await f();
      setError(r.ok ? null : t.coverage.overlap);
      router.refresh();
    });
  return (
    <div className="ex-row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }} data-testid="requirement">
      <span style={{ minWidth: 160 }}>{s.label}</span>
      <span className="ex-subtle" style={{ fontSize: 12 }}>
        {s.periods.length ? s.periods.map((p) => (p.to ? t.coverage.between(day(p.from), day(p.to)) : t.coverage.since(day(p.from)))).join(" · ") : t.coverage.notRequired}
        {first && !first.startConfirmed ? ` — ${t.coverage.addedOn}` : ""}
      </span>
      <span style={{ flex: 1 }} />
      <span style={{ width: 150 }}>
        <TextInput type="date" value={date} onChange={setDate} aria-label={`${t.coverage.date} · ${s.label}`} />
      </span>
      <Button
        size="sm"
        variant="secondary"
        disabled={pending || !date}
        onClick={() =>
          start(async () => {
            await requireStatementsAction(s.key, date);
            router.refresh();
          })
        }
      >
        {t.coverage.require}
      </Button>
      {open ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={pending || !date}
          onClick={() =>
            start(async () => {
              await endRequirementAction(s.key, date);
              router.refresh();
            })
          }
        >
          {t.coverage.end}
        </Button>
      ) : null}
      {first && !first.startConfirmed ? (
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => confirmRequirementStartAction(s.key))}>
          {t.coverage.confirmStart(day(first.from))}
        </Button>
      ) : null}
      {s.periods.length ? (
        <div className="ex-row" style={{ gap: 6, flexBasis: "100%", alignItems: "center", flexWrap: "wrap", paddingInlineStart: 168 }}>
          <span className="ex-subtle" style={{ fontSize: 12 }}>{t.coverage.pastPeriod}</span>
          <span style={{ width: 140 }}>
            <TextInput type="date" value={past.from} onChange={(v) => setPast({ ...past, from: v })} aria-label={`${t.coverage.pastFrom} · ${s.label}`} />
          </span>
          <span style={{ width: 140 }}>
            <TextInput type="date" value={past.to} onChange={(v) => setPast({ ...past, to: v })} aria-label={`${t.coverage.pastTo} · ${s.label}`} />
          </span>
          <Button size="sm" variant="ghost" disabled={pending || !past.from || !past.to} onClick={() => run(() => declarePastRequirementAction(s.key, past.from, past.to))}>
            {t.coverage.addPast}
          </Button>
          {error ? <span style={{ color: "var(--danger)", fontSize: 12 }}>{error}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

export interface PendingLineRow {
  id: string;
  date: string;
  amount: number;
  description: string;
  sourceKey: string;
}

export function ImportsView({ history, coverage, sources, pending, pendingLines = [], fig, today }: { history: HistoryRow[]; coverage: Coverage[]; sources: SourceRow[]; pending: Record<string, number>; pendingLines?: PendingLineRow[]; fig: FigureTexts; today: string }) {
  const t = useImportTexts();
  const { locale } = usePrivacy();
  const day = (d: string) => formatDay(d, locale, { today, year: true });
  const labelOf = (key: string) => sources.find((s) => s.key === key)?.label ?? "—";
  return (
    <div className="ov-page">
      <PageHeader
        band={false}
        title={t.title}
        actions={
          <Link href="/transactions/imports/new" className="ex-btn ex-btn--primary ex-btn--sm">
            <FileUp className="ex-ic ex-ic--sm" aria-hidden />
            {t.newImport}
          </Link>
        }
      />

      <section className="ex-card" style={{ marginBottom: 14 }} data-testid="coverage">
        <div className="ex-card__head">
          <span className="ex-card__title">{t.coverage.title}</span>
        </div>
        <div className="ex-card__body ex-stack">
          <span className="ex-help">{t.coverage.text}</span>
          {sources.some((s) => s.periods.length) ? (
            <div style={{ overflowX: "auto" }}>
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
                    .filter((s) => s.periods.length)
                    .map((s) => (
                      <tr key={s.key}>
                        <td>{s.label}</td>
                        {coverage.map((c) => {
                          const x = c.sources.find((y) => y.key === s.key);
                          if (x && !x.applicable && x.undetermined) return <td key={c.month} title={t.coverage.undeterminedHelp}><Badge tone="outline">{t.coverage.statuses.undetermined}</Badge></td>;
                          if (!x || !x.applicable) return <td key={c.month}><Badge tone="outline">{t.coverage.statuses.not_applicable}</Badge></td>;
                          const st = x.missing.length ? "incomplete" : x.unknown.length ? "pending" : "complete";
                          return (
                            <td key={c.month} title={x.missing.map((m) => t.coverage.missing(day(m.from), day(m.to))).join(" · ")}>
                              <Badge tone={TONE[st]}>{st === "complete" ? t.coverage.statuses.complete : `${t.coverage.statuses[st]} · ${formatPercent(x.covered / x.applicable, locale)}`}</Badge>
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
                      <td key={c.month} data-testid={`coverage-${c.month}`}>
                        <Badge tone={TONE[c.status]}>{t.coverage.statuses[c.status]}</Badge>
                      </td>
                    ))}
                  </tr>
                  <tr title={t.coverage.pendingLinesHelp}>
                    <td>{t.coverage.pendingLines}</td>
                    {coverage.map((c) => (
                      <td key={c.month}>{pending[c.month] ? <Badge tone="warning">{pending[c.month]}</Badge> : "—"}</td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          ) : (
            <p className="ex-subtle">{t.coverage.noSources}</p>
          )}
          <div className="ex-stack" style={{ gap: 6 }}>
            <b style={{ fontSize: 13 }}>{t.coverage.required}</b>
            <span className="ex-help">{t.coverage.requireHelp}</span>
            {sources.map((s) => (
              <Requirement key={s.key} s={s} today={today} day={day} />
            ))}
          </div>
        </div>
      </section>

      {/* FW-09: lines left « later », each reconciled on its own (no re-import) */}
      <section className="ex-card" id="pending" style={{ marginBottom: 14 }} data-testid="pending-lines">
        <div className="ex-card__head">
          <span className="ex-card__title">
            <ClipboardCheck className="ex-ic ex-ic--sm" aria-hidden /> {t.pendingLines.title}
          </span>
          {pendingLines.length ? <Badge tone="warning">{pendingLines.length}</Badge> : null}
        </div>
        {pendingLines.length === 0 ? (
          <div className="ex-card__body ex-subtle">{t.pendingLines.none}</div>
        ) : (
          <div className="ex-card__body" style={{ padding: 0, overflowX: "auto" }}>
            <p className="ex-help" style={{ padding: "8px 16px 0" }}>
              {t.pendingLines.help}
            </p>
            <table className="ex-table cm-table">
              <thead>
                <tr>
                  <th>{t.history.cols.date}</th>
                  <th>{t.pendingLines.label}</th>
                  <th>{t.history.cols.source}</th>
                  <th className="ex-num">{t.pendingLines.amount}</th>
                </tr>
              </thead>
              <tbody>
                {pendingLines.map((l) => (
                  <tr key={l.id} className="cm-tr" data-testid="pending-line-row">
                    <td>
                      <Link href={`/transactions/imports/lines/${l.id}`} aria-label={`${t.pendingLines.open} · ${l.description}`}>
                        {day(l.date)}
                      </Link>
                    </td>
                    <td>
                      <bdi dir="auto">{l.description}</bdi>
                    </td>
                    <td>{labelOf(l.sourceKey)}</td>
                    <td className="ex-num">
                      <Amount value={l.amount} t={fig} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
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
                  <tr key={h.id} className="cm-tr" data-testid="import-row">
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
