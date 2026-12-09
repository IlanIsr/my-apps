"use client";

/**
 * Statistiques › Finances (ST-FI-01…08): balances are declared (never
 * synchronised), estimated and projected side by side; debts, receivables
 * and the net position from declared figures (unknown while one is
 * missing, never 0); monthly commitments and the effort ratio; principal
 * and interest of the period; allocated savings over twelve months.
 */

import Link from "next/link";

import { commitmentLabel } from "@/domain/commitments";
import { formatDay } from "@/domain/format";
import type { financesView } from "@/server/stats";

import { Badge } from "../../_ui/feedback";
import { Amount, Percent, usePrivacy } from "../../_ui/privacy";
import { useStatsTexts } from "../../_ui/stats-texts";
import { ColumnChart, Fill, PeriodBar, shortMonth } from "./kit";

type Data = Awaited<ReturnType<typeof financesView>>;
type Figure = { masked: string; unknown: string };

export function FinancesView({ data, figure }: { data: Data; figure: Figure }) {
  const t = useStatsTexts();
  const { locale } = usePrivacy();
  const day = (d: string) => formatDay(d, locale, { today: data.frame.today, year: true });
  const tile = (label: string, value: React.ReactNode, meta?: React.ReactNode, title?: string, href?: string) => {
    const body = (
      <>
        <span className="ex-kpi__label">{label}</span>
        <span className="ex-kpi__value">{value}</span>
        {meta ? <span className="ex-kpi__meta">{meta}</span> : null}
      </>
    );
    return href ? (
      <Link className="ex-kpi ex-kpi--link" href={href} title={title}>
        {body}
      </Link>
    ) : (
      <div className="ex-kpi" title={title}>
        {body}
      </div>
    );
  };
  // repayments whose split is unknown stay pending bank lines: the period's figures are then partial, never « nothing repaid »
  const pendingDebits = data.repayments.pendingDebits;
  const partial = pendingDebits ? <Badge tone="warning">{t.kpiMeta.pendingDebits(pendingDebits)}</Badge> : null;
  const partialHelp = pendingDebits ? t.finances.pendingDebitsHelp : undefined;
  const partialHref = pendingDebits ? "/transactions/imports#pending" : undefined;
  const basisOf = (c: Data["commitments"][number]) =>
    c.type === "installment"
      ? null
      : c.basis === "declared" && c.declared
        ? c.after
          ? t.finances.basis.declaredPlus(day(c.declared.date), c.after)
          : t.finances.basis.declared(day(c.declared.date))
        : c.basis === "movements"
          ? t.finances.basis.movements
          : c.incomplete?.firstDeclared
            ? t.finances.basis.unknownBefore(day(c.incomplete.firstDeclared))
            : c.incomplete
              ? t.finances.basis.incomplete
              : t.finances.basis.never;
  return (
    <>
      <PeriodBar frame={data.frame} hideCompare />
      <span className="ex-help" style={{ display: "block", marginBottom: 8 }}>
        {t.finances.periodNote(data.asOf.today ? null : day(data.asOf.date))}
      </span>
      <div className="ov-kpis" style={{ marginBottom: 16 }}>
        {tile(t.finances.liquidity, <Amount value={data.liquidity.declared} t={figure} whole />, data.liquidity.undeclared ? <Badge tone="warning">{t.kpiMeta.undeclared(data.liquidity.undeclared)}</Badge> : data.liquidity.projected !== null ? <Fill text={t.kpiMeta.projected}><Amount value={data.liquidity.projected} t={figure} whole estimated /></Fill> : null, undefined, "/statistics/finances/accounts")}
        {tile(t.finances.savingsAccounts, <Amount value={data.savings.declared} t={figure} whole />, data.savings.freshness === "old" || data.savings.freshness === "attention" ? <Badge tone="warning">{t.kpiMeta.declaredAgo(data.savings.oldestDays ?? 0)}</Badge> : null, undefined, "/statistics/finances/accounts")}
        {tile(t.finances.debt, <Amount value={data.debt.outstanding} t={figure} whole />, data.debt.unknown ? <Badge tone="warning">{t.kpiMeta.unknownDebt(data.debt.unknown)}</Badge> : null, undefined, "/statistics/finances/commitments")}
        {tile(t.finances.receivable, <Amount value={data.receivable} t={figure} whole direction="in" />, null, undefined, "/statistics/finances/commitments")}
        {tile(t.finances.netPosition, <Amount value={data.netPosition} t={figure} whole sign="always" />, null, t.finances.netPositionHelp)}
        {tile(t.finances.monthly, <Amount value={data.monthly} t={figure} whole />, data.effort !== null ? <Fill text={t.kpiMeta.ofIncome}><Percent ratio={data.effort} t={figure} /></Fill> : null, t.finances.effortHelp)}
        {tile(t.finances.principal, <Amount value={data.repayments.principal} t={figure} whole />, partial, partialHelp, partialHref)}
        {tile(t.finances.interest, <Amount value={data.repayments.interest} t={figure} whole />, partial, partialHelp, partialHref)}
        {tile(t.finances.allocated, <Amount value={data.allocated} t={figure} whole none={t.widgets.noAllocation} />, null, undefined, "/statistics/budgets")}
      </div>
      <div className="ex-dash">
        <section className="ex-card ex-span-2">
          <div className="ex-card__head">
            <span className="ex-card__title" style={{ flex: 1 }}>
              {t.finances.accounts}
            </span>
            <Link className="ex-btn ex-btn--link" href="/statistics/finances/accounts">
              {t.finances.manage}
            </Link>
          </div>
          <div className="ex-card__body" style={{ overflowX: "auto" }}>
            {data.accounts.length ? (
              <table className="ex-table">
                <thead>
                  <tr>
                    <th />
                    <th className="ex-num">{t.finances.declared}</th>
                    <th className="ex-num">{t.finances.estimated}</th>
                    <th className="ex-num">{t.finances.projected}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.accounts.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <Link href={`/statistics/finances/accounts/${a.id}`}>{a.name}</Link>
                        <div className="ex-subtle" style={{ fontSize: 12 }}>
                          {t.finances.types[a.type] ?? a.type}
                          {a.declared ? ` · ${t.widgets.declaredOn(day(a.declared.date))}` : ` · ${t.widgets.never}`}
                        </div>
                      </td>
                      <td className="ex-num">
                        <Amount value={a.declared?.amount ?? null} t={figure} />
                        {a.freshness.status === "old" || a.freshness.status === "attention" ? (
                          <div>
                            <Badge tone="warning">{t.kpiMeta.declaredAgo(a.freshness.ageDays ?? 0)}</Badge>
                          </div>
                        ) : null}
                      </td>
                      <td className="ex-num">
                        <Amount value={a.estimated} t={figure} estimated />
                        <div>
                          <Badge tone={a.reliability === "complete" ? "success" : "warning"}>{t.finances.reliability[a.reliability]}</Badge>
                        </div>
                      </td>
                      <td className="ex-num">
                        <Amount value={a.projected} t={figure} estimated />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="ex-subtle">{t.finances.noAccounts}</p>
            )}
            <p className="ex-subtle" style={{ fontSize: 12 }}>
              {t.widgets.accountsNote}
            </p>
          </div>
        </section>
        <section className="ex-card">
          <div className="ex-card__head">
            <span className="ex-card__title" style={{ flex: 1 }}>
              {t.finances.commitments}
            </span>
            <Link className="ex-btn ex-btn--link" href="/statistics/finances/commitments">
              {t.finances.manageCommitments}
            </Link>
          </div>
          <div className="ex-card__body">
            {data.commitments.length ? (
              <div className="ov-list">
                {data.commitments.map((c) => (
                  <Link key={c.id} href={`/statistics/finances/commitments/${c.id}`} className="ov-li">
                    <span className="ov-li__main">
                      <span className="ov-li__t">{commitmentLabel(c.name, locale)}</span>
                      <span className="ex-subtle" style={{ fontSize: 12 }}>
                        {t.finances.types[c.type] ?? c.type}
                        {c.counterparty ? ` · ${c.counterparty}` : ""}
                        {c.end ? ` · ${t.finances.ends(day(c.end))}` : ""}
                      </span>
                      {basisOf(c) ? (
                        <span className="ex-subtle" style={{ fontSize: 12 }} data-testid={`debt-basis-${c.basis}`}>
                          {basisOf(c)}
                        </span>
                      ) : null}
                    </span>
                    <span className="ex-stack" style={{ gap: 0, alignItems: "flex-end" }}>
                      <Amount value={c.outstanding} t={figure} whole direction={c.type === "receivable" ? "in" : undefined} />
                      {c.monthly ? (
                        <span className="ex-subtle" style={{ fontSize: 12 }}>
                          <Fill text={(x) => `${x} ${t.finances.perMonth}`}>
                            <Amount value={c.monthly} t={figure} whole />
                          </Fill>
                        </span>
                      ) : null}
                    </span>
                  </Link>
                ))}
              </div>
            ) : (
              <p className="ex-subtle">{t.finances.noCommitments}</p>
            )}
          </div>
        </section>
        <section className="ex-card ex-span-3" style={{ gridColumn: "1 / -1" }}>
          <div className="ex-card__head">
            <span className="ex-card__title">{t.finances.savingsHistory}</span>
          </div>
          <div className="ex-card__body">
            {data.savingsHistory.every((x) => x.allocated === null) ? (
              <p className="ex-subtle" data-testid="no-allocation">{t.finances.noAllocationYet}</p>
            ) : (
              <ColumnChart items={data.savingsHistory.map((m) => ({ key: m.month, label: shortMonth(m.month, locale), value: m.allocated }))} figure={figure} caption={t.finances.savingsHistory} />
            )}
          </div>
        </section>
      </div>
    </>
  );
}
