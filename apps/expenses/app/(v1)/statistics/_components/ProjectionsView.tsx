"use client";

/**
 * Statistiques › Projections (Phase 9, ST-PR-01…07, IMPL_REF §4): the
 * shared engine's result for the chosen horizon and scenario — starting
 * point with each declaration's date and freshness, the three scenarios'
 * month-end liquidity, the monthly table (cash rows, then the accounting
 * view), the month detail with every source (drill-down), commitments
 * ending, debt evolution, missing information and the assumptions. Every
 * figure is an estimate and says so; nothing unknown is shown as 0.
 */

import { CalendarClock, Info, OctagonAlert, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";

import { commitmentLabel } from "@/domain/commitments";
import type { IsoDate } from "@/domain/dates";
import { formatDay, formatMonth, formatPercent } from "@/domain/format";
import type { Agorot } from "@/domain/money";
import { SCENARIOS } from "@/domain/projection-settings";
import type { MonthRow, ProjectionResult } from "@/domain/projection/engine";
import { operationHref } from "@/domain/stats/drill";
import type { FlowRef } from "@/server/projections";

import { Segmented } from "../../_ui/controls";
import { Badge, EmptyState } from "../../_ui/feedback";
import { Amount, usePrivacy } from "../../_ui/privacy";
import { useStatsTexts } from "../../_ui/stats-texts";
import { Fill, shortMonth } from "./kit";
import { useAppRouter } from "../../_ui/navigation";

type Figure = { masked: string; unknown: string };
type RowKey = "income" | "fixed" | "loans" | "installments" | "cards" | "receivables" | "other";

export function ProjectionsView({ result, refs, allocated, figure }: { result: ProjectionResult; refs: Record<string, FlowRef>; allocated: Agorot | null; figure: Figure }) {
  const t = useStatsTexts();
  const p = t.projections;
  const { locale } = usePrivacy();
  const router = useAppRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const [selected, setSelected] = useState<string | null>(result.rows.find((r) => r.negative.length)?.month ?? null);
  const go = (k: string, v: string) => {
    const q = new URLSearchParams(sp.toString());
    q.set(k, v);
    router.push(`${path}?${q.toString()}`);
  };
  const day = (d: IsoDate) => formatDay(d, locale, { today: result.today, year: true });
  const label = (r: MonthRow) => (r.partial ? p.restOfMonth(formatMonth(r.month, locale)) : formatMonth(r.month, locale));
  const tone = result.reliability === "unreliable" ? "danger" : result.reliability === "reduced" ? "warning" : "info";
  const Icon = result.reliability === "unreliable" ? OctagonAlert : result.reliability === "reduced" ? TriangleAlert : Info;
  const money = (v: Agorot | null, est = true) => <Amount value={v} t={figure} whole estimated={est && v !== null} />;
  const sel = result.rows.find((r) => r.month === selected) ?? null;
  const row = (title: string, get: (r: MonthRow) => Agorot | null, opts: { strong?: boolean; est?: boolean; skipZero?: boolean; key?: RowKey } = {}) => {
    if (opts.skipZero && result.rows.every((r) => (get(r) ?? 0) === 0)) return null;
    return (
      <tr>
        <td>{opts.strong ? <b>{title}</b> : title}</td>
        {result.rows.map((r) => {
          const v = get(r);
          return (
            <td key={r.month} className="ex-num" style={v !== null && v < 0 && opts.strong ? { color: "var(--danger)" } : undefined}>
              {opts.strong ? <b>{money(v, opts.est ?? true)}</b> : money(v, opts.est ?? true)}
            </td>
          );
        })}
      </tr>
    );
  };
  return (
    <div className="ex-stack" style={{ gap: 14 }}>
      <div className="ov-controls st-bar">
        <Segmented aria-label={p.horizon} value={String(result.horizon) as "3" | "6" | "12"} onChange={(v) => go("h", v)} options={(["3", "6", "12"] as const).map((h) => ({ value: h, label: p.months(Number(h)) }))} />
        <Segmented aria-label={p.scenario} value={result.scenario} onChange={(v) => go("scenario", v)} options={SCENARIOS.map((s) => ({ value: s, label: p.scenarios[s] }))} />
        <span style={{ flex: 1 }} />
        <Link className="ex-btn ex-btn--secondary ex-btn--sm" href="/settings/projections">
          {p.settings}
        </Link>
      </div>

      <div className={`ex-alert ex-alert--${tone}`} data-testid="projection-banner">
        <Icon className="ex-ic" aria-hidden />
        <div className="ex-alert__body">
          <div className="ex-alert__title">
            {p.start.title} : {result.start.accounts.map((a) => (a.declared ? day(a.declared.date) : "—")).filter((d, i, all) => all.indexOf(d) === i).join(", ") || p.rows.unknown} · <Badge tone={tone === "info" ? "success" : tone}>{p.reliability[result.reliability]}</Badge>
          </div>
          {p.reliabilityHelp[result.reliability]} {p.disclaimer}
        </div>
      </div>
      {result.firstNegative ? (
        <div className="ex-alert ex-alert--danger" data-testid="projection-negative">
          <OctagonAlert className="ex-ic" aria-hidden />
          <div className="ex-alert__body">{p.firstNegative(day(result.firstNegative))}</div>
        </div>
      ) : (
        // D-027: never « no negative balance » when the projection could not be computed
        <p className="ex-subtle" style={{ margin: 0 }} data-testid="projection-negatives">
          {result.outlook.status === "none" ? p.noNegative : result.outlook.status === "partial" ? p.negativePartial(result.outlook.unknownMonths.map((m) => formatMonth(m, locale)).join(", ")) : p.negativeUnknown}
        </p>
      )}

      <section className="ex-card">
        <div className="ex-card__head">
          <span className="ex-card__title">{p.chartCaption}</span>
        </div>
        <div className="ex-card__body">
          <ProjectionChart result={result} />
        </div>
      </section>

      <section className="ex-card">
        <div className="ex-card__head">
          <span className="ex-card__title">{p.title}</span>
          <span className="ex-subtle" style={{ fontSize: 12, marginInlineStart: "auto" }}>
            {p.scenarios[result.scenario]} · {p.months(result.horizon)}
          </span>
        </div>
        <div className="ex-card__body" style={{ overflowX: "auto" }}>
          <table className="ex-table" data-testid="projection-table">
            <thead>
              <tr>
                <th />
                {result.rows.map((r) => (
                  <th key={r.month} className="ex-num">
                    <button type="button" className="ov-linkish" aria-pressed={selected === r.month} onClick={() => setSelected(r.month)}>
                      {r.partial ? p.restOfMonth(shortMonth(r.month, locale)) : shortMonth(r.month, locale)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.incomePlanned ? (
                row(p.rows.income, (r) => r.income.known, { est: false })
              ) : (
                <tr data-testid="income-not-planned">
                  <td>{p.rows.income}</td>
                  {result.rows.map((r) => (
                    <td key={r.month} className="ex-num ex-subtle">
                      {p.rows.incomeNone}
                    </td>
                  ))}
                </tr>
              )}
              {row(p.rows.incomeEstimated, (r) => r.income.estimated, { skipZero: true })}
              {row(`− ${p.rows.fixed}`, (r) => r.fixed.known, { est: false })}
              {row(`− ${p.rows.fixedEstimated}`, (r) => r.fixed.estimated, { skipZero: true })}
              {row(`− ${p.rows.variable}`, (r) => r.variable)}
              {row(`− ${p.rows.loans}`, (r) => r.loans, { est: false, skipZero: true })}
              {row(`− ${p.rows.installments}`, (r) => r.installments, { est: false, skipZero: true })}
              {row(`− ${p.rows.cards}`, (r) => r.cards, { est: false, skipZero: true })}
              {row(p.rows.receivables, (r) => r.receivables, { est: false, skipZero: true })}
              {row(p.rows.other, (r) => r.other, { est: false, skipZero: true })}
              {row(p.rows.net, (r) => r.net, { strong: true })}
              {row(result.start.complete === null ? p.rows.knownLiquidity : p.rows.liquidity, (r) => r.liquidityEnd, { strong: true })}
              {result.exposure.items.some((x) => x.cash !== null) ? row(p.rows.ifSettled, (r) => r.liquidityIfSettled) : null}
              <tr>
                <td>{p.rows.low}</td>
                {result.rows.map((r) => (
                  <td key={r.month} className="ex-num" style={r.low && r.low.amount < 0 ? { color: "var(--danger)" } : undefined}>
                    {r.low ? (
                      <>
                        {money(r.low.amount)}
                        <div className="ex-subtle" style={{ fontSize: 11 }}>
                          {day(r.low.date)}
                        </div>
                      </>
                    ) : (
                      money(null)
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td colSpan={result.rows.length + 1} className="ex-subtle" style={{ fontSize: 12, paddingTop: 14 }}>
                  <b>{p.rows.accounting}</b>
                </td>
              </tr>
              {row(p.rows.accIncome, (r) => r.accounting.income)}
              {row(`− ${p.rows.accExpense}`, (r) => r.accounting.expense)}
              {row(p.rows.potential, (r) => r.accounting.potentialSavings, { strong: true })}
            </tbody>
          </table>
          <p className="ex-subtle" style={{ fontSize: 12 }}>{p.partialNote}</p>
        </div>
      </section>

      {result.exposure.count ? (
        <section className="ex-card" data-testid="projection-exposure">
          <div className="ex-card__head">
            <span className="ex-card__title">{p.exposure.title}</span>
          </div>
          <div className="ex-card__body ex-stack" style={{ gap: 6 }}>
            <span className="ex-help">{p.exposure.help}</span>
            <div className="ov-list">
              {result.exposure.items.map((x) => (
                <Link key={x.id} href={x.href} className="ov-li ov-li--warn">
                  <span className="ov-li__date">{day(x.dueDate)}</span>
                  <span className="ov-li__main">
                    <span className="ov-li__t">{commitmentLabel(x.name, locale)}</span>
                  </span>
                  {x.cash === null ? <span className="ex-subtle">{p.exposure.unknownCash}</span> : <Amount value={x.cash} t={figure} direction={x.cash > 0 ? "in" : undefined} />}
                </Link>
              ))}
            </div>
            {result.exposure.items.some((x) => x.cash !== null) ? (
              <Fill text={p.exposure.impact}>
                <Amount value={result.exposure.calculable} t={figure} sign="always" />
              </Fill>
            ) : null}
          </div>
        </section>
      ) : null}

      <div className="ex-dash">
        <section className="ex-card ex-span-2">
          <div className="ex-card__head">
            <span className="ex-card__title">{p.details.title}</span>
            {sel ? <span className="ex-subtle" style={{ marginInlineStart: "auto", fontSize: 12 }}>{label(sel)}</span> : null}
          </div>
          <div className="ex-card__body" data-testid="projection-detail">
            {!sel ? (
              <p className="ex-subtle">{p.details.pick}</p>
            ) : (
              <div className="ex-stack" style={{ gap: 6 }}>
                {sel.negative.map((n) => (
                  <Badge key={n.from} tone="danger">
                    {p.negative(day(n.from), day(n.to))}
                  </Badge>
                ))}
                {(["income", "fixed", "loans", "installments", "cards", "receivables", "other"] as const).flatMap((k) => sel.sources[k]).length === 0 ? <p className="ex-subtle">{p.details.empty}</p> : null}
                <div className="ov-list">
                  {(["income", "fixed", "loans", "installments", "cards", "receivables", "other"] as const)
                    .flatMap((k) => sel.sources[k].map((id) => ({ id, k })))
                    .map(({ id }) => refs[id] && { id, ...refs[id]! })
                    .filter((x): x is FlowRef & { id: string } => !!x)
                    .sort((a, b) => a.date.localeCompare(b.date))
                    .map((f) => (
                      <Link key={f.id} href={f.href} className="ov-li">
                        <span className="ov-li__date">{day(f.date)}</span>
                        <span className="ov-li__main">
                          <span className="ov-li__t">{f.label || (f.txKind ? (t.groups.types[f.txKind] ?? t.projections.rows[f.txKind === "card_bill" ? "cards" : "other"]) : "—")}</span>
                          <span className="ex-subtle" style={{ fontSize: 12 }}>
                            {p.rows[f.kind === "fixed" ? "fixed" : f.kind === "loan" || f.kind === "debt" ? "loans" : f.kind === "installment" ? "installments" : f.kind === "card" ? "cards" : f.kind === "receivable" ? "receivables" : f.kind === "income" ? "income" : "other"]}
                            {f.certainty === "estimated" ? ` · ${t.quality.estimated}` : ""}
                            {f.unverified ? ` · ${p.unverified}` : ""}
                          </span>
                        </span>
                        <Amount value={f.amount} t={figure} estimated={f.certainty === "estimated"} direction={f.amount > 0 ? "in" : undefined} />
                      </Link>
                    ))}
                </div>
                {sel.variable !== null ? (
                  <div className="ov-kv">
                    <span>{p.rows.variable}</span>
                    {money(-sel.variable)}
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </section>

        <section className="ex-card">
          <div className="ex-card__head">
            <span className="ex-card__title">{p.savings.title}</span>
          </div>
          <div className="ex-card__body ex-stack" style={{ gap: 6 }}>
            <div className="ov-kv">
              <span>{p.savings.potential}</span>
              {money(result.rows.reduce<number | null>((s, r) => (s === null || r.accounting.potentialSavings === null ? null : s + r.accounting.potentialSavings), 0))}
            </div>
            <div className="ov-kv">
              <span>{p.savings.allocated}</span>
              <Amount value={allocated} t={figure} whole none={t.widgets.noAllocation} />
            </div>
            <div className="ov-kv">
              <span>{p.savings.liquidity}</span>
              {money(result.rows.at(-1)?.liquidityEnd ?? null)}
            </div>
            <span className="ex-help">{p.savings.note}</span>
          </div>
        </section>

        <section className="ex-card ex-span-2">
          <div className="ex-card__head">
            <span className="ex-card__title">{p.start.title}</span>
          </div>
          <div className="ex-card__body" style={{ overflowX: "auto" }}>
            <table className="ex-table">
              <thead>
                <tr>
                  <th>{p.start.account}</th>
                  <th className="ex-num">{p.start.declared}</th>
                  <th>{p.start.date}</th>
                  <th className="ex-num">{p.start.estimate}</th>
                  <th>{p.start.use}</th>
                </tr>
              </thead>
              <tbody>
                {result.start.accounts.map((a) => (
                  <tr key={a.accountId}>
                    <td>
                      <Link href={`/statistics/finances/accounts/${a.accountId}`}>{a.name}</Link>
                    </td>
                    <td className="ex-num">
                      <Amount value={a.declared?.amount ?? null} t={figure} />
                    </td>
                    <td>{a.declared ? day(a.declared.date) : "—"}</td>
                    <td className="ex-num">
                      <Amount value={a.estimated} t={figure} estimated />
                    </td>
                    <td>
                      <Badge tone={a.freshness.status === "recent" ? "success" : a.freshness.status === "attention" ? "warning" : "danger"}>{p.start.statuses[a.freshness.status]}</Badge>
                    </td>
                  </tr>
                ))}
                {result.start.undeclared.map((a) => (
                  <tr key={a.accountId}>
                    <td>
                      <Link href={`/statistics/finances/accounts/${a.accountId}`}>{a.name}</Link>
                    </td>
                    <td className="ex-num">
                      <Amount value={null} t={figure} />
                    </td>
                    <td>—</td>
                    <td />
                    <td>
                      <Badge tone="warning">{p.start.undeclared}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="ex-stack" style={{ gap: 4, fontSize: 12 }} data-testid="projection-start">
              {result.start.amount !== null ? (
                <b>
                  <Fill text={(x) => p.start.known(x, result.start.accounts.length)}>
                    <Amount value={result.start.amount} t={figure} whole />
                  </Fill>
                </b>
              ) : (
                <span>{p.rows.unknown}</span>
              )}
              {result.start.undeclared.length ? (
                <span style={{ color: "var(--warning)" }}>{p.start.completeUnknown(result.start.undeclared.length)}</span>
              ) : result.start.complete !== null ? (
                <Fill text={p.start.complete}>
                  <Amount value={result.start.complete} t={figure} whole />
                </Fill>
              ) : null}
              <span className="ex-subtle">{p.start.note}</span>
            </div>
          </div>
        </section>

        <section className="ex-card">
          <div className="ex-card__head">
            <span className="ex-card__title">{p.endings.title}</span>
          </div>
          <div className="ex-card__body">
            {result.endings.length ? (
              <div className="ov-list">
                {result.endings.map((e) => (
                  <Link key={e.id} href={`/statistics/finances/commitments/${e.id}`} className="ov-li">
                    <span className="ov-li__main">
                      <span className="ov-li__t">{commitmentLabel(e.name, locale)}</span>
                      <span className="ex-subtle" style={{ fontSize: 12 }}>
                        {p.endings.ends(day(e.endDate))}
                        {e.within ? null : ` · ${p.endings.outside}`}
                      </span>
                    </span>
                    {e.within && e.freed ? (
                      <Badge tone="success">
                        <Fill text={p.endings.freed}>
                          <Amount value={e.freed} t={figure} whole />
                        </Fill>
                      </Badge>
                    ) : null}
                  </Link>
                ))}
              </div>
            ) : (
              <p className="ex-subtle">{p.endings.none}</p>
            )}
          </div>
        </section>

        <section className="ex-card ex-span-2">
          <div className="ex-card__head">
            <span className="ex-card__title">{p.debt.title}</span>
          </div>
          <div className="ex-card__body" style={{ overflowX: "auto" }}>
            {result.debt.some((d) => d.values.some((v) => v !== null)) ? (
              <table className="ex-table">
                <thead>
                  <tr>
                    <th />
                    {result.rows.map((r) => (
                      <th key={r.month} className="ex-num">
                        {shortMonth(r.month, locale)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.debt.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <Link href={`/statistics/finances/commitments/${d.id}`}>{commitmentLabel(d.name, locale)}</Link>
                      </td>
                      {d.values.map((v, i) => (
                        <td key={i} className="ex-num">
                          {money(v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="ex-subtle">{p.debt.none}</p>
            )}
          </div>
        </section>

        <section className="ex-card">
          <div className="ex-card__head">
            <span className="ex-card__title">{p.assumptions.title}</span>
          </div>
          <div className="ex-card__body ex-stack" style={{ gap: 6, fontSize: 13 }} data-testid="projection-assumptions">
            <span>{p.assumptions.method(p.assumptions.methods[result.assumptions.method])}</span>
            <span>
              {p.rows.variable} : {p.assumptions.sources[result.assumptions.variable.source]}
            </span>
            {result.assumptions.variable.detail?.length ? (
              <span data-testid="variable-detail">
                {p.assumptions.monthsUsed}{" "}
                {result.assumptions.variable.detail.map((d, i) => (
                  <span key={d.month}>
                    {i ? " · " : ""}
                    {formatMonth(d.month, locale)} <Amount value={d.amount} t={figure} whole />
                    {d.coverage && d.coverage !== "complete" ? ` (${p.assumptions.coverage[d.coverage]})` : ""}
                  </span>
                ))}
              </span>
            ) : result.assumptions.variable.months.length ? (
              <span>{p.assumptions.months(result.assumptions.variable.months.map((m) => formatMonth(m, locale)).join(", "))}</span>
            ) : null}
            <span className="ex-help">{p.assumptions.composition}</span>
            <span>{p.assumptions.variable(formatPercent(result.assumptions.variablePct / 100, locale, { sign: "always" }))}</span>
            <span>{p.assumptions.income(formatPercent(result.assumptions.incomePct / 100, locale, { sign: "always" }))}</span>
            <span>
              {result.assumptions.excludeOneOff ? (
                <Fill text={p.assumptions.oneOff}>
                  <Amount value={result.assumptions.oneOffThreshold} t={figure} whole />
                </Fill>
              ) : (
                p.assumptions.oneOffOff
              )}
            </span>
            {result.assumptions.variable.source === "budget" ? <span className="ex-help">{p.budgetNet}</span> : null}
            {result.assumptions.variable.oneOffItems?.length ? (
              <span>
                <Fill text={(x) => p.oneOffs(result.assumptions.variable.oneOffItems!.length, x)}>
                  <Amount value={result.assumptions.variable.oneOffItems.reduce((a, x) => a + x.amount, 0)} t={figure} whole />
                </Fill>{" "}
                {result.assumptions.variable.oneOffItems.slice(0, 5).map((x) => (
                  <Link key={x.txId} href={operationHref(x.txId)} style={{ marginInlineEnd: 6 }}>
                    {day(x.date)}
                  </Link>
                ))}
              </span>
            ) : null}
            <span className="ex-help">{p.assumptions.fixed}</span>
            <ul style={{ margin: 0, paddingInlineStart: 18 }} className="ex-help" data-testid="projection-limitations">
              {result.assumptions.limitations.map((l) => (
                <li key={l}>{p.limitations[l]}</li>
              ))}
            </ul>
            <Link className="ex-btn ex-btn--link" href="/settings/projections">
              {p.settings}
            </Link>
          </div>
        </section>

        <section className="ex-card ex-span-3" style={{ gridColumn: "1 / -1" }}>
          <div className="ex-card__head">
            <span className="ex-card__title">{p.missing.title}</span>
          </div>
          <div className="ex-card__body" data-testid="projection-missing">
            <ul style={{ margin: 0, paddingInlineStart: 18, fontSize: 13 }} className="ex-stack">
              {result.missing.map((m, i) => (
                <li key={i}>
                  {m.kind === "undeclared-account"
                    ? p.missing["undeclared-account"](m.name)
                    : m.kind === "old-balance" || m.kind === "stale-balance"
                      ? p.missing[m.kind](m.name, m.ageDays)
                      : m.kind === "history"
                        ? p.missing.history(m.usable, m.minMonths, m.fallback)
                        : m.kind === "estimated-amounts"
                          ? p.missing["estimated-amounts"](m.count)
                          : m.kind === "undated" || m.kind === "probable" || m.kind === "awaiting"
                            ? p.missing[m.kind](m.count)
                            : m.kind === "unverified-card-debits"
                              ? p.missing["unverified-card-debits"](m.count)
                              : m.kind === "assumed-payment-day" || m.kind === "loan-rate-unknown"
                              ? p.missing[m.kind](m.name)
                              : m.kind === "no-planned-income"
                                ? (
                                    <>
                                      {p.missing["no-planned-income"](m.recentIncome)}{" "}
                                      <Link href="/settings/recurring/new">{p.planIncome}</Link>
                                    </>
                                  )
                                : p.missing["irregular-income"]}
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>
    </div>
  );
}

/** Month-end liquidity of the three scenarios from the starting point; the chosen one dashed (estimate), the negative zone shaded. */
function ProjectionChart({ result }: { result: ProjectionResult }) {
  const t = useStatsTexts();
  const p = t.projections;
  const { locale } = usePrivacy();
  const W = 640;
  const H = 220;
  const L = 16;
  const B = 180;
  const series = (["optimistic", "realistic", "conservative"] as const).map((s) => ({ s, values: [result.start.amount, ...result.scenarios[s]] }));
  const all = series.flatMap((x) => x.values).filter((v): v is number => v !== null);
  if (result.start.amount === null || !all.length) {
    return <EmptyState icon={<CalendarClock className="ex-ic ex-ic--lg" />} title={p.rows.unknown}>{p.reliabilityHelp.unreliable}</EmptyState>;
  }
  const max = Math.max(0, ...all);
  const min = Math.min(0, ...all, ...result.rows.map((r) => r.low?.amount ?? 0));
  const span = max - min || 1;
  const y = (v: number) => B - ((v - min) / span) * 160;
  const n = result.rows.length;
  const x = (i: number) => L + 30 + (i * (W - L - 60)) / Math.max(1, n);
  const path = (vals: (number | null)[]) => {
    let d = "";
    vals.forEach((v, i) => {
      if (v === null) return;
      d += `${d ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
    });
    return d;
  };
  return (
    <div className="ex-stack" style={{ gap: 6 }}>
      <div className="ex-legend">
        <span className="ex-legend__item">
          <span className="ex-legend__sw ex-legend__sw--line" style={{ background: "var(--chart-1)" }} />
          {p.legend.selected}
        </span>
        <span className="ex-legend__item">
          <span className="ex-legend__sw ex-legend__sw--line" style={{ background: "var(--chart-other)" }} />
          {p.legend.others}
        </span>
        <span className="ex-legend__item">
          <span className="ex-legend__sw" style={{ background: "var(--danger-soft)" }} />
          {p.legend.negative}
        </span>
      </div>
      <div className="ex-chart-plot" data-masked={t.chart.masked}>
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxHeight: 260, display: "block", margin: "0 auto" }} role="img" aria-label={p.chartCaption}>
          {min < 0 ? <rect x={L} y={y(0)} width={W - L * 2} height={Math.max(0, B - y(0))} fill="var(--danger-soft)" /> : null}
          <line x1={L} x2={W - L} y1={y(0)} y2={y(0)} stroke="var(--chart-baseline)" />
          {series
            .filter((s) => s.s !== result.scenario)
            .map((s) => (
              <path key={s.s} d={path(s.values)} fill="none" stroke="var(--chart-other)" strokeWidth={1.5} />
            ))}
          <path d={path(series.find((s) => s.s === result.scenario)!.values)} fill="none" stroke="var(--chart-1)" strokeWidth={2.5} strokeDasharray="6 4" />
          <circle cx={x(0)} cy={y(result.start.amount)} r={5} fill="var(--chart-1)" />
          {["start", ...result.rows.map((r) => r.month)].map((m, i) => (
            <text key={m} className="ex-axis" x={x(i)} y={B + 18} textAnchor="middle">
              {m === "start" ? p.legend.start : shortMonth(m, locale)}
            </text>
          ))}
        </svg>
      </div>
    </div>
  );
}
