"use client";

/**
 * Statistiques › Budgets (design `SCREENS.budgets`): the three concepts,
 * KPIs, budgets with pace and projection, envelopes with their month-end
 * outcome and closing, cash to return to the account, goals (with the
 * legacy derived cash savings goal) and general savings — three indicators
 * shown side by side, never added together.
 */

import { ArrowLeftRight, CircleCheck, Gauge, PiggyBank, Settings, Target, Wallet } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

import type { IsoMonth } from "@/domain/dates";
import { shiftMonth } from "@/domain/dates";
import type { Resolution } from "@/domain/envelopes";
import { type Locale, formatDay, formatMoney, formatMonth } from "@/domain/format";
import type { budgetMonth } from "@/server/budgets";
import type { envelopeMonthView } from "@/server/envelopes";
import type { goalsView, savingsView } from "@/server/savings";

import { Button, Field, Segmented, Select, TextInput } from "../../../_ui/controls";
import { Alert, Badge, ConfirmDialog, EmptyState } from "../../../_ui/feedback";
import { usePlanningTexts } from "../../../_ui/planning-texts";
import { Amount, type FigureTexts, Percent, usePrivacy } from "../../../_ui/privacy";
import { Section } from "../../../_ui/Section";
import type { CommonTexts } from "../../../settings/_components/common";
import { Kpi } from "../../finances/_components/head";
import { MoneyInput, agorotOf, useRun } from "../../finances/_components/kit";
import { allocateSavingsAction, closeEnvelopesAction, markReturnedAction, unmarkReturnedAction } from "../actions";
import type { BudgetingTexts } from "./texts";
import { useAppRouter } from "../../../_ui/navigation";
import { MonthNav } from "../../../_ui/MonthNav";

type Budgets = Awaited<ReturnType<typeof budgetMonth>>;
type Envelopes = Awaited<ReturnType<typeof envelopeMonthView>>;
type Goals = Awaited<ReturnType<typeof goalsView>>;
type Savings = Awaited<ReturnType<typeof savingsView>>;

export interface BudgetsViewProps {
  month: IsoMonth;
  today: string;
  locale: Locale;
  budgets: Omit<Budgets, "lines"> & { lines: (Omit<Budgets["lines"][number], "ratio"> & { label: string; ratio: number | null })[] };
  envelopes: Envelopes;
  returns: { id: string; date: string; amount: number; envelope: string; merchant: string | null; method: string | null }[];
  returned: { id: string; returnedOn: string | null; amount: number; envelope: string; merchant: string | null }[];
  goals: Goals;
  savings: Savings;
  c: CommonTexts;
  fig: FigureTexts;
}

const STATE_TONE = { ok: "success", warn: "warning", over: "danger" } as const;

