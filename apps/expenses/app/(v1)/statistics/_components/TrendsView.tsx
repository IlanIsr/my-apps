"use client";

/**
 * Statistiques › Tendances (ST-TR-01…05): one measure over twelve months,
 * each month with its statement coverage; a month-over-month or
 * year-over-year difference is shown only between comparable months
 * (complete, 90 % covered or not subject to statements) — otherwise it says
 * why, never 0. Then product prices and personal inflation.
 */

import { useState } from "react";

import { monthEnd, monthOf } from "@/domain/dates";
import { formatMonth, formatPercent } from "@/domain/format";
import { registerHref } from "@/domain/stats/drill";
import type { FrameSummary, productAnalytics, trendsView } from "@/server/stats";

import { Segmented, Select } from "../../_ui/controls";
import { Badge } from "../../_ui/feedback";
import { Amount, Percent, Sensitive, usePrivacy } from "../../_ui/privacy";
import { useStatsTexts } from "../../_ui/stats-texts";
import { ChartToggle, ColumnChart, Delta, Fill, PeriodBar, shortMonth } from "./kit";

type Trends = Awaited<ReturnType<typeof trendsView>>;
type Products = Awaited<ReturnType<typeof productAnalytics>>;
type Figure = { masked: string; unknown: string };
const MEASURES = ["net", "income", "savings", "budget", "consumption", "purchases"] as const;
type M = (typeof MEASURES)[number];

