"use client";

/**
 * Statistics building blocks (Phase 8): sub-tabs and the period bar that
 * keep the period across screens (ST-G-04), the quality note of a period,
 * group labels, and privacy-aware SVG charts — each with a table
 * alternative. Masking: amounts through `Amount`; chart values carry
 * `ex-chart-values` (hidden as soon as privacy is on); in strict mode the
 * plot itself is hidden (`ex-chart-plot`) and no tooltip or accessible name
 * carries a figure.
 */

import { ChevronRight, Info, Lock } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";

import { type IsoDate, isoWeekday, monthOf, shiftMonth } from "@/domain/dates";
import { formatDay, formatMonth, formatPercent } from "@/domain/format";
import type { Agorot } from "@/domain/money";
import { type RegisterDrill, drillOfGroup, registerHref } from "@/domain/stats/drill";
import { COMPARE_KEYS, PERIOD_KEYS, PERSPECTIVES } from "@/domain/stats/periods";
import { type StatsQuery, statsQueryString } from "@/domain/stats/query";
import type { FrameSummary } from "@/server/stats";

import { Button, Segmented, Select, TextInput } from "../../_ui/controls";
import { Badge } from "../../_ui/feedback";
import { Amount, Percent, usePrivacy } from "../../_ui/privacy";
import { useClosingTexts } from "../../_ui/closing-texts";
import { SubNav } from "../../_ui/SubNav";
import { useStatsTexts } from "../../_ui/stats-texts";
import { rememberStatsAction } from "../actions";
import { useAppRouter } from "../../_ui/navigation";

// ───────────────────────────── navigation ─────────────────────────────

const TABS = [
  { key: "overview", href: "/statistics" },
  { key: "expenses", href: "/statistics/expenses" },
  { key: "budgets", href: "/statistics/budgets" },
  { key: "finances", href: "/statistics/finances" },
  { key: "trends", href: "/statistics/trends" },
  { key: "projections", href: "/statistics/projections" },
  { key: "analysis", href: "/statistics/analysis" },
] as const;

/** Statistics sub-tabs; the period bar's parameters travel with every link. */
export function StatsTabs() {
  const t = useStatsTexts();
  const closing = useClosingTexts();
  const path = usePathname();
  const sp = useSearchParams();
  const keep = new URLSearchParams();
  for (const k of ["period", "month", "from", "to", "compare", "perspective"]) {
    const v = sp.get(k);
    if (v) keep.set(k, v);
  }
  const q = keep.toString() ? `?${keep.toString()}` : "";
  return (
    <div className="ov-pagehead">
      <SubNav label={t.tabs.label}>
        {TABS.map((x) => {
          const active = x.href === "/statistics" ? path === "/statistics" : path.startsWith(x.href);
          return (
            <Link key={x.key} href={`${x.href}${x.key === "budgets" || x.key === "projections" ? "" : q}`} className="ex-subtab" aria-current={active ? "page" : undefined} aria-selected={active}>
              {t.tabs[x.key]}
            </Link>
          );
        })}
        {/* the monthly closings and the report archive (workflows reached from Statistics) */}
        <Link href="/statistics/closings" className="ex-subtab" aria-current={path.startsWith("/statistics/closings") || path.startsWith("/statistics/reports") ? "page" : undefined} data-testid="tab-closings">
          <Lock className="ex-ic ex-ic--sm" aria-hidden /> {closing.list.title}
        </Link>
      </SubNav>
    </div>
  );
}

