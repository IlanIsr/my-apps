"use client";

/**
 * Transactions › Imports (design `importsView`): the statement coverage by required account or card (six months at
 * a time, any earlier period reachable — REAL-035), the lines waiting for a decision with their filters (REAL-034)
 * and the import history. Every block is a collapsible section (REAL-038).
 */

import { ChevronLeft, ChevronRight, ClipboardCheck, FileUp, History, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState, useTransition } from "react";

import { monthEnd, monthStart } from "@/domain/dates";
import { formatDay, formatMonth, formatPercent } from "@/domain/format";
import { type Coverage, sourceStatus } from "@/domain/imports/coverage";
import { NO_PENDING_FILTER, type PendingFilters, activePendingFilters, filterPending, pendingQuery } from "@/domain/imports/pending";
import { LINE_KINDS, type LineKind } from "@/domain/imports/plan";
import { parseShekels } from "@/domain/money";

import { PageHeader } from "../../../_ui/PageHeader";
import { Button, Field, Select, TextInput } from "../../../_ui/controls";
import { Badge, EmptyState } from "../../../_ui/feedback";
import { useImportTexts } from "../../../_ui/import-texts";
import { Amount, type FigureTexts, usePrivacy } from "../../../_ui/privacy";
import { Section } from "../../../_ui/Section";
import { confirmRequirementStartAction, declarePastRequirementAction, endRequirementAction, requireStatementsAction } from "../actions";
import { useAppRouter } from "../../../_ui/navigation";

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
  /** Days covered by an imported statement before the (unconfirmed) start of the requirement — REAL-003. */
  importedBefore: { from: string; to: string } | null;
}

const TONE = { complete: "success", incomplete: "danger", undetermined: "outline", pending: "warning", unknown: "neutral" } as const;

