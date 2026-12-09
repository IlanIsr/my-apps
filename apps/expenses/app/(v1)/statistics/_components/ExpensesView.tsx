"use client";

/**
 * Statistiques › Dépenses: gross → refunds → reimbursements → net, personal
 * consumption vs what someone else paid, averages, breakdowns by nine
 * attributes (chart or table, comparison marker, drill-down), the spending
 * calendar, six months of evolution and the period's refunds.
 */

import { ReceiptText } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { type IsoDate, monthEnd, monthOf } from "@/domain/dates";
import { formatDay } from "@/domain/format";
import { operationHref, registerHref } from "@/domain/stats/drill";
import type { expensesView } from "@/server/stats";

import { Select } from "../../_ui/controls";
import { Badge, EmptyState } from "../../_ui/feedback";
import { Amount, Sensitive, usePrivacy } from "../../_ui/privacy";
import { useStatsTexts } from "../../_ui/stats-texts";
import { ChartToggle, ColumnChart, Delta, GroupTable, HBars, Heatmap, PeriodBar, useGroupLabel, shortMonth } from "./kit";

type Data = Awaited<ReturnType<typeof expensesView>>;
type Figure = { masked: string; unknown: string };
const DIMS = ["category", "subcategory", "merchant", "store", "payment", "account", "card", "nature", "recurrence"] as const;