/** Period, comparison and perspective; the choice goes in the URL and is remembered (preferences). */
export function PeriodBar({ frame, hideCompare }: { frame: FrameSummary; hideCompare?: boolean }) {
  const t = useStatsTexts();
  const { locale } = usePrivacy();
  const router = useAppRouter();
  const path = usePathname();
  const [, start] = useTransition();
  const q = frame.query;
  const [month, setMonth] = useState(q.period.month ?? monthOf(frame.today));
  const [from, setFrom] = useState(q.period.from ?? frame.period.from);
  const [to, setTo] = useState(q.period.to ?? frame.period.to);
  const go = (next: StatsQuery) =>
    start(async () => {
      router.push(`${path}${statsQueryString(next)}`);
      await rememberStatsAction({ period: next.period.key, compare: next.compare, perspective: next.perspective });
    });
  return (
    <div className="ex-stack" style={{ gap: 6, marginBottom: 12 }}>
      {/* UI-041: the shared responsive toolbar — wraps on a phone, every control whole (never a clipped scrolling row) */}
      <div className="ov-controls st-bar ex-toolbar" role="group" aria-label={t.bar.label}>
        <span className="ex-toolbar__field">
          <Select aria-label={t.bar.period} value={q.period.key} onChange={(k) => go({ ...q, period: { ...q.period, key: k as StatsQuery["period"]["key"], month, from, to } })} options={PERIOD_KEYS.map((k) => ({ key: k, label: t.bar.periods[k] }))} />
        </span>
        {q.period.key === "pick" ? (
          <span className="ex-toolbar__field">
            <Select
              aria-label={t.bar.month}
              value={month}
              onChange={(m) => {
                setMonth(m);
                go({ ...q, period: { key: "pick", month: m } });
              }}
              options={pickableMonths(frame).map((m) => ({ key: m, label: formatMonth(m, locale) }))}
            />
          </span>
        ) : null}
        {q.period.key === "custom" ? (
          <>
            <span className="ex-toolbar__field ex-toolbar__field--date">
              <TextInput type="date" value={from} aria-label={t.bar.from} onChange={setFrom} />
            </span>
            <span className="ex-toolbar__field ex-toolbar__field--date">
              <TextInput type="date" value={to} aria-label={t.bar.to} onChange={setTo} />
            </span>
            <Button size="sm" variant="secondary" onClick={() => from && to && go({ ...q, period: { key: "custom", from, to } })}>
              {t.bar.apply}
            </Button>
          </>
        ) : null}
        {hideCompare ? null : (
          <span className="ex-toolbar__field ex-toolbar__field--wide">
            <Select aria-label={t.bar.compare} value={q.compare} onChange={(k) => go({ ...q, compare: k as StatsQuery["compare"] })} options={COMPARE_KEYS.map((k) => ({ key: k, label: t.bar.compares[k] }))} />
          </span>
        )}
        <Segmented aria-label={t.bar.perspective} value={q.perspective} onChange={(v) => go({ ...q, perspective: v })} options={PERSPECTIVES.map((p) => ({ value: p, label: t.bar.perspectives[p] }))} />
      </div>
      <FrameNote frame={frame} />
    </div>
  );
}

/** Months that can be picked: from the first recorded one (or 24 months back) to the current one, newest first. */
function pickableMonths(frame: FrameSummary): string[] {
  const end = monthOf(frame.today);
  const first = frame.historyStart ? monthOf(frame.historyStart) : end;
  const out: string[] = [];
  for (let m = end; m >= first && out.length < 60; m = shiftMonth(m, -1)) out.push(m);
  return out.length ? out : [end];
}