/** One source's requirement periods and the explicit start / end controls. */
function Requirement({ s, today, day }: { s: SourceRow; today: string; day: (d: string) => string }) {
  const t = useImportTexts();
  const router = useAppRouter();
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
      {s.importedBefore ? (
        <div className="ex-row" style={{ gap: 8, flexBasis: "100%", alignItems: "center", flexWrap: "wrap" }} data-testid="imported-before">
          <Badge tone="warning">{t.coverage.statuses.undetermined}</Badge>
          <span className="ex-subtle" style={{ fontSize: 12, flex: "1 1 320px" }}>{t.coverage.importedBefore(day(s.importedBefore.from), day(s.importedBefore.to))}</span>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setPast({ from: s.importedBefore!.from, to: s.importedBefore!.to })}>
            {t.coverage.prefill}
          </Button>
        </div>
      ) : null}
      {s.periods.length ? (
        <div className="ex-row im-pastreq" style={{ gap: 6, flexBasis: "100%", alignItems: "center", flexWrap: "wrap" }}>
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
  kind: string;
  chargeDate?: string | null;
}

/** The pending lines with their filters: filtered at once in the browser, the filters kept in the URL (REAL-034, REAL-041). */
function PendingLines({ lines, sources, initial, fig, day }: { lines: PendingLineRow[]; sources: SourceRow[]; initial: PendingFilters; fig: FigureTexts; day: (d: string) => string }) {
  const t = useImportTexts();
  const p = t.pendingLines;
  const [f, setF] = useState<PendingFilters>(initial);
  const [amounts, setAmounts] = useState({ min: initial.min === null ? "" : String(initial.min / 100), max: initial.max === null ? "" : String(initial.max / 100) });
  const shown = useMemo(() => filterPending(lines, f), [lines, f]);
  const query = pendingQuery(f);
  // the URL follows the filters without navigating: a reload, the back button and a line's screen see the same list
  useEffect(() => {
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${query}${window.location.hash}`);
  }, [query]);
  const labelOf = (key: string) => sources.find((s) => s.key === key)?.label ?? "—";
  const kinds = LINE_KINDS.filter((k) => lines.some((l) => l.kind === k));
  const usedSources = sources.filter((s) => lines.some((l) => l.sourceKey === s.key));
  const amount = (side: "min" | "max", v: string) => {
    setAmounts({ ...amounts, [side]: v });
    const parsed = v.trim() ? parseShekels(v) : null;
    setF({ ...f, [side]: parsed !== null && parsed >= 0 ? parsed : null });
  };
  const active = activePendingFilters(f);
  return (
    <Section
      id="imp:pending"
      data-testid="pending-lines"
      title={p.title}
      iconNode={<ClipboardCheck className="ex-ic ex-ic--sm" aria-hidden />}
      count={lines.length ? (active ? p.count(shown.length, lines.length) : lines.length) : undefined}
      flush
    >
      {lines.length === 0 ? (
        <div className="ex-subtle" style={{ padding: 16 }}>
          {p.none}
        </div>
      ) : (
        <>
          <p className="ex-help" style={{ padding: "12px 16px 0" }}>
            {p.help}
          </p>
          <div className="ex-toolbar" role="search" aria-label={p.filters.title} data-testid="pending-filters">
            <Field label={p.filters.search}>
              <TextInput value={f.q} onChange={(q) => setF({ ...f, q })} placeholder={p.filters.searchPlaceholder} maxLength={80} />
            </Field>
            {usedSources.length > 1 ? (
              <Field label={p.filters.source}>
                <Select aria-label={p.filters.source} value={f.source ?? ""} onChange={(v) => setF({ ...f, source: v || null })} options={[{ key: "", label: p.filters.any }, ...usedSources.map((s) => ({ key: s.key, label: s.label }))]} />
              </Field>
            ) : null}
            <Field label={p.filters.from}>
              <TextInput type="date" value={f.from ?? ""} onChange={(v) => setF({ ...f, from: v || null })} />
            </Field>
            <Field label={p.filters.to}>
              <TextInput type="date" value={f.to ?? ""} onChange={(v) => setF({ ...f, to: v || null })} />
            </Field>
            {f.charge || lines.some((l) => l.chargeDate) ? (
              <Field label={p.filters.charge}>
                <TextInput type="date" value={f.charge ?? ""} onChange={(v) => setF({ ...f, charge: v || null })} />
              </Field>
            ) : null}
            <Field label={p.filters.min}>
              <TextInput inputMode="decimal" value={amounts.min} onChange={(v) => amount("min", v)} />
            </Field>
            <Field label={p.filters.max}>
              <TextInput inputMode="decimal" value={amounts.max} onChange={(v) => amount("max", v)} />
            </Field>
            <Field label={p.filters.sign}>
              <Select
                aria-label={p.filters.sign}
                value={f.sign ?? ""}
                onChange={(v) => setF({ ...f, sign: v === "debit" || v === "credit" ? v : null })}
                options={[
                  { key: "", label: p.filters.any },
                  { key: "debit", label: p.filters.debit },
                  { key: "credit", label: p.filters.credit },
                ]}
              />
            </Field>
            {kinds.length > 1 ? (
              <Field label={p.filters.kind}>
                <Select aria-label={p.filters.kind} value={f.kind ?? ""} onChange={(v) => setF({ ...f, kind: (v || null) as LineKind | null })} options={[{ key: "", label: p.filters.any }, ...kinds.map((k) => ({ key: k, label: t.kinds[k] }))]} />
              </Field>
            ) : null}
            <Button
              variant="ghost"
              disabled={!active}
              onClick={() => {
                setF(NO_PENDING_FILTER);
                setAmounts({ min: "", max: "" });
              }}
            >
              {p.filters.reset}
            </Button>
          </div>
          <p className="ex-listcount" role="status" data-testid="pending-count">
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
                    <th>{p.date}</th>
                    <th>{p.label}</th>
                    <th>{p.kindRead}</th>
                    <th>{t.history.cols.source}</th>
                    <th className="ex-num">{p.amount}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((l) => (
                    <tr key={l.id} className="cm-tr" data-testid="pending-line-row">
                      <td>
                        <Link href={`/transactions/imports/lines/${l.id}${query}`} aria-label={`${p.open} · ${l.description}`}>
                          {day(l.date)}
                        </Link>
                      </td>
                      <td>
                        <bdi dir="auto">{l.description}</bdi>
                      </td>
                      <td className="ex-subtle">{t.kinds[l.kind as LineKind] ?? l.kind}</td>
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
        </>
      )}
    </Section>
  );
}

export function ImportsView({
  history,
  coverage,
  coverageNav,
  outside = [],
  sources,
  pending,
  pendingLines = [],
  pendingFilters = NO_PENDING_FILTER,
  fig,
  today,
}: {
  history: HistoryRow[];
  coverage: Coverage[];
  /** The months before / after the six shown (null at the ends of the history) — REAL-035. */
  coverageNav?: { earlier: string | null; later: string | null };
  /** Accounts no statement is required for (cash, a meal card): named beside the coverage (D-045). */
  outside?: string[];
  sources: SourceRow[];
  pending: Record<string, number>;
  pendingLines?: PendingLineRow[];
  pendingFilters?: PendingFilters;
  fig: FigureTexts;
  today: string;
}) {
  const t = useImportTexts();
  const { locale } = usePrivacy();
  const day = (d: string) => formatDay(d, locale, { today, year: true });
  const labelOf = (key: string) => sources.find((s) => s.key === key)?.label ?? "—";
  const navTo = (month: string | null) => (month ? `/transactions/imports?cov=${month}` : null);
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

      <Section
        id="imp:coverage"
        data-testid="coverage"
        title={t.coverage.title}
        iconNode={<ShieldCheck className="ex-ic ex-ic--sm" aria-hidden />}
        summary={coverage.length ? `${formatMonth(coverage[0]!.month, locale)} – ${formatMonth(coverage.at(-1)!.month, locale)}` : undefined}
        tools={
          coverageNav ? (
            <span className="ex-monthnav" role="group" aria-label={t.coverage.period}>
              {navTo(coverageNav.earlier) ? (
                <Link className="ex-btn ex-btn--ghost ex-btn--sm ex-btn--icon" href={navTo(coverageNav.earlier)!} aria-label={t.coverage.earlier} title={t.coverage.earlier} scroll={false}>
                  <ChevronLeft className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
                </Link>
              ) : (
                <span className="ex-btn ex-btn--ghost ex-btn--sm ex-btn--icon" aria-disabled="true" title={t.coverage.earlier}>
                  <ChevronLeft className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
                </span>
              )}
              {navTo(coverageNav.later) ? (
                <Link className="ex-btn ex-btn--ghost ex-btn--sm ex-btn--icon" href={navTo(coverageNav.later)!} aria-label={t.coverage.later} title={t.coverage.later} scroll={false}>
                  <ChevronRight className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
                </Link>
              ) : (
                <span className="ex-btn ex-btn--ghost ex-btn--sm ex-btn--icon" aria-disabled="true" title={t.coverage.later}>
                  <ChevronRight className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
                </span>
              )}
            </span>
          ) : null
        }
      >
        <div className="ex-stack">
          <span className="ex-help">{t.coverage.text}</span>
          {outside.length ? (
            <span className="ex-help" data-testid="coverage-outside">
              {t.coverage.outside(outside.join(", "))}
            </span>
          ) : null}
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
                          // one order for a source's cell and for the month's total (REAL-004)
                          const st = x ? sourceStatus(x) : "not_applicable";
                          if (st === "undetermined" || st === "not_applicable")
                            return (
                              <td key={c.month} title={st === "undetermined" ? t.coverage.undeterminedHelp : undefined}>
                                <Badge tone="outline">{t.coverage.statuses[st]}</Badge>
                              </td>
                            );
                          return (
                            <td key={c.month} title={x!.missing.map((m) => t.coverage.missing(day(m.from), day(m.to))).join(" · ")}>
                              <Badge tone={TONE[st]}>{st === "complete" ? t.coverage.statuses.complete : `${t.coverage.statuses[st]} · ${formatPercent(x!.covered / x!.applicable, locale)}`}</Badge>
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
                      <td key={c.month}>
                        {pending[c.month] ? (
                          <Link href={`/transactions/imports?from=${monthStart(c.month)}&to=${monthEnd(c.month)}#pending`} scroll={false}>
                            <Badge tone="warning">{pending[c.month]}</Badge>
                          </Link>
                        ) : (
                          "—"
                        )}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          ) : (
            <p className="ex-subtle">{t.coverage.noSources}</p>
          )}
          <span className="ex-help">{t.coverage.legend}</span>
          <div className="ex-stack" style={{ gap: 6 }}>
            <b style={{ fontSize: 13 }}>{t.coverage.required}</b>
            <span className="ex-help">{t.coverage.requireHelp}</span>
            {sources.map((s) => (
              <Requirement key={s.key} s={s} today={today} day={day} />
            ))}
          </div>
        </div>
      </Section>

      {/* FW-09: lines left « later », each reconciled on its own (no re-import) */}
      <PendingLines key={pendingQuery(pendingFilters)} lines={pendingLines} sources={sources} initial={pendingFilters} fig={fig} day={day} />

      <Section id="imp:history" title={t.history.title} iconNode={<History className="ex-ic ex-ic--sm" aria-hidden />} count={history.length || undefined} flush>
        {history.length === 0 ? (
          <EmptyState icon={<FileUp className="ex-ic ex-ic--lg" aria-hidden />} title={t.history.empty}>
            {t.history.emptyText}
          </EmptyState>
        ) : (
          <div style={{ overflowX: "auto" }}>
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
      </Section>
    </div>
  );
}
