"use client";

/**
 * One analysis result drawn as bars, a line, a donut or a table (O-002):
 * the visual actually allowed for its dimension and measure; every group
 * opens the register with the analysis's dates and filter.
 */

import Link from "next/link";

import { type AnalysisResult, effectiveVisual } from "@/domain/stats/analysis";
import { drillOfGroup, registerHref } from "@/domain/stats/drill";
import type { AnalysisConfigStored } from "@/server/analyses";

import { Amount, Percent, Sensitive, usePrivacy } from "../../_ui/privacy";
import { useStatsTexts } from "../../_ui/stats-texts";
import { Donut, Fill, LineChart, useGroupLabel } from "./kit";

type Figure = { masked: string; unknown: string };

export function AnalysisChart({
  result,
  config,
  labels,
  figure,
  top,
  compact,
  from,
  to,
}: {
  result: AnalysisResult;
  config: Pick<AnalysisConfigStored, "dimension" | "measure" | "visual" | "perspective" | "filters">;
  labels: Record<string, string>;
  figure: Figure;
  top?: number;
  compact?: boolean;
  from?: string;
  to?: string;
}) {
  const t = useStatsTexts();
  const { level } = usePrivacy();
  const label = useGroupLabel(labels);
  const visual = effectiveVisual(config.dimension, config.measure, config.visual).visual;
  const base = from && to ? { from, to, perspective: config.perspective } : null;
  if (!result.groups.length) {
    return (
      <div className="ex-empty" style={{ padding: 16 }}>
        <div className="ex-empty__title">{t.analysis.empty}</div>
        <div className="ex-empty__text">{t.analysis.emptyText}</div>
      </div>
    );
  }
  const value = (v: number, sum: number) =>
    config.measure === "count" ? <Sensitive t={figure}>{v}</Sensitive> : config.measure === "pct" ? <Percent ratio={v} t={figure} /> : <Amount value={config.measure === "avg" ? v : sum} t={figure} whole />;
  const shown = top ? result.groups.slice(0, top) : result.groups;
  const more = result.groups.length - shown.length;
  const max = Math.max(1, ...result.groups.map((g) => Math.abs(config.measure === "sum" || config.measure === "evo" ? g.sum : g.value)));
  const unknown = result.unknown.transactions ? (
    <span className="ex-subtle" style={{ fontSize: 12 }}>
      <Fill text={(x) => t.analysis.unknown(x, result.unknown.transactions)}>
        <Amount value={result.unknown.sum} t={figure} whole />
      </Fill>
    </span>
  ) : null;
  if (visual === "line") {
    return (
      <div className="ex-stack" style={{ gap: 6 }}>
        <LineChart items={result.groups.map((g) => ({ key: g.key, label: label(g.key), value: config.measure === "count" || config.measure === "pct" || config.measure === "avg" ? g.value : g.sum }))} caption={t.analysis.title} />
        {unknown}
      </div>
    );
  }
  if (visual === "donut") {
    return (
      <div className="ex-stack" style={{ gap: 6 }}>
        <Donut groups={result.groups.map((g) => ({ key: g.key, value: g.sum }))} label={label} caption={t.analysis.title} figure={figure} />
        {unknown}
      </div>
    );
  }
  if (visual === "table") {
    return (
      <div className="ex-stack" style={{ gap: 6 }}>
        <div style={{ overflowX: "auto" }}>
          <table className="ex-table">
            <thead>
              <tr>
                <th>{t.analysis.dims[result.dimension]}</th>
                <th className="ex-num">{t.analysis.measures[config.measure]}</th>
                {compact ? null : <th className="ex-num">{t.analysis.measures.count}</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((g) => {
                const d = base ? drillOfGroup(g.key, base) : null;
                return (
                  <tr key={g.key}>
                    <td>{d ? <Link href={registerHref(d)}>{label(g.key)}</Link> : label(g.key)}</td>
                    <td className="ex-num">{value(g.value, g.sum)}</td>
                    {compact ? null : (
                      <td className="ex-num">
                        <Sensitive t={figure}>{g.count}</Sensitive>
                      </td>
                    )}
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
                  <Amount value={result.total} t={figure} whole />
                </td>
                {compact ? null : (
                  <td className="ex-num">
                    <Sensitive t={figure}>{result.transactions}</Sensitive>
                  </td>
                )}
              </tr>
            </tfoot>
          </table>
        </div>
        {more > 0 ? <span className="ex-subtle" style={{ fontSize: 12 }}>{t.widgets.more(more)}</span> : null}
        {unknown}
      </div>
    );
  }
  return (
    <div className="ex-stack" style={{ gap: 6 }}>
      <div className="ex-hbars">
        {shown.map((g) => {
          const d = base ? drillOfGroup(g.key, base) : null;
          const v = config.measure === "sum" || config.measure === "evo" ? g.sum : g.value;
          const body = (
            <>
              <span className="ex-hbar__name" title={label(g.key)}>
                {label(g.key)}
              </span>
              <span className="ex-hbar__track ex-chart-plot" data-masked="">
                <span className="ex-hbar__fill" style={{ width: `${(Math.max(0, v) / max) * 100}%` }} title={level === "visible" ? label(g.key) : undefined} />
              </span>
              <span className="ex-hbar__end">{value(g.value, g.sum)}</span>
            </>
          );
          return d ? (
            <Link key={g.key} href={registerHref(d)} className="ex-hbar">
              {body}
            </Link>
          ) : (
            <div key={g.key} className="ex-hbar">
              {body}
            </div>
          );
        })}
      </div>
      {more > 0 ? <span className="ex-subtle" style={{ fontSize: 12 }}>{t.widgets.more(more)}</span> : null}
      {unknown}
    </div>
  );
}
