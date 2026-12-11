"use client";

/**
 * Statistiques › Vue d'ensemble (IMPL_REF §1, §6.1). Critical alerts are
 * always shown above the KPIs, whatever the layout. KPIs and widgets follow
 * the user's layout (preferences, same on every device); « Personnaliser »
 * reorders, hides, picks KPIs, pins analyses and resets. Every figure comes
 * from the server; nothing is recomputed here.
 */

import { ChevronDown, ChevronRight, ChevronUp, Eye, EyeOff, LayoutGrid, OctagonAlert, Pin, ReceiptText, RotateCcw } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState, useTransition } from "react";

import { commitmentLabel } from "@/domain/commitments";
import { type IsoDate, monthOf } from "@/domain/dates";
import { formatDay, formatMonth } from "@/domain/format";
import { LATER_WIDGETS, type WidgetId, WIDGETS } from "@/domain/stats/dashboard";
import { operationHref, registerHref } from "@/domain/stats/drill";
import { KPI_KEYS, type Kpi } from "@/domain/stats/kpis";
import type { AnalysisConfigStored } from "@/server/analyses";
import type { AnalysisResult } from "@/domain/stats/analysis";
import type { overview } from "@/server/stats";

import { Button, Checkbox } from "../../_ui/controls";
import { useCollapsed, SectionToggle } from "../../_ui/Section";
import { Alert, Badge, ConfirmDialog, EmptyState } from "../../_ui/feedback";
import { Amount, Percent, Sensitive, usePrivacy } from "../../_ui/privacy";
import { useStatsTexts } from "../../_ui/stats-texts";
import { changeLayoutAction, pinAnalysisAction } from "../actions";
import { AnalysisChart } from "./AnalysisChart";
import { ColumnChart, CumulativeChart, Delta, Fill, HBars, PeriodBar, useGroupLabel, shortMonth } from "./kit";
import { useAppRouter } from "../../_ui/navigation";

type Data = Awaited<ReturnType<typeof overview>>;
type Figure = { masked: string; unknown: string };
export interface PinnedAnalysis {
  id: string;
  name: string;
  config: AnalysisConfigStored;
  from: IsoDate;
  to: IsoDate;
  result: AnalysisResult;
}

export interface ProjectionWidget {
  scenario: "optimistic" | "realistic" | "conservative";
  reliability: "reliable" | "reduced" | "unreliable";
  firstNegative: IsoDate | null;
  /** D-027: what the projection establishes about negative periods. */
  outlook: { status: "none" | "some" | "partial" | "unknown"; unknownMonths: string[] };
  start: number | null;
  rows: { month: string; partial: boolean; liquidityEnd: number | null; low: { amount: number; date: IsoDate } | null }[];
}