export function TrendsView({ trends, products, frame, figure }: { trends: Trends; products: Products; frame: FrameSummary; figure: Figure }) {
  const t = useStatsTexts();
  const { locale } = usePrivacy();
  const [measure, setMeasure] = useState<M>("net");
  const [mode, setMode] = useState<"mom" | "yoy">("mom");
  const months = trends.months;
  const valueOf = (m: Trends["months"][number]): number | null => {
    if (m.beforeHistory) return null;
    switch (measure) {
      case "net":
        return m.net;
      case "income":
        return m.income;
      case "savings":
        return m.savings;
      case "budget":
        return m.budget ? m.budget.budgeted - m.budget.spent : null;
      case "consumption":
        return m.consumption;
      case "purchases":
        return m.purchases;
    }
  };
  const cmpOf = (m: Trends["months"][number]) => (mode === "mom" ? m.prev : m.yoy);
  const cmpValue = (c: Trends["months"][number]["prev"]) => (c === null ? null : c[measure]);
  const money = measure !== "purchases";
  const fig = (v: number | null) => (money ? <Amount value={v} t={figure} whole sign={measure === "savings" || measure === "budget" ? "always" : undefined} /> : <Sensitive t={figure}>{v ?? t.compare.none}</Sensitive>);
  const covClass = (m: Trends["months"][number]) => (m.beforeHistory ? "tr-cov__m--none" : !m.complete ? "tr-cov__m--current" : m.coverage.ratio === null ? "tr-cov__m--partial" : m.coverage.ratio >= 0.9 ? "tr-cov__m--full" : "tr-cov__m--partial");
  return (
    <>
      <PeriodBar frame={frame} />
      <div className="ex-dash">
        <section className="ex-card ex-span-3" style={{ gridColumn: "1 / -1" }}>
          <div className="ex-card__head" style={{ flexWrap: "wrap", gap: 8 }}>
            <span className="ex-card__title" style={{ flex: 1 }}>
              {t.trends.title}
            </span>
            <span style={{ minWidth: 180 }}>
              <Select aria-label={t.trends.measure} value={measure} onChange={(v) => setMeasure(v as M)} options={MEASURES.map((m) => ({ key: m, label: t.trends.measures[m] }))} />
            </span>
            <Segmented aria-label={t.trends.mode} value={mode} onChange={setMode} options={[{ value: "mom", label: t.trends.modes.mom }, { value: "yoy", label: t.trends.modes.yoy }]} />
          </div>
          <div className="ex-card__body ex-stack" style={{ gap: 10 }}>
            <div className="tr-cov" aria-label={t.trends.coverageCol}>
              {months.map((m) => (
                <span key={m.month} className={`tr-cov__m ${covClass(m)}`} title={m.coverage.ratio !== null ? t.state.coverage(formatPercent(m.coverage.ratio, locale)) : t.state.unverifiedHelp}>
                  {formatMonth(m.month, locale).slice(0, 4)}
                </span>
              ))}
            </div>
            <ChartToggle
              chart={
                <ColumnChart
                  items={months.map((m) => ({ key: m.month, label: shortMonth(m.month, locale), value: valueOf(m), incomplete: !m.complete && !m.beforeHistory, href: m.beforeHistory ? null : registerHref({ from: `${m.month}-01`, to: m.month === monthOf(frame.today) ? frame.today : monthEnd(m.month), perspective: frame.query.perspective }) }))}
                  figure={figure}
                  caption={t.trends.measures[measure]}
                />
              }
              table={
                <table className="ex-table">
                  <thead>
                    <tr>
                      <th>{t.trends.month}</th>
                      <th className="ex-num">{t.trends.value}</th>
                      <th className="ex-num">{t.trends.compared}</th>
                      <th className="ex-num">{t.trends.delta}</th>
                      <th>{t.trends.coverageCol}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {months.map((m) => {
                      const v = valueOf(m);
                      const c = cmpOf(m);
                      const cv = cmpValue(c);
                      const why = m.beforeHistory ? t.trends.beforeHistory : !m.complete ? t.trends.running : t.trends.notComparable;
                      return (
                        <tr key={m.month}>
                          <td>{formatMonth(m.month, locale)}</td>
                          <td className="ex-num">{m.beforeHistory ? <span className="ex-subtle">{t.trends.beforeHistory}</span> : measure === "budget" && !m.budget ? <span className="ex-subtle">{t.trends.budgetNone}</span> : fig(v)}</td>
                          <td className="ex-num">{cv !== null ? fig(cv) : <span className="ex-subtle">{c ? t.compare.none : why}</span>}</td>
                          <td className="ex-num">{cv !== null && v !== null ? <Delta ratio={cv !== 0 ? (v - cv) / Math.abs(cv) : null} goodWhenUp={measure !== "net"} t={figure} /> : <span className="ex-subtle">{t.compare.none}</span>}</td>
                          <td>
                            {m.beforeHistory ? null : m.coverage.ratio === null ? <Badge tone="outline">{t.state.unverified}</Badge> : <Percent ratio={m.coverage.ratio} t={figure} />}
                            {m.pendingLines ? <> <Badge tone="warning">{t.state.pendingLines(m.pendingLines)}</Badge></> : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              }
            />
            <span className="ex-help">{t.trends.help}</span>
          </div>
        </section>

        <section className="ex-card">
          <div className="ex-card__head">
            <span className="ex-card__title">{t.trends.habits}</span>
          </div>
          <div className="ex-card__body">
            <table className="ex-table">
              <thead>
                <tr>
                  <th>{t.trends.month}</th>
                  <th className="ex-num">{t.trends.purchasesCount}</th>
                  <th className="ex-num">{t.trends.averagePurchase}</th>
                </tr>
              </thead>
              <tbody>
                {months
                  .filter((m) => !m.beforeHistory)
                  .slice(-6)
                  .map((m) => (
                    <tr key={m.month}>
                      <td>
                        {formatMonth(m.month, locale)} {m.complete ? null : <Badge tone="outline">{t.trends.running}</Badge>}
                      </td>
                      <td className="ex-num">
                        <Sensitive t={figure}>{m.purchases}</Sensitive>
                      </td>
                      <td className="ex-num">
                        <Amount value={m.averagePurchase} t={figure} />
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="ex-card ex-span-2">
          <div className="ex-card__head">
            <span className="ex-card__title">{t.trends.prices}</span>
          </div>
          <div className="ex-card__body ex-stack" style={{ gap: 10 }}>
            <span className="ex-help">{t.trends.pricesHelp}</span>
            {products.inflation ? (
              <div className="tr-infl">
                <div className="ex-stack" style={{ gap: 2 }}>
                  <span className="ex-kpi__label">{t.trends.inflation}</span>
                  <span className="ex-kpi__value">{products.inflation.rate === null ? <span className="ex-subtle">{t.quality.unknown}</span> : <Percent ratio={products.inflation.rate} t={figure} sign="always" />}</span>
                </div>
                <span className="ex-stack" style={{ gap: 4, fontSize: 12 }}>
                  <span className="ex-subtle">{products.inflation.rate === null ? t.trends.inflationUnknown : t.trends.inflationHelp(products.inflation.common, products.inflation.excluded)}</span>
                  {products.inflation.share !== null ? (
                    <span className="ex-subtle">
                      <Sensitive t={figure}>{t.trends.basketShare(products.inflation.common, formatPercent(products.inflation.share, locale))}</Sensitive>
                    </span>
                  ) : null}
                  {products.inflation.rate !== null && !products.inflation.representative ? <Badge tone="warning">{t.trends.notRepresentative}</Badge> : null}
                </span>
              </div>
            ) : (
              <span className="ex-subtle">{t.trends.noComparison}</span>
            )}
            {products.products.length ? (
              <div style={{ overflowX: "auto" }}>
                <table className="ex-table">
                  <thead>
                    <tr>
                      <th>{t.trends.product}</th>
                      <th className="ex-num">{t.trends.quantity}</th>
                      <th className="ex-num">{t.trends.averagePrice}</th>
                      <th className="ex-num">{t.trends.priceChange}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {products.products.map((p) => (
                      <tr key={`${p.productId}|${p.unit}`}>
                        <td>{p.name ?? t.groups.none}</td>
                        <td className="ex-num">
                          <Sensitive t={figure}>{(p.quantityMilli / 1000).toLocaleString(locale, { maximumFractionDigits: 3 })}</Sensitive>
                        </td>
                        <td className="ex-num">
                          <Fill text={(x) => `${x} ${p.unit === "kg" ? t.trends.perKg : t.trends.perUnit}`}>
                            <Amount value={p.averagePrice} t={figure} />
                          </Fill>
                        </td>
                        <td className="ex-num">{p.change === null ? <span className="ex-subtle">{t.compare.none}</span> : <Delta ratio={p.change} t={figure} />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <span className="ex-subtle">{t.trends.noProducts}</span>
            )}
            {products.more ? <span className="ex-subtle" style={{ fontSize: 12 }}>{t.widgets.more(products.more)}</span> : null}
          </div>
        </section>
      </div>
    </>
  );
}