/** The period's dates, its state (provisional, incomplete, not verified) and the comparison used. */
export function FrameNote({ frame }: { frame: FrameSummary }) {
  const t = useStatsTexts();
  const { locale } = usePrivacy();
  const day = (d: IsoDate) => formatDay(d, locale, { today: frame.today, year: true });
  const p = frame.period;
  // P-4: covered statements are not completeness — a neutral tone; only a closed month is settled
  const tone = frame.state === "incomplete" ? "warning" : frame.state === "final" ? "info" : "outline";
  const m = frame.month;
  const c = frame.comparison;
  return (
    <div className="ex-row" style={{ gap: 8, flexWrap: "wrap", fontSize: 12, alignItems: "center" }}>
      <span className="ex-subtle">{t.bar.range(day(p.from), day(p.through))}</span>
      <span title={frame.state === "incomplete" ? t.state.incompleteHelp : frame.state === "provisional" ? t.state.provisionalHelp : frame.state === "unverified" ? t.state.unverifiedHelp : t.state.finalHelp}>
        <Badge tone={tone}>{t.state[frame.state]}</Badge>
      </span>
      {m && frame.period.complete ? (
        <span data-testid="month-status" data-status={m.status} title={m.status === "historical" ? t.state.month.historicalHelp : undefined}>
          <Badge tone={m.status === "closed" ? "success" : "outline"}>
            {m.status === "closed" ? t.state.month.closed : m.status === "not-closed" ? t.state.month.notClosed : m.reviewedAt ? t.state.month.reviewed(day(m.reviewedAt.slice(0, 10))) : t.state.month.historical}
          </Badge>
        </span>
      ) : null}
      {frame.pendingLines ? (
        <span className="ex-subtle" data-testid="frame-waiting">
          {t.state.waiting(frame.pendingLines)}
        </span>
      ) : null}
      {frame.tracking === "none" ? <span className="ex-subtle">{t.state.untracked}</span> : frame.tracking === "partial" && frame.historyStart ? <span className="ex-subtle">{t.state.partialHistory(day(frame.historyStart))}</span> : null}
      {frame.coverage.ratio !== null ? <span className="ex-subtle">{t.state.coverage(formatPercent(frame.coverage.ratio, locale))}</span> : null}
      {frame.coverage.ratio !== null && frame.outsideStatements.length ? (
        <span className="ex-subtle" title={t.state.outsideStatementsHelp} data-testid="outside-statements">
          {t.state.outsideStatements(frame.outsideStatements.join(", "))}
        </span>
      ) : null}
      {c && frame.quality ? (
        <span className="ex-subtle">
          {t.compare.vs(t.bar.range(day(c.from), day(c.to)))}
          {c.dayForDay ? ` · ${t.compare.sameDay}` : ""}
          {frame.quality.state === "unavailable"
            ? ` · ${t.compare.unavailable} (${frame.quality.reason === "no-history" ? t.compare.noHistory : frame.quality.reason === "coverage-current" ? t.compare.lowCoverageCurrent(formatPercent(frame.quality.coverage.current ?? 0, locale)) : t.compare.lowCoverage(formatPercent(frame.quality.coverage.compared ?? 0, locale))})`
            : frame.quality.state === "unverified"
              ? ` · ${t.compare.unverified}`
              : frame.quality.state === "limited"
                ? ` · ${t.compare.limited} (${t.compare.gaps(frame.quality.gaps.pendingLines, frame.quality.gaps.unreconciled !== 0)})`
                : ""}
          {frame.quality.coverage.current !== null || frame.quality.coverage.compared !== null
            ? ` · ${t.compare.coveragePair(frame.quality.coverage.current === null ? "—" : formatPercent(frame.quality.coverage.current, locale), frame.quality.coverage.compared === null ? "—" : formatPercent(frame.quality.coverage.compared, locale))}`
            : ""}
        </span>
      ) : null}
      <span className="ex-subtle" title={t.bar.perspectiveHelp[frame.query.perspective]} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
        <Info className="ex-ic ex-ic--sm" aria-hidden />
        {t.bar.perspectives[frame.query.perspective]}
      </span>
    </div>
  );
}

/** Puts a node (an amount, masked or not) where a sentence template places its value. */
export function Fill({ text, children }: { text: (x: string) => string; children: ReactNode }) {
  const [before, after = ""] = text("\u0000").split("\u0000");
  return (
    <span>
      {before}
      {children}
      {after}
    </span>
  );
}

// ───────────────────────────── labels ─────────────────────────────