export function BudgetsView(p: BudgetsViewProps) {
  const t = usePlanningTexts().budgeting;
  const router = useAppRouter();
  const path = usePathname();
  const { month, today, locale, budgets, fig } = p;
  const current = month === today.slice(0, 7);
  const go = (m: IsoMonth) => router.push(`${path}?month=${m}`);
  const top = budgets.lines.filter((l) => !l.parentBudgetId);
  // REAL-023: under a budget + in a category without one + without category = the month's net expenses
  const decomposition =
    budgets.netExpense || budgets.unbudgetedSpent || budgets.uncategorizedSpent ? (
      <dl className="ov-dl bu-split" style={{ padding: "8px 16px", fontSize: 13 }} data-testid="budget-decomposition">
        <dt>{t.budgets.split.budgeted}</dt>
        <dd>
          <Amount value={budgets.totals.spent} t={fig} whole />
        </dd>
        <dt>{t.budgets.split.unbudgeted}</dt>
        <dd>
          <Amount value={budgets.unbudgetedSpent} t={fig} whole />
        </dd>
        <dt>
          {t.budgets.split.uncategorized}
          {budgets.uncategorizedSpent ? (
            <>
              {" · "}
              <Link href="/review">{t.budgets.split.categorize}</Link>
            </>
          ) : null}
        </dt>
        <dd>
          <Amount value={budgets.uncategorizedSpent} t={fig} whole />
        </dd>
        <dt>
          <b>{t.budgets.split.net}</b>
        </dt>
        <dd>
          <b>
            <Amount value={budgets.netExpense} t={fig} whole />
          </b>
        </dd>
      </dl>
    ) : null;
  const day = (d: string) => formatDay(d, locale, { today });
  return (
    <div className="ex-stack">
      <div className="ov-pagehead ex-page-head">
        <div className="ex-page-head__row">
          <h1 className="title-lg ex-page-head__title">{t.hub.title}</h1>
          <MonthNav
            label={formatMonth(month, locale)}
            labels={{ group: t.month.label, previous: t.month.prev, next: t.month.next, current: t.month.current }}
            onPrevious={() => go(shiftMonth(month, -1))}
            onNext={current ? null : () => go(shiftMonth(month, 1))}
            onCurrent={current ? null : () => go(today.slice(0, 7))}
            pending={router.pending}
          />
        </div>
      </div>
      <div className="bu-concepts" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
        {(
          [
            [Gauge, t.concepts.budgets, t.concepts.budgetsText],
            [Wallet, t.concepts.envelopes, t.concepts.envelopesText],
            [Target, t.concepts.goals, t.concepts.goalsText],
            [PiggyBank, t.concepts.savings, t.concepts.savingsText],
          ] as const
        ).map(([Icon, title, text]) => (
          <div className="bu-concept" key={title}>
            <Icon className="ex-ic" aria-hidden />
            <span>
              <b>{title}</b>
              {text}
            </span>
          </div>
        ))}
      </div>
      <div className="ov-kpis" style={{ ["--n" as string]: 5 }}>
        <Kpi label={t.kpis.budgeted} value={<Amount value={budgets.totals.budgeted} t={fig} whole />} meta={t.kpis.budgetedMeta(budgets.lines.length)} />
        <Kpi
          label={t.kpis.spent}
          value={<Amount value={budgets.totals.spent} t={fig} whole />}
          meta={budgets.totals.budgeted > 0 ? <Percent ratio={budgets.totals.spent / budgets.totals.budgeted} t={fig} /> : undefined}
        />
        <Kpi
          label={t.kpis.remaining}
          value={<Amount value={budgets.totals.remaining} t={fig} whole />}
          meta={budgets.daysLeft !== null ? t.kpis.remainingMeta(budgets.daysLeft) : t.kpis.closedMeta}
        />
        {budgets.complete ? (
          <Kpi label={t.kpis.result} value={<Amount value={budgets.totals.remaining} t={fig} whole sign="always" />} meta={t.kpis.resultMeta} />
        ) : (
          <Kpi
            label={t.kpis.projection}
            value={budgets.totals.projection === null ? <span className="ex-amt ex-amt--unknown">{t.kpis.projectionUnknown}</span> : <Amount value={budgets.totals.projection} t={fig} whole estimated />}
            meta={t.kpis.projectionMeta}
          />
        )}
        <Kpi label={t.kpis.over} value={budgets.totals.over} meta={t.kpis.overMeta} />
      </div>

      <Section id="bud:budgets" title={t.budgets.title} icon={Gauge} summary={t.budgets.summary(budgets.lines.length, budgets.totals.over)} flush>
        {budgets.lines.length === 0 ? (
          <EmptyState
            icon={<Gauge className="ex-ic ex-ic--lg" />}
            title={t.budgets.empty}
            actions={
              <Link href="/settings/budgets" className="ex-btn ex-btn--primary">
                {t.budgets.emptyAction}
              </Link>
            }
          />
        ) : (
          <>
            <div className="ov-tablewrap">
              <table className="ex-table bu-table">
                <thead>
                  <tr>
                    <th>{t.budgets.cols.budget}</th>
                    <th>{t.budgets.cols.use}</th>
                    <th className="ex-num">{t.budgets.cols.spent}</th>
                    <th className="ex-num">{t.budgets.cols.remaining}</th>
                    <th className="ex-num v1-desktop-only">{t.budgets.cols.perDay}</th>
                    <th className="ex-num">{t.budgets.cols.projection}</th>
                    <th className="v1-desktop-only">{t.budgets.cols.history}</th>
                    <th>{t.budgets.cols.state}</th>
                  </tr>
                </thead>
                <tbody>
                  {[...top, ...budgets.lines.filter((l) => l.parentBudgetId && !top.some((x) => x.budgetId === l.parentBudgetId))].flatMap((l) => [l, ...budgets.lines.filter((x) => x.parentBudgetId === l.budgetId)]).map((l) => {
                    const pct = l.ratio ?? 0;
                    const over = l.spent > l.amount;
                    const fill = over ? (l.amount / l.spent) * 100 : Math.min(100, pct * 100);
                    const proj = l.projection;
                    return (
                      <tr key={l.budgetId} className={l.parentBudgetId ? "bu-sub" : "bu-row"} data-testid="budget-line">
                        <td style={{ paddingInlineStart: l.parentBudgetId ? 32 : undefined }}>
                          <b style={{ fontWeight: l.parentBudgetId ? 400 : 500 }}>{l.label}</b>{" "}
                          <span className="ex-badge" style={{ height: 18 }}>
                            {t.budgets.paces[l.pace]}
                          </span>
                          {l.childrenOverParent ? <div className="st-meta" style={{ color: "var(--warning)" }}>{t.budgets.childrenOver}</div> : null}
                        </td>
                        <td style={{ minWidth: 150 }}>
                          <div className={`ex-progress ${over ? "ex-progress--over" : l.state === "warn" ? "ex-progress--warn" : ""}`} aria-hidden>
                            <div className="ex-progress__track">
                              <span className="ex-progress__fill" style={{ width: `${fill}%` }} />
                              {over ? <span className="ex-progress__over" style={{ width: `${100 - fill}%` }} /> : null}
                              {proj.method === "linear" && proj.paceRatio !== null ? <span className="ex-progress__pace" style={{ insetInlineStart: `${proj.paceRatio * 100}%` }} title={t.budgets.paceMarker(`${Math.round(proj.paceRatio * 100)} %`)} /> : null}
                            </div>
                          </div>
                        </td>
                        <td className="ex-num">
                          <Amount value={l.spent} t={fig} whole /> <span className="ex-subtle">/ <Amount value={l.amount} t={fig} whole /></span>
                        </td>
                        <td className="ex-num">
                          <Amount value={l.remaining} t={fig} whole className={l.remaining < 0 ? "ex-amt--neg" : ""} />
                        </td>
                        <td className="ex-num v1-desktop-only">{proj.perDay !== null && l.remaining > 0 ? <Amount value={proj.perDay} t={fig} whole /> : "—"}</td>
                        <td className="ex-num">
                          {proj.value === null ? (
                            <span className="ex-amt ex-amt--unknown" title={proj.reason ? t.budgets.reasons[proj.reason] : undefined}>
                              {proj.method === "final" ? "—" : t.budgets.insufficient}
                            </span>
                          ) : (
                            <Amount value={proj.value} t={fig} whole estimated={proj.estimated} />
                          )}
                          <div>
                            <span className={`ex-method ex-method--${proj.method === "final" ? "none" : proj.method}`} title={t.budgets.methods[proj.method].text}>
                              {t.budgets.methods[proj.method].label}
                            </span>
                          </div>
                        </td>
                        <td className="v1-desktop-only">
                          {l.history.map((h) => (
                            <span key={h.month} className={`bu-h ${h.ratio !== null && h.ratio > 1 ? "bu-h--over" : ""}`} title={formatMonth(h.month, locale)}>
                              {h.ratio === null ? "—" : <Percent ratio={h.ratio} t={fig} />}
                            </span>
                          ))}
                        </td>
                        <td>
                          <Badge tone={STATE_TONE[l.state]}>{t.budgets.states[l.state]}</Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {decomposition}
            <div className="bu-methods" style={{ padding: "8px 16px 12px" }}>
              {(["linear", "scheduled", "irregular", "none"] as const).map((k) => (
                <div key={k}>
                  <span className={`ex-method ex-method--${k}`}>{t.budgets.methods[k].label}</span>
                  <span>{t.budgets.methods[k].text}</span>
                </div>
              ))}
            </div>
            <div className="ex-row" style={{ padding: "0 16px 12px", gap: 8 }}>
              <Link href="/settings/budgets" className="ex-btn ex-btn--secondary ex-btn--sm">
                <Settings className="ex-ic ex-ic--sm" aria-hidden />
                {t.budgets.edit}
              </Link>
              <span className="ex-subtle" style={{ fontSize: 12 }}>
                {t.budgets.explain}
              </span>
            </div>
          </>
        )}
      </Section>

      <EnvelopesSection {...p} t={t} />
      <ReturnsSection {...p} t={t} day={day} />
      <GoalsSection {...p} t={t} />
      <SavingsSection {...p} t={t} />
    </div>
  );
}

function EnvelopesSection({ envelopes, month, locale, fig, c, t }: BudgetsViewProps & { t: BudgetingTexts }) {
  const [closing, setClosing] = useState(false);
  const e = envelopes;
  const monthName = formatMonth(month, locale);
  return (
    <Section id="bud:envelopes" title={t.envelopes.title} icon={Wallet} summary={t.envelopes.summary(e.envelopes.length)} count={e.envelopes.length + e.history.length || undefined} flush>
      {/* REAL-024: envelopes that did not exist yet this month, but that operations of the month were filed under */}
      {e.history.length ? (
        <div style={{ padding: 16 }} className="ex-stack" data-testid="envelope-history">
          <Alert severity="info" title={t.envelopes.historyTitle(monthName)}>
            {t.envelopes.historyNote}
          </Alert>
          <div className="ov-list">
            {e.history.map((h) => (
              <div className="ov-li" key={h.id}>
                <Wallet className="ex-ic ex-ic--sm" aria-hidden />
                <span className="ov-li__main">
                  <span className="ov-li__t">{h.name}</span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    {t.envelopes.historyFrom(formatMonth(h.firstMonth, locale))}
                  </span>
                </span>
                <span className="ex-stack" style={{ gap: 0, alignItems: "flex-end" }}>
                  <span>
                    <span className="ex-subtle" style={{ fontSize: 12 }}>{t.envelopes.spent} </span>
                    <Amount value={h.spent} t={fig} />
                  </span>
                  {h.toReturn ? (
                    <span>
                      <span className="ex-subtle" style={{ fontSize: 12 }}>{t.envelopes.toReturn} </span>
                      <Amount value={h.toReturn} t={fig} />
                    </span>
                  ) : null}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {e.envelopes.length === 0 && e.history.length ? null : e.envelopes.length === 0 ? (
        <EmptyState
          icon={<Wallet className="ex-ic ex-ic--lg" />}
          title={t.envelopes.empty}
          actions={
            <Link href="/settings/envelopes" className="ex-btn ex-btn--primary">
              {t.envelopes.emptyAction}
            </Link>
          }
        />
      ) : (
        <div style={{ padding: 16 }} className="ex-stack">
          {e.closed ? (
            <Alert severity={e.closed.stale ? "warning" : "success"} title={t.envelopes.closed(e.closed.revision, e.closed.at.slice(0, 10))}>
              {e.closed.stale ? `${t.envelopes.stale} ${e.closed.drift.map((d) => d.fields.map((f) => t.envelopes.staleFields[f] ?? f).join(", ")).join(" · ")}` : null}
            </Alert>
          ) : null}
          <div className="bu-envs">
            {e.envelopes.map((x) => {
              const shown = x.closed ?? x.preview;
              // REAL-019: no bar without an amount to compare with — an allocation not set is not a full envelope
              const pct = x.available > 0 ? Math.min(100, (x.spent / x.available) * 100) : x.spent > 0 ? 100 : 0;
              return (
                <div className="bu-env" key={x.id} data-testid="envelope">
                  <div className="ex-row">
                    <span className="ex-txn__icon" style={{ width: 32, height: 32 }}>
                      <Wallet className="ex-ic ex-ic--sm" aria-hidden />
                    </span>
                    <b style={{ flex: 1 }}>{x.name}</b>
                    {x.toReturn ? (
                      <Badge tone="info" icon={<ArrowLeftRight className="ex-ic ex-ic--sm" aria-hidden />}>
                        <Amount value={x.toReturn} t={fig} /> {t.returns.title.toLowerCase()}
                      </Badge>
                    ) : null}
                  </div>
                  {x.unset ? (
                    <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }} data-testid="envelope-unset">
                      <Badge tone="warning">{t.envelopes.unset}</Badge>
                      <Link className="ex-btn ex-btn--link" href="/settings/envelopes">
                        {t.envelopes.setAllocation}
                      </Link>
                    </div>
                  ) : (
                    <div className={`ex-progress ${x.rest < 0 ? "ex-progress--over" : ""}`} aria-hidden>
                      <div className="ex-progress__track">
                        <span className="ex-progress__fill" style={{ width: `${pct}%`, background: "var(--chart-3)" }} />
                      </div>
                    </div>
                  )}
                  <dl className="ov-dl">
                    <dt>{t.envelopes.allocation}</dt>
                    <dd>{x.unset ? <span className="ex-amt ex-amt--unknown" title={x.reason ?? undefined}>{t.envelopes.unsetAmount}</span> : <Amount value={x.allocation} t={fig} />}</dd>
                    <dt>{t.envelopes.carriedIn}</dt>
                    <dd>{x.carryPending ? <span className="ex-amt ex-amt--unknown">{t.envelopes.notClosed}</span> : x.carriedIn ? <Amount value={x.carriedIn} t={fig} sign="always" /> : "—"}</dd>
                    <dt>{t.envelopes.spent}</dt>
                    <dd>
                      <Amount value={x.spent} t={fig} />
                    </dd>
                    <dt>
                      <b>{t.envelopes.available}</b>
                    </dt>
                    <dd>
                      <b>{x.unset ? <Amount value={null} t={fig} /> : <Amount value={x.rest} t={fig} className={x.rest < 0 ? "ex-amt--neg" : ""} />}</b>
                    </dd>
                    <dt>{t.envelopes.toReturn}</dt>
                    <dd>{x.toReturn ? <Amount value={x.toReturn} t={fig} /> : "—"}</dd>
                    <dt>{t.envelopes.atClosing}</dt>
                    <dd>
                      {shown.overspent
                        ? `${t.envelopes.overspent} · ${t.envelopes.deficit[x.deficit]}`
                        : shown.toSavings
                          ? t.envelopes.toSavings
                          : shown.carryOut > 0
                            ? t.envelopes.carry
                            : shown.released
                              ? t.envelopes.released
                              : "—"}{" "}
                      {shown.overspent || shown.toSavings || shown.carryOut || shown.released ? (
                        <Amount value={shown.overspent ? -shown.overspent : shown.toSavings || shown.carryOut || shown.released} t={fig} estimated={!x.closed} />
                      ) : null}
                    </dd>
                  </dl>
                  {x.unset && x.reason ? (
                    <div className="ex-subtle" style={{ fontSize: 12 }}>
                      <bdi dir="auto">{x.reason}</bdi>
                    </div>
                  ) : null}
                  <div className="ex-subtle" style={{ fontSize: 12 }}>
                    {t.envelopes.surplus[x.surplus]}
                    {x.surplus === "savings" ? ` (${t.envelopes.defaultTag})` : ""} · {t.envelopes.deficit[x.deficit]}
                    {x.deficit === "record_only" ? ` (${t.envelopes.defaultTag})` : ""}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="ex-subtle" style={{ fontSize: 12 }}>
            {t.envelopes.virtual}
          </div>
          {e.closable ? (
            <div>
              <Button variant={e.closed ? "secondary" : "primary"} size="sm" onClick={() => setClosing(true)}>
                {e.closed ? t.envelopes.reclose(monthName) : t.envelopes.close(monthName)}
              </Button>
            </div>
          ) : null}
        </div>
      )}
      {closing ? <CloseDialog envelopes={e} monthName={monthName} onClose={() => setClosing(false)} t={t} c={c} fig={fig} locale={locale} /> : null}
    </Section>
  );
}

function CloseDialog({ envelopes: e, monthName, onClose, t, c, fig, locale }: { envelopes: Envelopes; monthName: string; onClose: () => void; t: BudgetingTexts; c: CommonTexts; fig: FigureTexts; locale: Locale }) {
  const k = t.envelopes.closeDialog;
  const { level } = usePrivacy();
  const [res, setRes] = useState<Record<string, Resolution>>({});
  const [result, setResult] = useState<string | null>(null);
  const { run, error } = useRun(c);
  const missing = e.preview.needsResolution.filter((n) => !res[n.envelopeId]);
  const delta = e.preview.savingsDelta;
  return (
    <ConfirmDialog
      isOpen
      onClose={onClose}
      title={k.title(monthName)}
      confirmLabel={k.confirm}
      cancelLabel={c.cancel}
      confirmDisabled={missing.length > 0}
      error={error}
      description={<span className="ex-subtle">{k.text}</span>}
      onConfirm={async () => {
        await run(
          () => closeEnvelopesAction(e.month, res),
          k.done,
          (r) => {
            if (!r.changed) setResult(k.unchanged);
            else if (r.toRevalidate.length) setResult(k.revalidate(r.toRevalidate.map((m) => formatMonth(m, locale)).join(", ")));
            else onClose();
          },
        );
      }}
      impact={[
        ...e.preview.rows.map((r) => {
          const name = e.envelopes.find((x) => x.id === r.envelopeId)?.name ?? "—";
          const note = r.overspent
            ? `${t.envelopes.overspent} · ${r.deducted ? t.envelopes.deducted : r.carryOut < 0 ? t.envelopes.carry : t.envelopes.recorded}`
            : r.toSavings
              ? t.envelopes.toSavings
              : r.carryOut
                ? t.envelopes.carry
                : r.released
                  ? t.envelopes.released
                  : "—";
          return { label: name, note: <b>{note} <Amount value={r.overspent ? -r.overspent : r.toSavings || r.carryOut || r.released} t={fig} /></b> };
        }),
        { label: k.savingsBefore, note: <b><Amount value={e.savingsAvailable} t={fig} /></b> },
        { label: k.savingsAfter, note: <b><Amount value={e.savingsAvailable + delta} t={fig} /> ({<Amount value={delta} t={fig} sign="always" />})</b> },
      ]}
    >
      {e.preview.needsResolution.map((n) => (
        <Field key={n.envelopeId} label={k.resolution(e.envelopes.find((x) => x.id === n.envelopeId)?.name ?? "—")} help={k.resolutionText(level === "visible" ? formatMoney(n.deficit, locale) : fig.masked, level === "visible" ? formatMoney(n.available, locale) : fig.masked)}>
          <Select
            value={res[n.envelopeId] ?? ""}
            onChange={(v) => setRes({ ...res, [n.envelopeId]: v as Resolution })}
            aria-label={k.resolution("")}
            options={[{ key: "", label: "—" }, ...(["deduct_available", "carry_deficit", "record_only"] as const).map((r) => ({ key: r, label: k.resolutions[r] }))]}
          />
        </Field>
      ))}
      {result ? <Alert severity="info">{result}</Alert> : null}
    </ConfirmDialog>
  );
}

function ReturnsSection({ returns, returned, fig, c, today, t, day }: BudgetsViewProps & { t: BudgetingTexts; day: (d: string) => string }) {
  const { run, pending } = useRun(c);
  const [confirmAll, setConfirmAll] = useState(false);
  const total = returns.reduce((s, r) => s + r.amount, 0);
  // REAL-020: what is still owed to the account — in total, in number, and envelope by envelope
  const byEnvelope = [...new Set(returns.map((r) => r.envelope))].map((name) => ({ name, count: returns.filter((r) => r.envelope === name).length, amount: returns.filter((r) => r.envelope === name).reduce((s, r) => s + r.amount, 0) }));
  return (
    <Section id="bud:returns" title={t.returns.title} icon={ArrowLeftRight} count={returns.length || undefined} summary={returns.length ? <Amount value={total} t={fig} /> : t.returns.summary(0)} flush defaultClosed={returns.length === 0}>
      <div className="ex-subtle" style={{ fontSize: 12, padding: "12px 16px 4px" }}>
        {t.returns.text}
      </div>
      {returns.length === 0 ? (
        <div className="ex-subtle" style={{ padding: "8px 16px 16px" }}>
          {t.returns.empty}
        </div>
      ) : (
        <>
          <div className="cm-kpis" style={{ padding: "8px 16px" }} data-testid="returns-summary">
            <Kpi label={t.returns.remaining} value={<Amount value={total} t={fig} />} meta={t.returns.pendingCount(returns.length)} />
            {byEnvelope.map((e) => (
              <Kpi key={e.name} label={e.name} value={<Amount value={e.amount} t={fig} />} meta={t.returns.pendingCount(e.count)} />
            ))}
          </div>
          <div className="ex-toolbar" style={{ paddingBlock: 4 }}>
            <span className="title-sm" style={{ flex: 1 }}>
              {t.returns.outstanding(returns.length)}
            </span>
            <Button variant="secondary" disabled={pending} onClick={() => setConfirmAll(true)}>
              {t.returns.markAll(returns.length)}
            </Button>
          </div>
          {returns.map((r) => (
            <div className="ov-li" key={r.id} data-testid="to-return">
              <ArrowLeftRight className="ex-ic ex-ic--sm" aria-hidden />
              <span className="ov-li__main">
                <span className="ov-li__t" dir="auto">
                  {r.merchant ?? r.envelope}
                </span>
                <span className="ex-subtle" style={{ fontSize: 12 }}>
                  {day(r.date)} · {r.envelope}
                </span>
              </span>
              <Amount value={r.amount} t={fig} />
              <Button variant="ghost" size="sm" disabled={pending} onClick={() => void run(() => markReturnedAction([r.id], today), t.returns.done(1))}>
                {t.returns.markOne}
              </Button>
            </div>
          ))}
        </>
      )}
      {returned.length ? (
        <>
          <div className="ex-toolbar" style={{ paddingBlock: "12px 4px" }}>
            <span className="title-sm" style={{ flex: 1 }}>
              {t.returns.recent} <Badge tone="success">{returned.length}</Badge>
            </span>
          </div>
          {returned.map((r) => (
            <div className="ov-li" key={r.id} data-testid="returned">
              <CircleCheck className="ex-ic ex-ic--sm" aria-hidden />
              <span className="ov-li__main">
                <span className="ov-li__t" dir="auto">
                  {r.merchant ?? r.envelope}
                </span>
                <span className="ex-subtle" style={{ fontSize: 12 }}>
                  {t.returns.returnedOn(r.returnedOn ? day(r.returnedOn) : "—")} · {r.envelope}
                </span>
              </span>
              <Amount value={r.amount} t={fig} />
              <Button variant="ghost" size="sm" disabled={pending} onClick={() => void run(() => unmarkReturnedAction(r.id), t.returns.undone)}>
                {t.returns.undo}
              </Button>
            </div>
          ))}
        </>
      ) : null}
      <ConfirmDialog
        isOpen={confirmAll}
        onClose={() => setConfirmAll(false)}
        title={t.returns.markAll(returns.length)}
        description={t.returns.confirmAll(returns.length)}
        confirmLabel={t.returns.markAll(returns.length)}
        cancelLabel={c.cancel}
        onConfirm={() => {
          setConfirmAll(false);
          void run(() => markReturnedAction(returns.map((r) => r.id), today), t.returns.done(returns.length));
        }}
      />
    </Section>
  );
}

function GoalsSection({ goals, fig, locale, today, t }: BudgetsViewProps & { t: BudgetingTexts }) {
  const list = goals.goals.filter((g) => !g.archived);
  const cg = goals.cashSavingsGoal;
  return (
    <Section id="bud:goals" title={t.goals.title} icon={Target} summary={t.goals.summary(list.length)} flush>
      <div style={{ padding: 16 }} className="ex-stack">
        {list.length === 0 && !cg ? (
          <span className="ex-subtle">{t.goals.empty}</span>
        ) : (
          <div className="bu-goals">
            {list.map((g) => {
              const progress = "progress" in g ? g.progress : null;
              const ratio = "ratio" in g ? g.ratio : progress ? (g.amount ? Math.min(1, progress.spent / g.amount) : null) : null;
              return (
                <div className="bu-goal" key={g.id} data-testid="goal">
                  <div className="ex-row">
                    <span className="ex-txn__icon" style={{ width: 32, height: 32 }}>
                      <Target className="ex-ic ex-ic--sm" aria-hidden />
                    </span>
                    <span style={{ flex: 1, textAlign: "start" }}>
                      <b style={{ fontWeight: 500 }}>{g.name}</b>
                      <span className="ex-menu__sub">
                        {t.goals.kinds[g.kind]}
                        {g.kind === "spending" ? ` · ${g.scope === "method" && g.method ? t.goals.scopes.method(t.goals.methods[g.method]) : t.goals.scopes.total}` : ""}
                        {g.targetDate ? ` · ${t.goals.by(formatDay(g.targetDate, locale, { today, year: true }))}` : ""}
                      </span>
                    </span>
                    {progress ? <Badge tone={STATE_TONE[progress.state]}>{t.goals.states[progress.state]}</Badge> : null}
                  </div>
                  {g.kind === "other" ? <div className="ex-subtle">{g.note}</div> : null}
                  {g.kind === "spending" ? (
                    g.amount === null ? (
                      <div className="ex-subtle">{t.goals.noCap}</div>
                    ) : (
                      <dl className="ov-dl">
                        <dt>{t.goals.monthCap}</dt>
                        <dd>
                          <Amount value={g.amount} t={fig} />
                        </dd>
                        <dt>{t.goals.remaining}</dt>
                        <dd>
                          <Amount value={progress!.remaining} t={fig} className={progress!.remaining < 0 ? "ex-amt--neg" : ""} />
                        </dd>
                        {progress!.perDay !== null ? (
                          <>
                            <dt>{t.goals.perDay}</dt>
                            <dd>
                              <Amount value={progress!.perDay} t={fig} />
                            </dd>
                          </>
                        ) : null}
                        {progress!.projection !== null ? (
                          <>
                            <dt>{t.goals.projection}</dt>
                            <dd>
                              <Amount value={progress!.projection} t={fig} estimated />
                            </dd>
                          </>
                        ) : null}
                      </dl>
                    )
                  ) : null}
                  {g.kind === "savings" || g.kind === "debt" ? (
                    <div className="ex-subtle" style={{ fontSize: 12 }}>
                      {g.targetAmount !== null ? (
                        <>
                          {t.goals.targetOf("")} <Amount value={g.targetAmount} t={fig} />
                        </>
                      ) : null}
                    </div>
                  ) : null}
                  {ratio !== null && g.kind !== "other" ? (
                    <div className="ex-progress">
                      <div className="ex-progress__track">
                        <span className="ex-progress__fill" style={{ width: `${Math.min(100, ratio * 100)}%`, background: "var(--chart-6)" }} />
                      </div>
                      <div className="ex-progress__meta">
                        <span />
                        <Percent ratio={ratio} t={fig} />
                      </div>
                    </div>
                  ) : g.kind === "savings" || g.kind === "debt" ? (
                    <div className="ex-subtle" style={{ fontSize: 12 }}>
                      {t.goals.unknownProgress}
                    </div>
                  ) : null}
                </div>
              );
            })}
            {cg ? (
              <div className="bu-goal" data-testid="cash-savings-goal">
                <div className="ex-row">
                  <span className="ex-txn__icon" style={{ width: 32, height: 32 }}>
                    <PiggyBank className="ex-ic ex-ic--sm" aria-hidden />
                  </span>
                  <b style={{ flex: 1, fontWeight: 500 }}>{t.goals.cash.title}</b>
                </div>
                <span className="ex-subtle" style={{ fontSize: 12 }}>
                  {t.goals.cash.text}
                </span>
                <span className="ex-subtle" style={{ fontSize: 12 }} data-testid="cash-savings-note">
                  {t.goals.cash.reliability}
                </span>
                <dl className="ov-dl">
                  <dt>{t.goals.cash.cashGoal}</dt>
                  <dd>
                    <Amount value={cg.cash} t={fig} />
                  </dd>
                  <dt>{t.goals.cash.planned}</dt>
                  <dd>
                    <Amount value={cg.planned} t={fig} />
                  </dd>
                  <dt>{t.goals.cash.target}</dt>
                  <dd>
                    <b>
                      <Amount value={cg.target} t={fig} />
                    </b>
                  </dd>
                  <dt>{t.goals.cash.saved}</dt>
                  <dd>
                    <Amount value={cg.saved} t={fig} estimated className={cg.saved < 0 ? "ex-amt--neg" : ""} />
                  </dd>
                  <dt>{t.goals.cash.toReturn}</dt>
                  <dd>
                    <Amount value={cg.toReturn} t={fig} />
                  </dd>
                </dl>
              </div>
            ) : null}
          </div>
        )}
        <div className="ex-subtle" style={{ fontSize: 12 }}>
          {t.goals.note}{" "}
          <Link href="/settings/goals" className="ex-btn ex-btn--link" style={{ fontSize: 12 }}>
            {t.crumbs.settings}
          </Link>
        </div>
      </div>
    </Section>
  );
}

function SavingsSection({ savings, fig, month, locale, c, t }: BudgetsViewProps & { t: BudgetingTexts }) {
  const s = savings.indicators;
  const [open, setOpen] = useState(false);
  return (
    <Section id="bud:savings" title={t.savings.title} icon={PiggyBank} summary={<Amount value={savings.allocated} t={fig} none={t.savings.none} />} flush>
      <div style={{ padding: 16 }} className="ex-stack">
        <div className="cm-kpis" data-testid="savings-indicators">
          <Kpi label={t.savings.potential} value={<Amount value={s.potential} t={fig} className={s.potential < 0 ? "ex-amt--neg" : ""} />} meta={t.savings.potentialMeta} />
          <Kpi label={t.savings.allocated} value={<Amount value={savings.allocated} t={fig} none={t.savings.none} />} meta={savings.allocated === null ? t.savings.noneMeta : t.savings.allocatedMeta} />
          <Kpi
            label={t.savings.actual}
            value={s.actual === null ? <span className="ex-amt ex-amt--unknown">{t.savings.actualUnknown}</span> : <Amount value={s.actual} t={fig} />}
            meta={savings.accountsWithoutDeclaration ? t.savings.actualMissing(savings.accountsWithoutDeclaration) : t.savings.actualMeta}
          />
        </div>
        <Alert severity="info">{t.savings.notAdded}</Alert>
        <div className="ov-tablewrap">
          <table className="ex-table cm-table">
            <thead>
              <tr>
                <th>{t.savings.cols.month}</th>
                <th className="ex-num">{t.savings.cols.envelopes}</th>
                <th className="ex-num">{t.savings.cols.manual}</th>
                <th className="ex-num">{t.savings.cols.balance}</th>
              </tr>
            </thead>
            <tbody>
              {savings.history
                .filter((h) => h.envelopes || h.manual || h.month === month)
                .map((h) => (
                  <tr key={h.month}>
                    <td>
                      {formatMonth(h.month, locale)} {h.stale ? <Badge tone="warning">{t.savings.stale}</Badge> : null}
                    </td>
                    <td className="ex-num">{h.envelopes ? <Amount value={h.envelopes} t={fig} sign="always" /> : "—"}</td>
                    <td className="ex-num">{h.manual ? <Amount value={h.manual} t={fig} sign="always" /> : "—"}</td>
                    <td className="ex-num">
                      <Amount value={h.balance} t={fig} />
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        <div>
          <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
            {t.savings.allocate}
          </Button>
        </div>
      </div>
      {open ? <SavingsDialog month={month} onClose={() => setOpen(false)} t={t} c={c} /> : null}
    </Section>
  );
}

function SavingsDialog({ month, onClose, t, c }: { month: IsoMonth; onClose: () => void; t: BudgetingTexts; c: CommonTexts }) {
  const k = t.savings.dialog;
  const [dir, setDir] = useState<"allocate" | "release">("allocate");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const { run, error } = useRun(c);
  const v = agorotOf(amount);
  return (
    <ConfirmDialog
      isOpen
      onClose={onClose}
      title={k.title}
      confirmLabel={dir === "allocate" ? k.allocate : k.release}
      cancelLabel={c.cancel}
      error={error}
      onConfirm={async () => {
        setTried(true);
        if (!v) return;
        if (await run(() => allocateSavingsAction(month, dir === "allocate" ? v : -v, reason), k.done)) onClose();
      }}
      description={<span className="ex-subtle">{k.virtual}</span>}
    >
      <Segmented
        value={dir}
        onChange={setDir}
        options={[
          { value: "allocate", label: k.allocate },
          { value: "release", label: k.release },
        ]}
        aria-label={k.direction}
      />
      <Field label={k.amount} error={tried && !v ? t.settings.budgets.editor.invalid : null}>
        <MoneyInput value={amount} onChange={setAmount} label={k.amount} invalid={tried && !v} autoFocus />
      </Field>
      <Field label={k.reason} optional={c.optional}>
        <TextInput value={reason} onChange={setReason} maxLength={300} />
      </Field>
    </ConfirmDialog>
  );
}