export function OverviewView({
  data,
  labels,
  figure,
  analyses,
  pinned,
  projection,
  upcoming,
}: {
  data: Data;
  labels: Record<string, string>;
  figure: Figure;
  analyses: { id: string; name: string; pinned: boolean }[];
  pinned: PinnedAnalysis[];
  projection: ProjectionWidget | null;
  /** REAL-005: every known movement of the next 30 days (the projection's own flows), overdue planned operations first. */
  upcoming: UpcomingWidget[] | null;
}) {
  const t = useStatsTexts();
  const router = useAppRouter();
  const [pending, start] = useTransition();
  const [customize, setCustomize] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reset, setReset] = useState(false);
  const [pinMenu, setPinMenu] = useState(false);
  const l = data.layout;
  const change = (c: Parameters<typeof changeLayoutAction>[0]) =>
    start(async () => {
      const r = await changeLayoutAction(c);
      setError(r.ok ? null : c.op === "toggle-kpi" ? t.customize.lastKpi : null);
      router.refresh();
    });
  const visible = l.order.filter((k) => !l.hidden.includes(k) && (k.startsWith("pin:") ? pinned.some((p) => `pin:${p.id}` === k) : !LATER_WIDGETS[k as WidgetId]));
  const hidden = l.order.filter((k) => l.hidden.includes(k) && (!k.startsWith("pin:") || analyses.some((a) => `pin:${a.id}` === k)));
  if (data.frame.historyStart === null) {
    // nothing recorded yet: no figure is shown as 0
    return (
      <EmptyState
        icon={<LayoutGrid className="ex-ic ex-ic--lg" />}
        title={t.empty.title}
        actions={
          <>
            <Link className="ex-btn ex-btn--primary" href="/transactions">
              {t.empty.add}
            </Link>
            <Link className="ex-btn ex-btn--secondary" href="/transactions/imports/new">
              {t.empty.import}
            </Link>
          </>
        }
      >
        {t.empty.text}
      </EmptyState>
    );
  }
  return (
    <>
      <PeriodBar frame={data.frame} />
      {data.alerts.length ? <AlertsStrip alerts={data.alerts} /> : null}
      {customize ? (
        <div className="ex-alert ex-alert--info" style={{ marginBottom: 12 }}>
          <LayoutGrid className="ex-ic" aria-hidden />
          <div className="ex-alert__body">
            <div className="ex-alert__title">{t.customize.title}</div>
            {t.customize.text}
          </div>
        </div>
      ) : null}
      {customize ? (
        <section className="ex-card" style={{ marginBottom: 12 }}>
          <div className="ex-card__head">
            <span className="ex-card__title">{t.customize.kpis}</span>
          </div>
          <div className="ex-card__body" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 4 }}>
            {KPI_KEYS.map((k) => {
              const on = l.kpis.includes(k);
              return (
                <div key={k} className="ex-row" style={{ gap: 4, alignItems: "center" }}>
                  <Checkbox checked={on} onChange={() => change({ op: "toggle-kpi", key: k })}>
                    {t.kpis[k].label}
                  </Checkbox>
                  {on ? (
                    <>
                      <Button size="sm" variant="ghost" iconOnly icon={<ChevronUp className="ex-ic ex-ic--sm" />} label={`${t.customize.up} · ${t.kpis[k].label}`} disabled={pending || l.kpis.indexOf(k) === 0} onClick={() => change({ op: "move-kpi", key: k, delta: -1 })} />
                      <Button size="sm" variant="ghost" iconOnly icon={<ChevronDown className="ex-ic ex-ic--sm" />} label={`${t.customize.down} · ${t.kpis[k].label}`} disabled={pending || l.kpis.indexOf(k) === l.kpis.length - 1} onClick={() => change({ op: "move-kpi", key: k, delta: 1 })} />
                    </>
                  ) : null}
                </div>
              );
            })}
          </div>
          {error ? <div className="ex-card__foot"><Alert severity="warning">{error}</Alert></div> : null}
        </section>
      ) : null}
      <KpiRow kpis={data.kpis} figure={figure} today={data.frame.today} />
      <div className="ex-coll-tools" style={{ margin: "14px 0 8px", display: "flex", gap: 8, alignItems: "center" }}>
        <span className="ex-subtle" style={{ fontSize: 12, marginInlineEnd: "auto" }}>
          {data.pendingLines ? t.state.pendingLines(data.pendingLines) : null}
        </span>
        <Button size="sm" variant={customize ? "primary" : "secondary"} onClick={() => setCustomize(!customize)}>
          <LayoutGrid className="ex-ic ex-ic--sm" />
          {customize ? t.customize.done : t.customize.open}
        </Button>
      </div>
      <div className="ex-dash">
        {visible.map((k, i) => (
          <Widget key={k} id={k} data={data} labels={labels} figure={figure} pinned={pinned} projection={projection} upcoming={upcoming} customize={customize} first={i === 0} last={i === visible.length - 1} onChange={change} pending={pending} />
        ))}
      </div>
      {customize ? (
        <div className="ex-tray" style={{ marginTop: 16 }}>
          <b style={{ fontSize: 13 }}>{t.customize.hidden}</b>
          {hidden.length
            ? hidden.map((k) => (
                <button key={k} type="button" className="ex-chip" disabled={pending || (!k.startsWith("pin:") && !!LATER_WIDGETS[k as WidgetId])} title={!k.startsWith("pin:") && LATER_WIDGETS[k as WidgetId] ? t.customize.later(LATER_WIDGETS[k as WidgetId]!) : undefined} onClick={() => change({ op: "hide", key: k, hidden: false })}>
                  <Eye className="ex-ic ex-ic--sm" aria-hidden />
                  {k.startsWith("pin:") ? (analyses.find((a) => `pin:${a.id}` === k)?.name ?? k) : t.widgets[k as WidgetId]}
                </button>
              ))
            : <span className="ex-subtle">{t.customize.none}</span>}
          {WIDGETS.filter((w) => LATER_WIDGETS[w] && !l.hidden.includes(w)).map((w) => (
            <span key={w} className="ex-chip ov-unavail" title={t.customize.later(LATER_WIDGETS[w]!)}>
              {t.widgets[w]} · {t.customize.later(LATER_WIDGETS[w]!)}
            </span>
          ))}
          <span className="ex-filterbar__sep" />
          <Button size="sm" variant="ghost" onClick={() => setPinMenu(!pinMenu)}>
            <Pin className="ex-ic ex-ic--sm" />
            {t.customize.pin}
          </Button>
          <span style={{ flex: 1 }} />
          <Button size="sm" variant="ghost" onClick={() => setReset(true)}>
            <RotateCcw className="ex-ic ex-ic--sm" />
            {t.customize.reset}
          </Button>
          {pinMenu ? (
            <div className="ex-card" style={{ flexBasis: "100%", maxWidth: 420 }}>
              <div className="ex-card__body ex-stack" style={{ gap: 4, padding: 8 }}>
                {analyses.length ? (
                  analyses.map((a) => (
                    <Checkbox
                      key={a.id}
                      checked={a.pinned}
                      onChange={(v) =>
                        start(async () => {
                          await pinAnalysisAction(a.id, v);
                          router.refresh();
                        })
                      }
                    >
                      {a.name}
                    </Checkbox>
                  ))
                ) : (
                  <span className="ex-subtle">{t.customize.noAnalyses}</span>
                )}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      <ConfirmDialog
        isOpen={reset}
        title={t.customize.reset}
        confirmLabel={t.customize.resetConfirm}
        cancelLabel={t.cancel}
        onClose={() => setReset(false)}
        onConfirm={() => {
          setReset(false);
          change({ op: "reset" });
        }}
      >
        {t.customize.resetText}
      </ConfirmDialog>
    </>
  );
}

function AlertsStrip({ alerts }: { alerts: Data["alerts"] }) {
  const t = useStatsTexts();
  const { level, locale } = usePrivacy();
  return (
    <div className="ov-alerts" role="region" aria-label={t.alerts.label}>
      <OctagonAlert className="ex-ic" aria-hidden />
      <div className="ov-alerts__items">
        {alerts.map((a, i) => (
          <Link key={i} href={a.href} className="ov-alerts__item">
            {a.kind === "negative-projection"
              ? t.alerts["negative-projection"](a.subject, level === "visible" && a.amount !== null ? `${(a.amount / 100).toLocaleString(locale)} ₪` : "•••")
              : a.kind === "stale-closing"
                ? t.alerts["stale-closing"](a.subject.split(", ").map((m) => formatMonth(m, locale)).join(", "))
                : t.alerts["missing-statements"]}
          </Link>
        ))}
      </div>
    </div>
  );
}

// ───────────────────────────── KPIs ─────────────────────────────

function KpiRow({ kpis, figure, today }: { kpis: Kpi[]; figure: Figure; today: string }) {
  const t = useStatsTexts();
  return (
    <div className="ov-kpis" style={{ ["--n" as string]: String(kpis.length) }}>
      {kpis.map((k) => {
        const body = (
          <>
            <span className="ex-kpi__label">{t.kpis[k.key].label}</span>
            <span className={`ex-kpi__value ${k.key === "net" ? "ex-kpi__value--xl" : ""}`}>
              <Amount value={k.value} t={figure} whole estimated={k.quality === "estimated"} direction={k.key === "income" ? "in" : undefined} sign={k.key === "flow" || k.key === "budget" || k.key === "savings" ? "always" : undefined} className={(k.value ?? 0) < 0 ? "ex-amt--neg" : ""} none={k.meta.none ? t.widgets.noAllocation : undefined} />
            </span>
            <span className="ex-kpi__meta">
              <KpiMeta k={k} figure={figure} today={today} />
            </span>
            {k.href ? <ChevronRight className="ex-ic ex-ic--sm ex-kpi__go" aria-hidden /> : null}
          </>
        );
        return k.href ? (
          <Link key={k.key} href={k.href} className="ex-kpi ex-kpi--link" title={t.kpis[k.key].info}>
            {body}
          </Link>
        ) : (
          <div key={k.key} className="ex-kpi" title={t.kpis[k.key].info}>
            {body}
          </div>
        );
      })}
    </div>
  );
}

function money(v: number | null | undefined, figure: Figure): ReactNode {
  return <Amount value={v ?? null} t={figure} whole />;
}

function KpiMeta({ k, figure, today }: { k: Kpi; figure: Figure; today: string }) {
  const t = useStatsTexts();
  const { locale } = usePrivacy();
  const m = k.meta as Record<string, number | string | null>;
  const qBadge = k.quality === "provisional" || k.quality === "incomplete" || k.quality === "unverified" ? <Badge tone={k.quality === "incomplete" ? "warning" : "outline"}>{t.quality[k.quality]}</Badge> : null;
  const cmp = k.compare ? (
    k.compare.quality.state === "unavailable" ? (
      <span title={k.compare.quality.reason === "no-history" ? t.compare.noHistory : t.compare.unavailable}>{t.compare.unavailable}</span>
    ) : (
      <>
        <Delta ratio={k.compare.ratio} goodWhenUp={k.key !== "net" && k.key !== "gross"} t={figure} />
        {k.compare.quality.state === "unverified" ? <span title={t.compare.unverified}>*</span> : null}
        {k.compare.quality.state === "limited" ? <span title={`${t.compare.limited} — ${t.compare.gaps(k.compare.quality.gaps.pendingLines, k.compare.quality.gaps.unreconciled !== 0)}`}>⚠</span> : null}
      </>
    )
  ) : null;
  switch (k.key) {
    case "net":
      return (
        <>
          {cmp}
          {typeof m.unknownSettlement === "number" && m.unknownSettlement !== 0 ? (
            <Fill text={(x) => t.kpiMeta.unknownSettlement(x, Number(m.unknownCount))}>{money(Number(m.unknownSettlement), figure)}</Fill>
          ) : (
            <Fill text={t.kpiMeta.gross}>{money(Number(m.gross), figure)}</Fill>
          )}
          {qBadge}
        </>
      );
    case "gross":
      return (
        <>
          {cmp}
          <Fill text={t.kpiMeta.refunds}>{money(Number(m.refunds), figure)}</Fill>
        </>
      );
    case "income":
      return (
        <>
          {cmp}
          {qBadge}
        </>
      );
    case "budget":
      return m.configured ? (
        <>
          <Fill text={t.kpiMeta.budgeted}>{money(Number(m.budgeted), figure)}</Fill>
          {Number(m.months) > 1 ? <span>{t.kpiMeta.months(Number(m.months))}</span> : <Badge tone={(k.value ?? 0) < 0 ? "danger" : "success"}>{(k.value ?? 0) < 0 ? t.kpiMeta.deficit : t.kpiMeta.surplus}</Badge>}
          {qBadge}
        </>
      ) : (
        <span>{t.kpiMeta.noBudget}</span>
      );
    case "savings":
      return (
        <>
          {m.rate === null ? null : (
            <Fill text={t.kpiMeta.rate}>
              <Percent ratio={Number(m.rate)} t={figure} />
            </Fill>
          )}
          {qBadge}
        </>
      );
    case "flow":
      return (
        <>
          <span>{t.kpiMeta.flowHelp}</span>
          {Number(m.expected) ? (
            <Fill text={t.kpiMeta.flowExpected}>{money(Number(m.expected), figure)}</Fill>
          ) : null}
        </>
      );
    case "daily":
      return (
        <>
          <Sensitive t={figure}>
            <span>{t.kpiMeta.days(Number(m.days), Number(m.purchases))}</span>
          </Sensitive>
        </>
      );
    case "liquidity":
    case "cash":
    case "actual":
      return (
        <>
          {k.value === null ? <span>{t.kpiMeta.neverDeclared}</span> : null}
          {m.asOf && m.asOf !== today ? <span>{t.kpiMeta.asOf(formatDay(String(m.asOf), locale, { today, year: true }))}</span> : null}
          {m.estimated !== undefined && m.estimated !== null ? (
            <Fill text={t.kpiMeta.estimate}>
              <Amount value={Number(m.estimated)} t={figure} whole estimated />
            </Fill>
          ) : null}
          {m.reliability && m.reliability !== "complete" ? <Badge tone="warning">{t.finances.reliability[m.reliability as "partial" | "unreliable"]}</Badge> : null}
          {m.projected !== undefined && m.projected !== null ? (
            <Fill text={t.kpiMeta.projected}>
              <Amount value={Number(m.projected)} t={figure} whole estimated />
            </Fill>
          ) : null}
          {Number(m.undeclared) ? <Badge tone="warning">{t.kpiMeta.undeclared(Number(m.undeclared))}</Badge> : null}
          {m.freshness === "attention" || m.freshness === "old" ? <Badge tone="warning">{t.kpiMeta.declaredAgo(Number(m.oldestDays))}</Badge> : null}
        </>
      );
    case "debt":
      return (
        <>
          {Number(m.repaid) ? (
            <Fill text={t.kpiMeta.repaid}>{money(Number(m.repaid), figure)}</Fill>
          ) : null}
          {Number(m.unknown) ? <Badge tone="warning">{t.kpiMeta.unknownDebt(Number(m.unknown))}</Badge> : null}
        </>
      );
    case "commit":
      return m.ratio === null ? null : (
        <Fill text={t.kpiMeta.ofIncome}>
          <Percent ratio={Number(m.ratio)} t={figure} />
        </Fill>
      );
    default:
      return null;
  }
}

// ───────────────────────────── widgets ─────────────────────────────

/** Widgets that describe today and what comes next, whatever period the bar shows (REAL-007). */
const NOW_WIDGETS: ReadonlySet<string> = new Set(["upcoming", "recent", "projection"]);

function Widget({
  id,
  data,
  labels,
  figure,
  pinned,
  projection,
  upcoming,
  customize,
  first,
  last,
  onChange,
  pending,
}: {
  id: string;
  data: Data;
  labels: Record<string, string>;
  figure: Figure;
  pinned: PinnedAnalysis[];
  projection: ProjectionWidget | null;
  upcoming: UpcomingWidget[] | null;
  customize: boolean;
  first: boolean;
  last: boolean;
  onChange: (c: Parameters<typeof changeLayoutAction>[0]) => void;
  pending: boolean;
}) {
  const t = useStatsTexts();
  const [collapsed, toggleCollapsed] = useCollapsed(`ov:${id.replace(/^pin:/, "pin-")}`);
  const router = useAppRouter();
  const [, start] = useTransition();
  const pin = id.startsWith("pin:") ? pinned.find((p) => `pin:${p.id}` === id) : null;
  const title = pin ? pin.name : t.widgets[id as WidgetId];
  const span2 = id === "budgets" || id === "trend";
  const tools = customize ? (
    <span className="ex-widget__tools">
      <Button size="sm" variant="ghost" iconOnly icon={<ChevronUp className="ex-ic ex-ic--sm" />} label={`${t.customize.up} · ${title}`} disabled={pending || first} onClick={() => onChange({ op: "move-widget", key: id, delta: -1 })} />
      <Button size="sm" variant="ghost" iconOnly icon={<ChevronDown className="ex-ic ex-ic--sm" />} label={`${t.customize.down} · ${title}`} disabled={pending || last} onClick={() => onChange({ op: "move-widget", key: id, delta: 1 })} />
      <Button size="sm" variant="ghost" iconOnly icon={<EyeOff className="ex-ic ex-ic--sm" />} label={`${t.customize.hide} · ${title}`} disabled={pending} onClick={() => onChange({ op: "hide", key: id, hidden: true })} />
    </span>
  ) : null;
  return (
    <section className={`ex-card ov-w ${span2 ? "ex-span-2" : ""} ${customize ? "ex-widget--editing" : ""}`} data-w={id}>
      <div className="ex-card__head cm-sect__head">
        <SectionToggle closed={collapsed} onToggle={toggleCollapsed} labels={{ expand: t.customize.expand, collapse: t.customize.collapse }}>
          <span className="ex-card__title">
            {pin ? <Pin className="ex-ic ex-ic--sm" aria-hidden /> : null} {title}
          </span>
          {/* REAL-007: what looks ahead or at the latest entries does not follow the period of the bar — it says so */}
          {NOW_WIDGETS.has(id) ? <span className="cm-sect__count" data-testid="scope-now">{t.widgets.scopeNow}</span> : null}
        </SectionToggle>
        {tools}
      </div>
      {collapsed ? null : (
        <div className="ex-card__body" style={id === "recent" ? { padding: 0 } : undefined}>
          {pin ? (
            <>
              <AnalysisChart result={pin.result} config={pin.config} labels={labels} figure={figure} top={6} compact />
              <div className="ex-row" style={{ justifyContent: "space-between", marginTop: 8 }}>
                <Link className="ex-btn ex-btn--link" href={`/statistics/analysis?open=${pin.id}`}>
                  {t.widgets.openAnalysis}
                </Link>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    start(async () => {
                      await pinAnalysisAction(pin.id, false);
                      router.refresh();
                    })
                  }
                >
                  <Pin className="ex-ic ex-ic--sm" />
                  {t.widgets.unpin}
                </Button>
              </div>
            </>
          ) : (
            <WidgetBody id={id as WidgetId} data={data} labels={labels} figure={figure} projection={projection} upcoming={upcoming} />
          )}
        </div>
      )}
    </section>
  );
}

/** One known movement to come (`server/projections` `UpcomingItem`, as the client receives it). */
export interface UpcomingWidget {
  id: string;
  label: string;
  kind: "income" | "fixed" | "loan" | "debt" | "installment" | "card" | "receivable" | "other";
  txKind: string | null;
  date: string;
  amount: number | null;
  certainty: "known" | "estimated";
  state: "upcoming" | "awaiting" | "due" | "overdue";
  href: string;
}

function WidgetBody({ id, data, labels, figure, projection, upcoming }: { id: WidgetId; data: Data; labels: Record<string, string>; figure: Figure; projection: ProjectionWidget | null; upcoming: UpcomingWidget[] | null }) {
  const t = useStatsTexts();
  const { locale } = usePrivacy();
  const label = useGroupLabel(labels);
  const w = data.widgets;
  const f = data.frame;
  const drill = { from: f.period.from, to: f.period.through, perspective: f.query.perspective };
  const day = (d: IsoDate) => formatDay(d, locale, { today: f.today });
  switch (id) {
    case "categories": {
      const c = w.categories;
      if (!c || !c.groups.length) return <p className="ex-subtle">{t.expenses.empty}</p>;
      const groups = c.groups.map((g) => ({ key: g.key, sum: g.sum, previous: g.previous }));
      return (
        <div className="ex-stack" style={{ gap: 8 }}>
          <HBars groups={groups} total={c.total} label={label} drill={drill} top={5} figure={figure} />
          {f.query.perspective === "settlement" && c.unknown.sum ? (
            <Alert severity="warning">
              <Fill text={(x) => t.widgets.unknownNote(x, c.unknown.transactions)}>
                <Amount value={c.unknown.sum} t={figure} whole />
              </Fill>
            </Alert>
          ) : null}
          <Link className="ex-btn ex-btn--link" href={`/statistics/expenses?period=${f.query.period.key}&compare=${f.query.compare}&perspective=${f.query.perspective}`}>
            {t.widgets.expensesAll}
          </Link>
        </div>
      );
    }
    case "merchants": {
      const m = w.merchants;
      if (!m || !m.groups.length) return <p className="ex-subtle">{t.expenses.empty}</p>;
      return (
        <div className="ex-stack" style={{ gap: 8 }}>
          <HBars groups={m.groups.map((g) => ({ key: g.key, sum: g.sum }))} total={m.total} label={label} drill={drill} top={6} figure={figure} />
          {m.more ? <span className="ex-subtle" style={{ fontSize: 12 }}>{t.widgets.more(m.more)}</span> : null}
          <Link className="ex-btn ex-btn--link" href="/commerce/stores">
            {t.widgets.merchantsAll}
          </Link>
        </div>
      );
    }
    case "trend": {
      const tr = w.trend;
      if (!tr) return null;
      if (tr.kind === "daily") {
        return (
          <div className="ex-stack" style={{ gap: 6 }}>
            <CumulativeChart current={tr.current} compare={tr.compare} days={tr.days} elapsed={tr.elapsed} caption={t.widgets.trend} legend={{ current: t.widgets.trendCurrent, previous: t.widgets.trendPrevious, today: t.widgets.today }} />
            {f.comparison && !tr.compare ? <span className="ex-subtle" style={{ fontSize: 12 }}>{t.widgets.noComparison}</span> : null}
          </div>
        );
      }
      return (
        <div className="ex-stack" style={{ gap: 6 }}>
          <ColumnChart items={tr.months.map((m) => ({ key: m.month, label: shortMonth(m.month, locale), value: m.net, incomplete: m.incomplete, href: registerHref({ ...drill, from: `${m.month}-01`, to: m.month === monthOf(f.today) ? f.today : `${m.month}-31`.slice(0, 10) }) }))} figure={figure} caption={t.widgets.trend} />
          {tr.months.some((m) => m.incomplete) ? <span className="ex-subtle" style={{ fontSize: 12 }}>{t.widgets.trendIncomplete}</span> : null}
        </div>
      );
    }
    case "budgets": {
      const b = w.budgets;
      if (!b || !b.months.some((m) => m.lines.length)) return <p className="ex-subtle">{t.widgets.noBudget}</p>;
      if (b.months.length > 1) {
        return (
          <div className="ex-stack" style={{ gap: 8 }}>
            <span className="ex-help">{t.widgets.budgetsCalendar}</span>
            <div style={{ overflowX: "auto" }}>
              <table className="ex-table">
                <thead>
                  <tr>
                    <th>{t.trends.month}</th>
                    <th className="ex-num">{t.kpis.budget.label}</th>
                    <th className="ex-num">{t.expenses.amount}</th>
                    <th className="ex-num">{t.kpis.budget.label}</th>
                  </tr>
                </thead>
                <tbody>
                  {b.months.map((m) => (
                    <tr key={m.month}>
                      <td>
                        <Link href={`/statistics/budgets?month=${m.month}`}>{formatMonth(m.month, locale)}</Link>
                      </td>
                      <td className="ex-num">{money(m.budgeted, figure)}</td>
                      <td className="ex-num">{money(m.spent, figure)}</td>
                      <td className="ex-num">
                        <Amount value={m.budgeted - m.spent} t={figure} whole sign="always" className={m.budgeted - m.spent < 0 ? "ex-amt--neg" : ""} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      }
      const m = b.months[0]!;
      return (
        <div className="ov-bud ex-stack" style={{ gap: 10 }}>
          {m.lines.map((x) => {
            const ratio = x.amount > 0 ? x.spent / x.amount : null;
            const over = x.spent > x.amount;
            return (
              <Link key={x.categoryId} href={`/statistics/budgets?month=${m.month}`} className="ov-row" style={{ textDecoration: "none", color: "inherit" }}>
                <div className={`ex-progress ${over ? "ex-progress--over" : ratio !== null && ratio >= 0.85 ? "ex-progress--warn" : ""}`} style={{ width: "100%" }}>
                  <div className="ex-progress__top">
                    <span className="ex-progress__name">{label(`cat:${x.categoryId}`)}</span>
                    <Amount value={x.spent} t={figure} whole />
                    <span className="ex-subtle" style={{ fontSize: 13 }}>
                      / <Amount value={x.amount} t={figure} whole />
                    </span>
                  </div>
                  <div className="ex-progress__track ex-chart-plot" data-masked="">
                    <span className="ex-progress__fill" style={{ width: `${Math.min(100, (ratio ?? 0) * 100)}%` }} />
                  </div>
                  <div className="ex-progress__meta">
                    <Fill text={over ? t.widgets.over : t.widgets.left}>
                      <Amount value={Math.abs(x.amount - x.spent)} t={figure} whole />
                    </Fill>
                    <Percent ratio={ratio} t={figure} />
                  </div>
                </div>
              </Link>
            );
          })}
          <Link className="ex-btn ex-btn--link" href={`/statistics/budgets?month=${m.month}`}>
            {t.widgets.allBudgets}
          </Link>
        </div>
      );
    }
    case "accounts": {
      const a = w.accounts ?? [];
      if (!a.length) return <p className="ex-subtle">{t.finances.noAccounts}</p>;
      return (
        <div className="ex-stack" style={{ gap: 6 }}>
          <div className="ov-list">
            {a.map((x) => (
              <Link key={x.id} href={`/statistics/finances/accounts/${x.id}`} className="ov-li">
                <span className="ov-li__main">
                  <span className="ov-li__t">{x.name}</span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    {x.declared ? t.widgets.declaredOn(day(x.declared.date)) : t.widgets.never}
                    {x.freshness.status === "attention" || x.freshness.status === "old" ? <> · <Badge tone="warning">{t.kpiMeta.declaredAgo(x.freshness.ageDays ?? 0)}</Badge></> : null}
                  </span>
                </span>
                <Amount value={x.declared?.amount ?? null} t={figure} whole />
              </Link>
            ))}
          </div>
          <span className="ex-subtle" style={{ fontSize: 12 }}>{t.widgets.accountsNote}</span>
        </div>
      );
    }
    case "envelopes": {
      const e = w.envelopes;
      if (!e || !e.rows.length) return <p className="ex-subtle">{t.widgets.envelopesEmpty}</p>;
      return (
        <div className="ex-stack" style={{ gap: 10 }}>
          {e.rows.map((x) => (
            <div key={x.id} className="ex-progress" style={{ width: "100%" }}>
              <div className="ex-progress__top">
                <span className="ex-progress__name">{x.name}</span>
                <Amount value={x.spent} t={figure} whole />
                <span className="ex-subtle" style={{ fontSize: 13 }}>
                  / <Amount value={x.available} t={figure} whole />
                </span>
              </div>
              <div className="ex-progress__track ex-chart-plot" data-masked="">
                <span className="ex-progress__fill" style={{ width: `${x.available > 0 ? Math.min(100, (x.spent / x.available) * 100) : 0}%`, background: "var(--chart-3)" }} />
              </div>
              <div className="ex-progress__meta">
                {x.toReturn ? (
                  <Fill text={t.widgets.toReturn}>
                    <Amount value={x.toReturn} t={figure} whole />
                  </Fill>
                ) : (
                  <Fill text={t.widgets.left}>
                    <Amount value={x.rest} t={figure} whole />
                  </Fill>
                )}
                {x.carryPending ? <Badge tone="outline">{t.widgets.carryPending}</Badge> : null}
              </div>
            </div>
          ))}
          <Link className="ex-btn ex-btn--link" href={`/statistics/budgets?month=${e.month}`}>
            {t.widgets.envelopesAll}
          </Link>
        </div>
      );
    }
    case "savings": {
      const s = w.savings;
      if (!s) return null;
      return (
        <dl className="ov-dl">
          <dt>
            {t.widgets.savingsPotential} <span className="ex-subtle">· {t.widgets.potentialHelp}</span>
          </dt>
          <dd>
            <Amount value={s.potential} t={figure} whole sign="always" />
            {s.provisional ? <Badge tone="outline">{t.quality.provisional}</Badge> : null}
          </dd>
          <dt>
            {t.widgets.savingsAllocated} <span className="ex-subtle">· {t.widgets.allocatedHelp}</span>
          </dt>
          <dd>
            <Amount value={s.allocated} t={figure} whole none={t.widgets.noAllocation} />
          </dd>
          <dt>
            {t.widgets.savingsActual} <span className="ex-subtle">· {t.widgets.actualHelp}</span>
          </dt>
          <dd>
            <Amount value={s.actual} t={figure} whole />
            {s.actualFreshness === "attention" || s.actualFreshness === "old" ? <Badge tone="warning">{t.kpiMeta.declaredAgo(s.actualAge ?? 0)}</Badge> : null}
          </dd>
        </dl>
      );
    }
    case "upcoming": {
      // every known movement of the next 30 days — card debits, instalments, loan payments, planned operations — as
      // the projection counts them; an empty list really means nothing is known to be coming (REAL-005)
      const u = upcoming ?? [];
      const rowOf = (k: UpcomingWidget["kind"]) => (k === "loan" || k === "debt" ? "loans" : k === "installment" ? "installments" : k === "card" ? "cards" : k === "receivable" ? "receivables" : k);
      if (!u.length)
        return (
          <div className="ex-stack" style={{ gap: 6 }}>
            <p className="ex-subtle">{t.widgets.upcomingEmpty}</p>
            <Link className="ex-btn ex-btn--link" href="/statistics/projections">
              {t.widgets.upcomingProjection}
            </Link>
          </div>
        );
      const shown = u.slice(0, 8);
      return (
        <div className="ex-stack" style={{ gap: 6 }}>
          <div className="ov-list" data-testid="upcoming-list">
            {shown.map((x) => (
              <Link key={x.id} href={x.href} className={`ov-li ${x.state === "awaiting" || x.state === "overdue" ? "ov-li--warn" : ""}`}>
                <span className="ov-li__date">{day(x.date)}</span>
                <span className="ov-li__main">
                  <span className="ov-li__t" dir="auto">
                    {x.label || t.projections.rows[rowOf(x.kind)]}
                  </span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    {x.state === "awaiting" ? t.widgets.awaiting : x.state === "due" ? `${t.projections.rows[rowOf(x.kind)]} · ${t.widgets.due}` : x.state === "overdue" ? `${t.projections.rows[rowOf(x.kind)]} · ${t.widgets.overdue}` : t.projections.rows[rowOf(x.kind)]}
                  </span>
                </span>
                <Amount value={x.amount === null ? null : Math.abs(x.amount)} t={figure} whole estimated={x.certainty === "estimated"} direction={x.amount !== null && x.amount > 0 ? "in" : undefined} />
              </Link>
            ))}
          </div>
          {u.length > shown.length ? <span className="ex-subtle" style={{ fontSize: 12 }}>{t.widgets.upcomingMore(u.length - shown.length)}</span> : null}
          <Link className="ex-btn ex-btn--link" href="/statistics/projections">
            {t.widgets.upcomingProjection}
          </Link>
        </div>
      );
    }
    case "recent": {
      const r = w.recent ?? [];
      if (!r.length) return <p className="ex-subtle" style={{ padding: 16 }}>{t.widgets.recentEmpty}</p>;
      return (
        <div>
          {r.map((x) => (
            <Link key={x.id} href={operationHref(x.id)} className="ex-txn" style={{ padding: "8px 16px", minHeight: 52, textDecoration: "none", color: "inherit" }}>
              <span className="ex-txn__icon">
                <ReceiptText className="ex-ic" aria-hidden />
              </span>
              <div className="ex-txn__main">
                <div className="ex-txn__title" dir="auto">{x.merchant ?? x.counterparty ?? t.groups.types[x.kind] ?? x.kind}</div>
                <div className="ex-txn__sub">
                  <span>{day(x.date)}</span>
                  <span className="ex-dot-sep" />
                  <span>{t.groups.types[x.kind] ?? x.kind}</span>
                </div>
              </div>
              <div className="ex-txn__end">
                <Amount value={x.amount} t={figure} direction={x.kind === "income" || x.kind === "refund" || x.kind === "reimbursement" ? "in" : undefined} />
              </div>
            </Link>
          ))}
          <div style={{ padding: "8px 16px" }}>
            <Link className="ex-btn ex-btn--link" href="/transactions">
              {t.widgets.recentAll}
            </Link>
          </div>
        </div>
      );
    }
    case "debt": {
      const d = w.debt;
      if (!d || !d.items.length) return <p className="ex-subtle">{t.widgets.debtEmpty}</p>;
      return (
        <div className="ex-stack" style={{ gap: 6 }}>
          <div className="ov-kv">
            <span>{t.widgets.debtOutstanding}</span>
            {money(d.outstanding, figure)}
          </div>
          <div className="ov-kv">
            <span>{t.widgets.debtReceivable}</span>
            {money(d.receivable, figure)}
          </div>
          <div className="ov-kv">
            <span>{t.widgets.debtMonthly}</span>
            {money(d.monthly, figure)}
          </div>
          <div className="ov-list">
            {d.items.map((x) => (
              <Link key={x.id} href={`/statistics/finances/commitments/${x.id}`} className="ov-li">
                <span className="ov-li__main">
                  <span className="ov-li__t">{commitmentLabel(x.name, locale)}</span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>{t.finances.types[x.type] ?? x.type}</span>
                </span>
                <Amount value={x.outstanding} t={figure} whole direction={x.type === "receivable" ? "in" : undefined} />
              </Link>
            ))}
          </div>
          <Link className="ex-btn ex-btn--link" href="/statistics/finances">
            {t.widgets.financesAll}
          </Link>
        </div>
      );
    }
    case "groceries": {
      const g = w.groceries;
      if (!g) return <p className="ex-subtle">{t.widgets.groceriesNone}</p>;
      return (
        <div className="ex-stack" style={{ gap: 6 }}>
          <Link className="ov-kv" href={registerHref({ ...drill, category: g.categoryId })} style={{ textDecoration: "none", color: "inherit" }}>
            <span>{t.widgets.groceriesTotal}</span>
            {money(g.total, figure)}
          </Link>
          <div className="ov-kv">
            <span>{t.widgets.groceriesVisits}</span>
            <Sensitive t={figure}>{g.visits}</Sensitive>
          </div>
          <div className="ov-kv">
            <span>{t.widgets.groceriesAverage}</span>
            {money(g.average, figure)}
          </div>
          <Link className="ex-btn ex-btn--link" href="/commerce/shopping">
            {t.widgets.shoppingList}
          </Link>
        </div>
      );
    }
    case "projection": {
      const pr = projection;
      if (!pr) return null;
      const p = t.projections;
      return (
        <div className="ex-stack" style={{ gap: 8 }}>
          {pr.start === null || pr.rows.every((r) => r.liquidityEnd === null) ? (
            <p className="ex-subtle">{p.reliabilityHelp.unreliable}</p>
          ) : (
            <ColumnChart items={pr.rows.slice(1, 4).map((r) => ({ key: r.month, label: shortMonth(r.month, locale), value: r.liquidityEnd, incomplete: true }))} figure={figure} caption={p.chartCaption} />
          )}
          {pr.firstNegative ? (
            <Alert severity="danger">{p.firstNegative(day(pr.firstNegative))}</Alert>
          ) : (
            <span className="ex-subtle" style={{ fontSize: 12 }} data-testid="projection-negatives">
              {pr.outlook.status === "none" ? p.noNegative : pr.outlook.status === "partial" ? p.negativePartial(pr.outlook.unknownMonths.map((m) => shortMonth(m, locale)).join(", ")) : p.negativeUnknown}
            </span>
          )}
          <span className="ex-subtle" style={{ fontSize: 12 }}>
            {p.scenarios[pr.scenario]} · <Badge tone={pr.reliability === "reliable" ? "success" : pr.reliability === "reduced" ? "warning" : "danger"}>{p.reliability[pr.reliability]}</Badge>
          </span>
          <Link className="ex-btn ex-btn--link" href="/statistics/projections">
            {p.title}
          </Link>
        </div>
      );
    }
    default:
      return <EmptyState icon={<LayoutGrid className="ex-ic ex-ic--lg" />} title={t.customize.later(LATER_WIDGETS[id] ?? 10)} />;
  }
}