/** Display name of a group key (server-resolved names first, then the generic words). */
export function useGroupLabel(labels: Record<string, string>) {
  const t = useStatsTexts();
  return (key: string): string => {
    if (labels[key]) return labels[key];
    if (key === "none") return t.groups.none;
    if (key === "cat:none") return t.groups.uncategorised;
    if (key === "reimbursement") return t.groups.reimbursement;
    const [prefix, ...rest] = key.split(":");
    const v = rest.join(":");
    switch (prefix) {
      case "pay":
        return v === "cash" ? t.groups.cash : v === "cibus" ? t.groups.cibus : v === "bank" ? t.groups.bank : t.groups.none;
      case "type":
        return t.groups.types[v] ?? v;
      case "nature":
        return t.groups.nature[v as "fixed" | "variable" | "none"] ?? v;
      case "rec":
        return t.groups.recurrence[v as "yes" | "no"];
      case "wd":
        return t.groups.weekdays[Number(v) - 1] ?? v;
      case "week":
        return t.groups.week(isoWeek(v));
      default:
        return t.groups.none;
    }
  };
}

/** ISO week number of a Monday. */
export function isoWeek(monday: IsoDate): number {
  const d = new Date(`${monday}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 4 - (isoWeekday(monday) || 7));
  const y = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - y.getTime()) / 86_400_000 + 1) / 7);
}

// ───────────────────────────── figures ─────────────────────────────

/** A comparison delta (+ more spending = bad for expenses, good for income). */
export function Delta({ ratio, goodWhenUp, t }: { ratio: number | null; goodWhenUp?: boolean; t: { masked: string; unknown: string } }) {
  if (ratio === null) return null;
  const up = ratio > 0;
  const cls = ratio === 0 ? "ex-delta--flat" : up === !!goodWhenUp ? "ex-delta--good" : "ex-delta--bad";
  return (
    <span className={`ex-delta ${cls}`}>
      <Percent ratio={ratio} t={t} sign="always" />
    </span>
  );
}

/** A card body that switches between its chart and a table (the accessible alternative). */
export function ChartToggle({ chart, table, initial = "chart" }: { chart: ReactNode; table: ReactNode; initial?: "chart" | "table" }) {
  const t = useStatsTexts();
  const [mode, setMode] = useState(initial);
  return (
    <div className="ex-stack" style={{ gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <Segmented aria-label={t.chart.label} value={mode} onChange={setMode} options={[{ value: "chart", label: t.chart.graph }, { value: "table", label: t.chart.table }]} />
      </div>
      {mode === "chart" ? chart : <div className="ov-tablewrap" style={{ overflowX: "auto" }}>{table}</div>}
    </div>
  );
}

export interface BarGroup {
  key: string;
  sum: Agorot;
  /** Comparison value (null = no comparison; 0 = none spent then). */
  previous?: Agorot | null;
}

/**
 * Horizontal bars with share, comparison marker and drill-down (every row
 * opens the register with the period and the segment's filter). The rest
 * after `top` is one expandable « Others (n) » row (DEC-06).
 */
export function HBars({ groups, total, label, drill, top = 6, figure }: { groups: BarGroup[]; total: Agorot; label: (key: string) => string; drill: RegisterDrill | null; top?: number; figure: { masked: string; unknown: string } }) {
  const t = useStatsTexts();
  const { level } = usePrivacy();
  const [open, setOpen] = useState(false);
  const shown = groups.slice(0, top);
  const rest = groups.slice(top);
  const max = Math.max(1, ...groups.map((g) => Math.max(Math.abs(g.sum), Math.abs(g.previous ?? 0))));
  const row = (g: BarGroup, child = false) => {
    const d = drill ? drillOfGroup(g.key, drill) : null;
    const body = (
      <>
        <span className="ex-hbar__name" title={label(g.key)}>
          {label(g.key)}
        </span>
        <span className="ex-hbar__track ex-chart-plot" data-masked="">
          <span className="ex-hbar__fill" style={{ width: `${(Math.max(0, g.sum) / max) * 100}%` }} />
          {g.previous !== undefined && g.previous !== null ? <span className="ex-hbar__cmp" style={{ insetInlineStart: `${(Math.max(0, g.previous) / max) * 100}%` }} title={level === "visible" ? t.widgets.trendPrevious : undefined} /> : null}
        </span>
        <span className="ex-hbar__end">
          <span className="ex-subtle" style={{ fontSize: 12 }}>
            <Percent ratio={total ? g.sum / total : null} t={figure} />
          </span>
          <Amount value={g.sum} t={figure} whole />
        </span>
      </>
    );
    return d ? (
      <Link key={g.key} href={registerHref(d)} className={`ex-hbar ${child ? "ex-hbar--child" : ""}`}>
        {body}
      </Link>
    ) : (
      <div key={g.key} className={`ex-hbar ${child ? "ex-hbar--child" : ""}`}>
        {body}
      </div>
    );
  };
  const restSum = rest.reduce((s, g) => s + g.sum, 0);
  return (
    <div className="ex-hbars">
      {shown.map((g) => row(g))}
      {rest.length ? (
        <>
          <button type="button" className="ex-hbar ex-hbar--other" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span className="ex-hbar__name">
              <ChevronRight className="ex-ic ex-ic--sm" style={{ transform: open ? "rotate(90deg)" : undefined }} aria-hidden />
              {t.widgets.others(rest.length)}
            </span>
            <span className="ex-hbar__track ex-chart-plot" data-masked="">
              <span className="ex-hbar__fill" style={{ width: `${(Math.max(0, restSum) / max) * 100}%` }} />
            </span>
            <span className="ex-hbar__end">
              <span className="ex-subtle" style={{ fontSize: 12 }}>
                <Percent ratio={total ? restSum / total : null} t={figure} />
              </span>
              <Amount value={restSum} t={figure} whole />
            </span>
          </button>
          {open ? rest.map((g) => row(g, true)) : null}
        </>
      ) : null}
    </div>
  );
}

/** The same groups as a table: name, amount, share, comparison and difference. */
export function GroupTable({ groups, total, label, drill, figure, caption }: { groups: BarGroup[]; total: Agorot; label: (key: string) => string; drill: RegisterDrill | null; figure: { masked: string; unknown: string }; caption: string }) {
  const t = useStatsTexts();
  const withCmp = groups.some((g) => g.previous !== undefined && g.previous !== null);
  return (
    <table className="ex-table">
      <caption className="ex-sr">{caption}</caption>
      <thead>
        <tr>
          <th>{caption}</th>
          <th className="ex-num">{t.expenses.amount}</th>
          <th className="ex-num">{t.expenses.share}</th>
          {withCmp ? <th className="ex-num">{t.expenses.previous}</th> : null}
          {withCmp ? <th className="ex-num">{t.expenses.delta}</th> : null}
        </tr>
      </thead>
      <tbody>
        {groups.map((g) => {
          const d = drill ? drillOfGroup(g.key, drill) : null;
          return (
            <tr key={g.key}>
              <td>{d ? <Link href={registerHref(d)}>{label(g.key)}</Link> : label(g.key)}</td>
              <td className="ex-num">
                <Amount value={g.sum} t={figure} />
              </td>
              <td className="ex-num">
                <Percent ratio={total ? g.sum / total : null} t={figure} />
              </td>
              {withCmp ? (
                <td className="ex-num">
                  <Amount value={g.previous ?? null} t={figure} />
                </td>
              ) : null}
              {withCmp ? (
                <td className="ex-num">
                  <Amount value={g.previous === null || g.previous === undefined ? null : g.sum - g.previous} t={figure} sign="always" />
                </td>
              ) : null}
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr>
          <td>
            <b>{t.analysis.total}</b>
          </td>
          <td className="ex-num">
            <b>
              <Amount value={total} t={figure} />
            </b>
          </td>
          <td />
          {withCmp ? <td /> : null}
          {withCmp ? <td /> : null}
        </tr>
      </tfoot>
    </table>
  );
}

const W = 640;
const H = 200;
const L = 8;
const B = 176;

/** Vertical bars (months or weeks); an incomplete one is hatched, an unavailable one hatched grey without a value. */
export function ColumnChart({ items, figure, caption }: { items: { key: string; label: string; value: Agorot | null; incomplete?: boolean; href?: string | null }[]; figure: { masked: string; unknown: string }; caption: string }) {
  const t = useStatsTexts();
  const { level, locale } = usePrivacy();
  const max = Math.max(1, ...items.map((i) => Math.abs(i.value ?? 0)));
  const neg = items.some((i) => (i.value ?? 0) < 0);
  const zero = neg ? B - 75 : B;
  const scale = (neg ? 75 : 150) / max;
  const bw = Math.min(56, (W - L * 2) / Math.max(1, items.length) - 10);
  const x = (i: number) => L + i * ((W - L * 2) / Math.max(1, items.length)) + 5;
  return (
    <div className="ex-chart-plot" data-masked={t.chart.masked}>
      <svg viewBox={`0 0 ${W} ${H + 18}`} width="100%" style={{ maxHeight: 260, display: "block", margin: "0 auto" }} role="img" aria-label={caption}>
        <defs>
          <pattern id="st-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="var(--surface)" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--chart-1)" strokeWidth="3" />
          </pattern>
          <pattern id="st-unknown" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--ink-subtle)" strokeWidth="1.5" />
          </pattern>
        </defs>
        <line x1={L} x2={W - L} y1={zero} y2={zero} stroke="var(--chart-baseline)" />
        {items.map((it, i) => {
          const v = it.value;
          const h = v === null ? 40 : Math.max(2, Math.abs(v) * scale);
          const y = v === null ? zero - 40 : v >= 0 ? zero - h : zero;
          const fill = v === null ? "url(#st-unknown)" : it.incomplete ? "url(#st-hatch)" : v < 0 ? "var(--danger)" : "var(--chart-1)";
          const bar = (
            <g key={it.key}>
              <rect x={x(i)} y={y} width={bw} height={h} rx={3} fill={fill} stroke={it.incomplete || v === null ? "var(--chart-1)" : undefined} strokeWidth={it.incomplete ? 1.5 : 0}>
                {level === "visible" && v !== null ? <title>{`${it.label}: ${(v / 100).toLocaleString(locale)}`}</title> : null}
              </rect>
              <text className="ex-axis" x={x(i) + bw / 2} y={H + 12} textAnchor="middle">
                {it.label}
              </text>
            </g>
          );
          return it.href ? (
            <a key={it.key} href={it.href}>
              {bar}
            </a>
          ) : (
            bar
          );
        })}
      </svg>
      <table className="ex-sr">
        <caption>{caption}</caption>
        <tbody>
          {items.map((it) => (
            <tr key={it.key}>
              <th>{it.label}</th>
              <td>
                <Amount value={it.value} t={figure} whole />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Cumulative curve of the period (day 1 … n) with the comparison aligned day for day; the future is left blank. */
export function CumulativeChart({ current, compare, days, elapsed, caption, legend }: { current: number[]; compare: number[] | null; days: number; elapsed: number; caption: string; legend: { current: string; previous: string; today: string } }) {
  const t = useStatsTexts();
  const max = Math.max(1, ...current, ...(compare ?? []));
  const x = (d: number) => 44 + ((d - 1) * (W - 54)) / Math.max(1, days - 1);
  const y = (v: number) => B - (v / max) * 150;
  const path = (arr: number[]) => arr.map((v, i) => `${i ? "L" : "M"}${x(i + 1).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  return (
    <div className="ex-stack" style={{ gap: 6 }}>
      <div className="ex-legend">
        <span className="ex-legend__item">
          <span className="ex-legend__sw ex-legend__sw--line" style={{ background: "var(--chart-1)" }} />
          {legend.current}
        </span>
        {compare ? (
          <span className="ex-legend__item">
            <span className="ex-legend__sw ex-legend__sw--line" style={{ background: "var(--chart-other)" }} />
            {legend.previous}
          </span>
        ) : null}
      </div>
      <div className="ex-chart-plot" data-masked={t.chart.masked}>
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxHeight: 260, display: "block", margin: "0 auto" }} role="img" aria-label={caption}>
          {[0, 0.5, 1].map((k) => (
            <line key={k} x1={44} x2={W - 6} y1={y(max * k)} y2={y(max * k)} stroke="var(--chart-grid)" />
          ))}
          {compare ? <path d={path(compare)} fill="none" stroke="var(--chart-other)" strokeWidth={2} /> : null}
          <path d={path(current)} fill="none" stroke="var(--chart-1)" strokeWidth={2.5} />
          {elapsed < days ? (
            <>
              <line x1={x(elapsed)} x2={x(elapsed)} y1={20} y2={B} stroke="var(--ink-subtle)" strokeDasharray="2 3" />
              <text className="ex-axis" x={x(elapsed) + 4} y={28}>
                {legend.today}
              </text>
            </>
          ) : null}
          <line x1={44} x2={W - 6} y1={B} y2={B} stroke="var(--chart-baseline)" />
          {[1, Math.ceil(days / 2), days].map((d) => (
            <text key={d} className="ex-axis" x={x(d)} y={B + 16} textAnchor={d === 1 ? "start" : d === days ? "end" : "middle"}>
              {d}
            </text>
          ))}
        </svg>
      </div>
    </div>
  );
}