export function ExpensesView({ data, labels, figure }: { data: Data; labels: Record<string, string>; figure: Figure }) {
  const t = useStatsTexts();
  const { locale } = usePrivacy();
  const label = useGroupLabel(labels);
  const [dim, setDim] = useState<(typeof DIMS)[number]>("category");
  const f = data.figures;
  const fr = data.frame;
  const drill = { from: fr.period.from, to: fr.period.through, perspective: fr.query.perspective };
  const b = data.breakdowns[dim] as { groups: { key: string; sum: number; count: number; previous: number | null }[]; total: number };
  const cmpNet = data.compare ? data.compare.netExpense : null;
  const day = (d: IsoDate) => formatDay(d, locale, { today: fr.today });
  const empty = f.grossExpense === 0 && f.refunds === 0 && f.reimbursements === 0 && f.thirdParty === 0;
  return (
    <>
      <PeriodBar frame={fr} />
      {empty ? (
        <EmptyState icon={<ReceiptText className="ex-ic ex-ic--lg" />} title={t.expenses.empty}>
          {t.expenses.emptyText}
        </EmptyState>
      ) : (
        <div className="ex-dash">
          <section className="ex-card">
            <div className="ex-card__head">
              <span className="ex-card__title">{t.expenses.summary}</span>
            </div>
            <div className="ex-card__body ex-stack" style={{ gap: 4 }}>
              <Row label={t.expenses.gross} href={registerHref({ ...drill, kinds: ["expense", "installment", "loan_pay", "debt_pay"] })}>
                <Amount value={f.grossExpense} t={figure} whole />
              </Row>
              <Row label={`− ${t.expenses.refunds}`} href={registerHref({ ...drill, kinds: ["refund"] })}>
                <Amount value={f.refunds} t={figure} whole />
              </Row>
              <Row label={`− ${t.expenses.reimbursements}`} href={registerHref({ ...drill, kinds: ["reimbursement"] })}>
                <Amount value={f.reimbursements} t={figure} whole />
              </Row>
              <Row label={<b>{t.expenses.net}</b>}>
                <span className="ex-row" style={{ gap: 6, alignItems: "center" }}>
                  {cmpNet !== null ? <Delta ratio={cmpNet !== 0 ? (f.netExpense - cmpNet) / Math.abs(cmpNet) : null} t={figure} /> : null}
                  <b>
                    <Amount value={f.netExpense} t={figure} whole />
                  </b>
                </span>
              </Row>
              {fr.query.perspective === "settlement" && f.unknownSettlement.transactions ? (
                <Row label={<Badge tone="warning">{t.kpiMeta.unknownSettlement("", f.unknownSettlement.transactions).trim()}</Badge>} href={registerHref({ ...drill, perspective: "settlement", settlement: "unknown" })}>
                  <Amount value={f.unknownSettlement.amount} t={figure} whole />
                </Row>
              ) : null}
              <hr style={{ border: 0, borderTop: "1px solid var(--border)", margin: "8px 0" }} />
              <Row label={<span title={t.expenses.consumptionHelp}>{t.expenses.consumption}</span>}>
                <Amount value={f.consumption} t={figure} whole />
              </Row>
              <Row label={t.expenses.thirdParty} href={registerHref({ ...drill, kinds: ["thirdparty"] })}>
                <Amount value={f.thirdParty} t={figure} whole />
              </Row>
              <hr style={{ border: 0, borderTop: "1px solid var(--border)", margin: "8px 0" }} />
              <Row label={t.expenses.dailyAverage}>
                <Amount value={fr.period.elapsedDays ? Math.round(f.netExpense / fr.period.elapsedDays) : null} t={figure} whole />
              </Row>
              <Row label={t.expenses.averagePurchase}>
                <Amount value={f.purchases ? Math.round(f.grossExpense / f.purchases) : null} t={figure} whole />
              </Row>
              <Row label={t.expenses.purchases}>
                <Sensitive t={figure}>{f.purchases}</Sensitive>
              </Row>
            </div>
          </section>

          <section className="ex-card ex-span-2">
            <div className="ex-card__head">
              <span className="ex-card__title" style={{ flex: 1 }}>
                {t.expenses.breakdown}
              </span>
              <span style={{ minWidth: 190 }}>
                <Select aria-label={t.expenses.by} value={dim} onChange={(v) => setDim(v as (typeof DIMS)[number])} options={DIMS.map((d) => ({ key: d, label: t.expenses.breakdowns[d] }))} />
              </span>
            </div>
            <div className="ex-card__body">
              {b.groups.length ? (
                <ChartToggle
                  chart={<HBars groups={b.groups} total={b.total} label={label} drill={drill} top={8} figure={figure} />}
                  table={<GroupTable groups={b.groups} total={b.total} label={label} drill={drill} figure={figure} caption={t.expenses.breakdowns[dim]} />}
                />
              ) : (
                <p className="ex-subtle">{t.expenses.empty}</p>
              )}
            </div>
          </section>

          <section className="ex-card ex-span-2">
            <div className="ex-card__head">
              <span className="ex-card__title">{t.expenses.heatmap}</span>
            </div>
            <div className="ex-card__body ex-stack" style={{ gap: 8 }}>
              <span className="ex-help">{t.expenses.heatmapHelp}</span>
              {data.heatmap.length <= 62 ? <Heatmap days={data.heatmap} through={fr.period.through} drill={drill} /> : <ColumnChart items={weekly(data.heatmap)} figure={figure} caption={t.expenses.heatmap} />}
            </div>
          </section>

          <section className="ex-card">
            <div className="ex-card__head">
              <span className="ex-card__title">{t.expenses.evolution}</span>
            </div>
            <div className="ex-card__body ex-stack" style={{ gap: 6 }}>
              <ColumnChart
                items={data.evolution.map((m) => ({ key: m.month, label: shortMonth(m.month, locale), value: m.beforeHistory ? null : m.net, incomplete: m.incomplete, href: m.beforeHistory ? null : registerHref({ ...drill, from: `${m.month}-01`, to: m.month === monthOf(fr.today) ? fr.today : monthEnd(m.month) }) }))}
                figure={figure}
                caption={t.expenses.evolution}
              />
              <span className="ex-subtle" style={{ fontSize: 12 }}>{t.expenses.evolutionHelp}</span>
            </div>
          </section>

          <section className="ex-card ex-span-2">
            <div className="ex-card__head">
              <span className="ex-card__title">{t.expenses.refundsList}</span>
            </div>
            <div className="ex-card__body">
              {data.refunds.length ? (
                <div className="ov-list">
                  {data.refunds.map((r) => (
                    <Link key={r.id} href={operationHref(r.id)} className="ov-li">
                      <span className="ov-li__date">{day(r.date)}</span>
                      <span className="ov-li__main">
                        <span className="ov-li__t">{r.kind === "refund" ? t.expenses.refund : t.expenses.reimbursement}</span>
                        <span className="ex-subtle" style={{ fontSize: 12 }}>
                          {r.original ? t.expenses.linked : null}
                          {r.status === "pending" ? <Badge tone="outline">{t.expenses.pendingStatus}</Badge> : null}
                        </span>
                      </span>
                      <Amount value={r.amount} t={figure} direction="in" />
                    </Link>
                  ))}
                </div>
              ) : (
                <p className="ex-subtle">{t.expenses.refundsEmpty}</p>
              )}
            </div>
          </section>
        </div>
      )}
    </>
  );
}

function Row({ label, children, href }: { label: React.ReactNode; children: React.ReactNode; href?: string }) {
  const body = (
    <>
      <span className="ex-subtle">{label}</span>
      {children}
    </>
  );
  return href ? (
    <Link className="ov-kv" href={href} style={{ textDecoration: "none", color: "inherit" }}>
      {body}
    </Link>
  ) : (
    <div className="ov-kv">{body}</div>
  );
}

/** Long periods: net expense per week instead of a calendar. */
function weekly(days: { date: IsoDate; sum: number }[]) {
  const out: { key: string; label: string; value: number }[] = [];
  for (let i = 0; i < days.length; i += 7) {
    const chunk = days.slice(i, i + 7);
    out.push({ key: chunk[0]!.date, label: chunk[0]!.date.slice(5), value: chunk.reduce((s, d) => s + d.sum, 0) });
  }
  return out;
}