/** Line of values over ordered keys (weeks, weekdays). */
export function LineChart({ items, caption }: { items: { key: string; label: string; value: number }[]; caption: string }) {
  const t = useStatsTexts();
  const { level } = usePrivacy();
  const max = Math.max(1, ...items.map((i) => i.value));
  const min = Math.min(0, ...items.map((i) => i.value));
  const x = (i: number) => 44 + (i * (W - 54)) / Math.max(1, items.length - 1);
  const y = (v: number) => B - ((v - min) / (max - min || 1)) * 150;
  return (
    <div className="ex-chart-plot" data-masked={t.chart.masked}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxHeight: 260, display: "block", margin: "0 auto" }} role="img" aria-label={caption}>
        <line x1={44} x2={W - 6} y1={y(0)} y2={y(0)} stroke="var(--chart-baseline)" />
        <path d={items.map((it, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(it.value).toFixed(1)}`).join(" ")} fill="none" stroke="var(--chart-1)" strokeWidth={2.5} />
        {items.map((it, i) => (
          <g key={it.key}>
            <circle cx={x(i)} cy={y(it.value)} r={3.5} fill="var(--chart-1)">
              {level === "visible" ? <title>{it.label}</title> : null}
            </circle>
            {items.length <= 14 || i % Math.ceil(items.length / 12) === 0 ? (
              <text className="ex-axis" x={x(i)} y={B + 16} textAnchor="middle">
                {it.label}
              </text>
            ) : null}
          </g>
        ))}
      </svg>
    </div>
  );
}

/** Donut: the top four groups and « Others (n) » (chart-other). */
export function Donut({ groups, label, caption, figure }: { groups: { key: string; value: number }[]; label: (k: string) => string; caption: string; figure: { masked: string; unknown: string } }) {
  const t = useStatsTexts();
  const positive = groups.filter((g) => g.value > 0);
  const top = positive.slice(0, 4);
  const rest = positive.slice(4);
  const parts = [...top.map((g, i) => ({ key: g.key, name: label(g.key), value: g.value, color: `var(--chart-${i + 1})` })), ...(rest.length ? [{ key: "others", name: t.chart.others(rest.length), value: rest.reduce((s, g) => s + g.value, 0), color: "var(--chart-other)" }] : [])];
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  let a = -Math.PI / 2;
  const arcs = parts.map((p) => {
    const a0 = a;
    a += (p.value / total) * Math.PI * 2;
    const large = a - a0 > Math.PI ? 1 : 0;
    const r = 70;
    const [x0, y0, x1, y1] = [100 + r * Math.cos(a0), 100 + r * Math.sin(a0), 100 + r * Math.cos(a - 0.0001), 100 + r * Math.sin(a - 0.0001)];
    return { ...p, d: `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}` };
  });
  return (
    <div className="ex-row" style={{ gap: 16, alignItems: "center", flexWrap: "wrap" }}>
      <div className="ex-chart-plot" data-masked={t.chart.masked} style={{ width: 200 }}>
        <svg viewBox="0 0 200 200" width="200" height="200" role="img" aria-label={caption}>
          {arcs.map((p) => (
            <path key={p.key} d={p.d} fill="none" stroke={p.color} strokeWidth={28} />
          ))}
        </svg>
      </div>
      <div className="ex-stack" style={{ gap: 6 }}>
        {parts.map((p) => (
          <span key={p.key} className="ex-legend__item" style={{ fontSize: 13 }}>
            <span className="ex-legend__sw" style={{ background: p.color }} />
            {p.name}
            <span className="ex-subtle">
              <Percent ratio={p.value / total} t={figure} />
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * Calendar heatmap: one row per week, Monday first; colour = share of the
 * period's biggest day. A day after `through` is not drawn (future ≠ 0).
 */
export function Heatmap({ days, through, drill }: { days: { date: IsoDate; sum: number }[]; through: IsoDate; drill: RegisterDrill }) {
  const t = useStatsTexts();
  const { level, locale } = usePrivacy();
  const max = Math.max(1, ...days.map((d) => d.sum));
  const first = days[0];
  if (!first) return null;
  const pad = isoWeekday(first.date) - 1;
  const cells: ({ date: IsoDate; sum: number } | null)[] = [...Array(pad).fill(null), ...days];
  const weeks: (typeof cells)[] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return (
    <div className="ex-chart-plot" data-masked={t.chart.masked}>
      <div className="ex-heat" role="table" aria-label={t.expenses.heatmap}>
        <span />
        {t.groups.weekdays.map((w) => (
          <span key={w} className="ex-heat__h" role="columnheader">
            {w}
          </span>
        ))}
        {weeks.map((w, i) => (
          <div key={i} style={{ display: "contents" }} role="row">
            <span className="ex-heat__h">{w.find((c) => c)?.date.slice(8) ?? ""}</span>
            {Array.from({ length: 7 }, (_, k) => w[k] ?? null).map((c, k) =>
              c === null ? (
                <span key={k} />
              ) : c.date > through ? (
                <span key={k} className="ex-heat__fut" />
              ) : (
                <Link
                  key={k}
                  href={registerHref({ ...drill, from: c.date, to: c.date })}
                  className="ex-heat__c"
                  style={{ ["--o" as string]: String(Math.max(0, c.sum) / max) }}
                  aria-label={level === "visible" ? `${formatDay(c.date, locale, { today: through })}` : formatDay(c.date, locale, { today: through })}
                  title={level === "visible" ? `${formatDay(c.date, locale, { today: through })}: ${(c.sum / 100).toLocaleString(locale)}` : undefined}
                />
              ),
            )}
          </div>
        ))}
      </div>
      <div className="ex-legend" style={{ marginTop: 6 }}>
        <span>{t.expenses.heatmapLess}</span>
        {[0, 0.25, 0.5, 0.75, 1].map((o) => (
          <span key={o} className="ex-legend__sw" style={{ background: `color-mix(in srgb, var(--chart-1) ${o * 100}%, var(--surface-sunken))` }} />
        ))}
        <span>{t.expenses.heatmapMore}</span>
      </div>
    </div>
  );
}

export const monthLabel = (m: string, locale: "fr" | "en" | "he") => formatMonth(m, locale);

/** « janv. 26 » — a short month label for chart axes. */
export function shortMonth(m: string, locale: "fr" | "en" | "he"): string {
  const tag = { fr: "fr-FR", en: "en-IL", he: "he-IL" }[locale];
  return new Intl.DateTimeFormat(tag, { month: "short", year: "2-digit", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`)).replace(/[\u200e\u200f]/g, "");
}
