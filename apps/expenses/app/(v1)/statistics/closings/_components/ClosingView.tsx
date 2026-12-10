"use client";

/**
 * One month's closing (design FPAGES.closing, spec §34): the 18 steps with
 * their states and direct links, blocking inconsistencies vs warnings to
 * acknowledge, the reviews, the envelope allocations, the summary that will
 * be frozen, the confirmation (with its impact), then the report and the
 * email. Closed: the frozen summary, reports, versions; changed after
 * closing: what changed and the revalidation.
 */

import { Check, ChevronLeft, ChevronRight, CircleCheck, Clock, Download, FileText, Lock, Mail, OctagonAlert, PiggyBank, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { commitmentLabel } from "@/domain/commitments";
import { type Step, type StepKey, type StepState, closedAs, statementScope } from "@/domain/closing";
import type { ClosingSnapshot, Named } from "@/domain/closing-snapshot";
import { formatDay, formatMonth, formatPercent } from "@/domain/format";
import type { closingView } from "@/server/closing";
import type { MonthReviewView } from "@/server/month-review";

import { useClosingTexts } from "../../../_ui/closing-texts";
import { Button, Field, Select, TextInput } from "../../../_ui/controls";
import { Alert, Badge, ConfirmDialog, EmptyState } from "../../../_ui/feedback";
import { Amount, type FigureTexts, usePrivacy } from "../../../_ui/privacy";
import { Section } from "../../../_ui/Section";
import type { CommonTexts } from "../../../settings/_components/common";
import { useRun } from "../../finances/_components/kit";
import {
  acknowledgeWarningAction,
  beginRevalidationAction,
  confirmClosingAction,
  markReviewedAction,
  setClosingNotesAction,
  setDeficitResolutionAction,
  startClosingAction,
  withdrawAcknowledgementAction,
} from "../actions";
import { ScrollRow } from "@repo/ui/scroll-row";

import { PageHeader } from "../../../_ui/PageHeader";
import { useShellTexts } from "../../../_ui/Shell";
import { StateBadge } from "./ClosingsList";
import { HistoryReview, ReviewBadge } from "./HistoryReview";
import { useDueJobs, useJobs } from "./jobs";
import type { ClosingTexts } from "./texts";

export type ClosingViewData = Awaited<ReturnType<typeof closingView>>;

const STATE_TONE: Record<StepState, "neutral" | "success" | "danger" | "warning" | "info" | "outline"> = {
  done: "success",
  auto: "success",
  block: "danger",
  warn: "warning",
  ack: "neutral",
  todo: "info",
  opt: "outline",
  after: "outline",
  off: "outline",
  failed: "danger",
};
const DONE: readonly StepState[] = ["done", "auto", "ack"];
/** The approved workflow's three groups: steps 1–15 prepare, 16 confirms, 17–18 follow the closing. */
const STEP_GROUPS = [
  { key: "preparation", from: 0, to: 15 },
  { key: "confirmation", from: 15, to: 16 },
  { key: "after", from: 16, to: 18 },
] as const;

/** Runs the owner's due jobs (report PDF, email) in the background, then refreshes the screen. */
export { useJobs } from "./jobs";

export function namedLabel(n: Named, names: Record<string, string>, t: ClosingTexts): string {
  if (n.name) return n.name;
  if (n.key === "#none") return "—";
  if (n.key === "#reimbursement") return t.revalidate.figures.reimbursements!;
  return (n.key && names[n.key]) || "—";
}

export function SummaryTable({ s, fig, names }: { s: ClosingSnapshot; fig: FigureTexts; names: Record<string, string> }) {
  const t = useClosingTexts();
  const r = t.body.summaryRows;
  const row = (label: string, v: number | null, strong = false, key?: string) => (
    <tr key={key ?? label}>
      <td>{strong ? <b>{label}</b> : label}</td>
      <td className="ex-num">{strong ? <b><Amount value={v} t={fig} /></b> : <Amount value={v} t={fig} />}</td>
    </tr>
  );
  return (
    <div className="ov-tablewrap">
      <table className="ex-table cm-table" data-testid="closing-summary">
        <tbody>
          {row(r.income, s.figures.income)}
          {row(r.gross, s.figures.gross)}
          {row(r.refunds, s.figures.refunds)}
          {row(r.net, s.figures.net, true)}
          {s.categories.map((c) => row(`\u00a0\u00a0${namedLabel(c, names, t)}`, c.amount, false, c.id))}
          {row(r.potential, s.figures.potentialSavings)}
          {row(r.principal, s.figures.principal)}
          {row(r.interestFees, s.figures.interest + s.figures.fees)}
          {row(r.netFlow, s.figures.netFlow)}
          {s.figures.budgetBalance !== null ? row(r.budgetBalance, s.figures.budgetBalance) : null}
        </tbody>
      </table>
    </div>
  );
}

export function ClosingView({
  v,
  c,
  names,
  recipient,
  pendingJobs = 0,
  review = null,
}: {
  v: ClosingViewData;
  c: CommonTexts;
  names: Record<string, string>;
  recipient: { address: string; verified: boolean } | null;
  pendingJobs?: number;
  review?: MonthReviewView | null;
}) {
  const t = useClosingTexts();
  const { locale } = usePrivacy();
  const jobs = useJobs();
  useDueJobs(pendingJobs);
  const fig = c.figures;
  const { run, pending, error } = useRun(c);
  const monthLabel = formatMonth(v.month, locale);
  const day = (iso: string) => formatDay(iso.slice(0, 10), locale, { today: v.today });

  // a confirmed revision whose report is not ready yet: ask the queue once (it may have been interrupted)
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    if (v.reports.some((r) => r.status === "queued")) {
      asked.current = true;
      jobs();
    }
  }, [v.reports, jobs]);

  const head = (
    <PageHeader
      crumbs={<Link href="/statistics/closings">{t.page.crumb}</Link>}
      title={review ? t.historyReview.pageTitle(monthLabel) : t.page.title(monthLabel)}
      badges={review ? <ReviewBadge state={review.state} /> : <StateBadge kind={v.facts.closable.ok || v.row ? v.kind : "not-closable"} as={v.closedAs} />}
      description={!v.facts.closable.ok ? t.notClosable[v.facts.closable.reason] : v.row?.closedAt && v.kind !== "progress" ? t.page.subClosed(day(v.row.closedAt)) : v.row ? t.page.subProgress(day(v.row.startedAt)) : t.page.startHelp}
    />
  );

  if (review) {
    return (
      <div className="ex-stack">
        {head}
        <HistoryReview r={review} c={c} today={v.today} />
      </div>
    );
  }
  if (!v.facts.closable.ok) {
    return (
      <div className="ex-stack">
        {head}
        <div className="ex-card">
          <EmptyState icon={<Clock className="ex-ic" aria-hidden />} title={t.notClosable[v.facts.closable.reason]} actions={<Link className="ex-btn ex-btn--secondary" href="/transactions/imports">{t.body.imports}</Link>}>
            {t.page.subOpen}
          </EmptyState>
        </div>
      </div>
    );
  }
  if (v.kind === "closed" || v.kind === "closed_lim") return <ClosedView v={v} head={head} fig={fig} names={names} c={c} />;
  if (v.kind === "revalidate") return <RevalidateView v={v} head={head} fig={fig} names={names} c={c} />;
  return (
    <div className="ex-stack">
      {head}
      {!v.row ? (
        <Alert severity="info" title={t.page.start} actions={<Button variant="primary" disabled={pending} onClick={() => void run(() => startClosingAction(v.month), t.page.start)}>{t.page.start}</Button>}>
          {t.page.startHelp}
        </Alert>
      ) : null}
      <Wizard v={v} fig={fig} names={names} c={c} recipient={recipient} run={run} pending={pending} error={error} onConfirmed={jobs} />
    </div>
  );
}

function Wizard({
  v,
  fig,
  names,
  c,
  recipient,
  run,
  pending,
  error,
  onConfirmed,
}: {
  v: ClosingViewData;
  fig: FigureTexts;
  names: Record<string, string>;
  c: CommonTexts;
  recipient: { address: string; verified: boolean } | null;
  run: ReturnType<typeof useRun>["run"];
  pending: boolean;
  error: string | null;
  onConfirmed: () => void;
}) {
  const t = useClosingTexts();
  const { locale } = usePrivacy();
  const first = v.steps.find((s) => s.state === "block" || s.state === "warn" || s.state === "todo")?.key ?? "confirm";
  const [cur, setStep] = useState<StepKey>(first);
  /**
   * QA11-06: choosing a step (list, previous / next) keeps its panel in view —
   * scrolled to only when it is off screen (no jump on a minor update),
   * smoothly unless reduced motion — and moves focus to its title, so a
   * keyboard user lands on the content they chose.
   */
  const panel = useRef<HTMLDivElement | null>(null);
  const panelTitle = useRef<HTMLSpanElement | null>(null);
  const chosen = useRef(false);
  const setCur = (k: StepKey) => {
    chosen.current = true;
    setStep(k);
  };
  useEffect(() => {
    if (!chosen.current) return;
    chosen.current = false;
    const el = panel.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const head = document.querySelector(".ex-header, .m-top")?.getBoundingClientRect().bottom ?? 0;
    if (r.top < head || r.top > window.innerHeight * 0.7) el.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    panelTitle.current?.focus({ preventScroll: true });
  }, [cur]);
  const shell = useShellTexts();
  const [confirming, setConfirming] = useState(false);
  const steps = v.steps;
  const i = steps.findIndex((s) => s.key === cur);
  const s = steps[i]!;
  const blocking = steps.filter((x) => x.state === "block" && x.key !== "confirm").length;
  const pct = Math.round((v.progress.done / v.progress.total) * 100);
  const monthLabel = formatMonth(v.month, locale);
  const day = (iso: string) => formatDay(iso.slice(0, 10), locale, { today: v.today });
  const ackAt = (w: { key: string; fingerprint: string }) => v.facts.acks.find((a) => a.key === w.key && a.fingerprint === w.fingerprint)?.at ?? null;
  const warningText = (w: Step["warnings"][number]) => t.warnings[w.kind]({ names: w.kind === "review-warnings" ? "" : w.names.join(", "), count: w.count, percent: w.percent });
  const reviewStep = (["budgets", "envelopes", "allocations", "savings", "summary"] as const).find((k) => k === s.key);

  const warningsList = (ws: Step["warnings"]) =>
    ws.length ? (
      <div className="ex-stack" style={{ gap: 6 }}>
        {ws.map((w) => {
          const at = ackAt(w);
          return (
            <div key={w.key} className={`ov-li ${at ? "" : "ov-li--warn"}`} data-testid="closing-warning">
              <span className="ov-li__main">
                <span className="ov-li__t">{warningText(w)}</span>
                {w.amount ? (
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    <Amount value={w.amount} t={fig} />
                  </span>
                ) : null}
                {at ? (
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    <Check className="ex-ic ex-ic--sm" aria-hidden /> {t.body.acknowledgedOn(day(at))}
                  </span>
                ) : null}
              </span>
              {at ? (
                <Button variant="ghost" size="sm" disabled={pending} onClick={() => void run(() => withdrawAcknowledgementAction({ month: v.month, key: w.key }), t.page.withdraw)}>
                  {t.page.withdraw}
                </Button>
              ) : (
                <Button variant="secondary" size="sm" disabled={pending} onClick={() => void run(() => acknowledgeWarningAction({ month: v.month, key: w.key, fingerprint: w.fingerprint }), t.page.acknowledge)}>
                  {t.page.acknowledge}
                </Button>
              )}
            </div>
          );
        })}
        <span className="ex-help">{t.body.ackExplain}</span>
      </div>
    ) : null;

  return (
    <>
      <div className="fn-clhead ex-card">
        <div className="ex-card__body">
          <div className="ex-row" style={{ gap: 12, flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <div className="ex-kpi__label">{t.page.progress}</div>
              <div className="fn-bar" style={{ marginTop: 6 }} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${pct}%` }} />
              </div>
              <span className="ex-subtle" style={{ fontSize: 12 }}>
                {t.page.progressNote(v.progress.done, v.progress.total)}
              </span>
            </div>
            {blocking ? (
              <Badge tone="danger" icon={<OctagonAlert className="ex-ic ex-ic--sm" aria-hidden />}>
                {t.page.blocking(blocking)}
              </Badge>
            ) : v.confirm.ok ? (
              <Badge tone="success" icon={<CircleCheck className="ex-ic ex-ic--sm" aria-hidden />}>
                {t.page.ready}
              </Badge>
            ) : null}
          </div>
          <div className="ex-subtle" style={{ fontSize: 12, marginTop: 8 }}>
            {t.page.legend}
          </div>
        </div>
      </div>
      <div className="fn-clgrid">
        {/* UI-012: the 18 steps in their three groups (15 preparation steps, the confirmation, then report and email); on a
            small screen one scrolling row with scroll buttons, the current step revealed; state by icon and words, not colour */}
        <div className="fn-clnav" data-testid="closing-steps">
          <ScrollRow previousLabel={shell?.scroll.previous ?? "‹"} nextLabel={shell?.scroll.next ?? "›"} activeSelector='[aria-current="step"]' revealKey={cur} innerClassName="fn-clgroups">
            {STEP_GROUPS.map((g) => (
              <div key={g.key} className="fn-clgroup" role="group" aria-labelledby={`clg-${g.key}`}>
                <span className="fn-clgroup__t" id={`clg-${g.key}`}>
                  {t.stepGroups[g.key]}
                </span>
                <ol className="fn-cl" start={g.from + 1}>
                  {steps.slice(g.from, g.to).map((x, k) => {
                    const j = g.from + k;
                    return (
                      <li key={x.key}>
                        <button type="button" className={`fn-cl__i fn-cl__i--${x.state} ${x.key === cur ? "fn-cl__i--on" : ""}`} onClick={() => setCur(x.key)} aria-current={x.key === cur ? "step" : undefined} data-step={x.key} data-state={x.state}>
                          <span className="fn-cl__n" aria-hidden>
                            {DONE.includes(x.state) ? <Check className="ex-ic ex-ic--sm" /> : x.state === "block" || x.state === "failed" ? <OctagonAlert className="ex-ic ex-ic--sm" /> : x.state === "warn" ? <TriangleAlert className="ex-ic ex-ic--sm" /> : j + 1}
                          </span>
                          <span className="fn-cl__t">
                            <b>
                              <span className="sr-only">{j + 1}. </span>
                              {t.steps[x.key]}
                            </b>
                            <span>{t.stepStates[x.state]}</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </div>
            ))}
          </ScrollRow>
        </div>
        <div className="ex-card fn-clmain" data-testid="closing-step" data-step={s.key} ref={panel}>
          <div className="ex-card__head">
            <span className="ex-card__title" ref={panelTitle} tabIndex={-1} data-testid="closing-step-title">
              {i + 1}. {t.steps[s.key]}
            </span>
            <Badge tone={STATE_TONE[s.state]}>{t.stepStates[s.state]}</Badge>
          </div>
          <div className="ex-card__body ex-stack">
            {s.blocks.length ? (
              <Alert severity="danger">
                {s.blocks.map((b) => (
                  <div key={b}>{t.blocks[b]}</div>
                ))}
              </Alert>
            ) : null}
            <StepBody step={s} v={v} fig={fig} names={names} warningsList={warningsList} run={run} pending={pending} recipient={recipient} onConfirm={() => setConfirming(true)} warningText={warningText} />
            {error ? <Alert severity="danger">{error}</Alert> : null}
          </div>
          <div className="ex-card__foot ex-row" style={{ gap: 8 }}>
            {i > 0 ? (
              <Button variant="ghost" size="sm" icon={<ChevronLeft className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />} onClick={() => setCur(steps[i - 1]!.key)}>
                {t.page.previous}
              </Button>
            ) : null}
            <span style={{ flex: 1 }} />
            {reviewStep ? (
              v.facts.reviewed[reviewStep] ? (
                <Button variant="ghost" size="sm" disabled={pending} onClick={() => void run(() => markReviewedAction({ month: v.month, step: reviewStep, reviewed: false }), t.page.unreview)}>
                  {t.page.unreview}
                </Button>
              ) : s.state === "todo" ? (
                <Button variant="primary" size="sm" disabled={pending} onClick={() => void run(() => markReviewedAction({ month: v.month, step: reviewStep, reviewed: true }), t.page.reviewed, () => setCur(steps[i + 1]?.key ?? s.key))}>
                  {t.page.markReviewed}
                </Button>
              ) : null
            ) : null}
            {i < steps.length - 1 ? (
              <Button variant="ghost" size="sm" onClick={() => setCur(steps[i + 1]!.key)}>
                {t.page.next}
                <ChevronRight className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
              </Button>
            ) : null}
          </div>
        </div>
      </div>
      <ConfirmDialog
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        title={t.body.confirmTitle(monthLabel)}
        description={t.body.confirmDescription}
        confirmLabel={t.body.confirm(monthLabel)}
        cancelLabel={c.cancel}
        error={error}
        impact={[
          { label: t.body.impactStatus, from: t.states.progress, to: v.preview ? t.closedAs[closedAs(v.preview.indicators.validation, statementScope(v.preview.indicators.coverage))] : t.states.closed },
          {
            label: t.body.impactEnvelopes,
            note: v.preview?.envelopes.filter((e) => e.toSavings || e.carryOut || e.released).length ? (
              <span>
                {v.preview.envelopes
                  .filter((e) => e.toSavings || e.carryOut || e.released)
                  .map((e) => `${e.name} : ${e.toSavings ? t.body.effects.savings : e.carryOut ? t.body.effects.carry : t.body.effects.release}`)
                  .join(" · ")}
              </span>
            ) : (
              t.body.impactNoRest
            ),
          },
          { label: t.body.impactReport, note: t.body.reportAfter },
        ]}
        onConfirm={async () => {
          const ok = await run(() => confirmClosingAction({ month: v.month, dataRev: v.row?.dataRev ?? 0 }), (r) => (r.changed ? t.body.confirmed(r.revision) : t.body.confirmedUnchanged(r.revision)));
          if (ok) {
            setConfirming(false);
            onConfirmed();
          }
        }}
      />
    </>
  );
}

function StepBody({
  step,
  v,
  fig,
  names,
  warningsList,
  run,
  pending,
  recipient,
  onConfirm,
  warningText,
}: {
  step: Step;
  v: ClosingViewData;
  fig: FigureTexts;
  names: Record<string, string>;
  warningsList: (ws: Step["warnings"]) => React.ReactNode;
  run: ReturnType<typeof useRun>["run"];
  pending: boolean;
  recipient: { address: string; verified: boolean } | null;
  onConfirm: () => void;
  warningText: (w: Step["warnings"][number]) => string;
}) {
  const t = useClosingTexts();
  const { locale } = usePrivacy();
  const [notes, setNotes] = useState(v.row?.notes ?? "");
  const day = (iso: string) => formatDay(iso.slice(0, 10), locale, { today: v.today });
  const d = v.detail;
  const link = (href: string, label: string) => (
    <Link className="ex-btn ex-btn--secondary ex-btn--sm" href={href} style={{ alignSelf: "flex-start" }}>
      {label}
    </Link>
  );
  switch (step.key) {
    case "cards":
    case "banks": {
      const list = d.sources.filter((x) => x.kind === (step.key === "cards" ? "card" : "bank") && x.required && (step.key === "banks" || x.deferred));
      return (
        <>
          {list.length ? (
            list.map((x) => (
              <div key={x.key} className={`ov-li ${x.missing ? "ov-li--warn" : ""}`}>
                <span className="ov-li__main">
                  <span className="ov-li__t">{x.name}</span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    {x.missing ? t.body.missingDays(x.missing) : x.unknown ? t.body.unknownDays(x.unknown) : t.body.covered}
                  </span>
                </span>
                {x.missing || x.unknown ? link("/transactions/imports/new", t.body.imports) : <Badge tone="success">{t.body.covered}</Badge>}
              </div>
            ))
          ) : (
            <span className="ex-subtle">{t.body.sourcesNone}</span>
          )}
          {warningsList(step.warnings)}
        </>
      );
    }
    case "coverage":
      return (
        <>
          <span>
            {v.facts.coverage.ratio !== null
              ? t.body.coverage(formatPercent(Math.floor(v.facts.coverage.ratio * 100) / 100, locale))
              : v.facts.coverage.unknown > 0
                ? t.body.coverageUndetermined(v.facts.coverage.unknown)
                : t.body.coverageNone}
          </span>
          {link("/transactions/imports", t.body.imports)}
          {warningsList(step.warnings)}
        </>
      );
    case "recon":
      return (
        <>
          {v.facts.unresolvedLines ? (
            <div className="ov-li ov-li--warn">
              <span className="ov-li__main">{t.body.unresolved(v.facts.unresolvedLines)}</span>
              {link("/transactions/imports", t.page.open)}
            </div>
          ) : null}
          {d.unreconciled.count ? <span>{t.body.unreconciled(d.unreconciled.count)}</span> : null}
          {d.residuals.length ? <span>{t.body.residuals(d.residuals.length)}</span> : null}
          {!v.facts.unresolvedLines && !d.unreconciled.count && !d.residuals.length ? <span className="ex-subtle">{t.body.allReconciled}</span> : null}
          {warningsList(step.warnings)}
        </>
      );
    case "recurring":
      return (
        <>
          {d.awaiting.length ? (
            d.awaiting.map((o) => (
              <div key={`${o.ruleId}:${o.dueDate}`} className="ov-li">
                <span className="ov-li__main">
                  <span className="ov-li__t">{o.name}</span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    {t.body.awaitingDue(day(o.dueDate))} · <Amount value={o.amount} t={fig} />
                  </span>
                </span>
              </div>
            ))
          ) : (
            <span className="ex-subtle">{t.body.awaitingNone}</span>
          )}
          {d.awaiting.length ? link("/transactions/planned", t.body.planned) : null}
          {warningsList(step.warnings)}
        </>
      );
    case "balances":
      return (
        <>
          <div className="ov-tablewrap">
            <table className="ex-table cm-table">
              <thead>
                <tr>
                  <th />
                  <th className="ex-num">{t.body.balanceAt(day(v.preview?.period.to ?? `${v.month}-28`))}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {d.balances
                  .filter((b) => b.liquid)
                  .map((b) => (
                    <tr key={b.accountId} data-testid={`month-end-${b.basis}`}>
                      <td>{b.name}</td>
                      <td className="ex-num">
                        {b.amount !== null ? <Amount value={b.amount} t={fig} /> : <span className="ex-amt--unknown">{t.body.missingBalance}</span>}
                        {b.base ? (
                          <div className="ex-subtle" style={{ fontSize: 11 }}>
                            {b.basis === "declared" ? t.body.balanceExact(day(b.base.date)) : t.body.balanceEstimated(day(b.base.date))}
                            {b.basis === "estimated" && b.recent ? ` · ${t.body.balanceRecent}` : ""}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <Badge tone={b.reliability === "exact" || b.reliability === "complete" ? "success" : b.reliability === "partial" ? "warning" : "outline"}>{t.body.reliability[b.reliability]}</Badge>
                        {b.basis !== "declared" ? <div style={{ marginTop: 4 }}>{link(`/statistics/finances/accounts/${b.accountId}?date=${v.preview?.period.to ?? `${v.month}-28`}`, t.body.declareMonthEnd(day(v.preview?.period.to ?? `${v.month}-28`)))}</div> : null}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <span className="ex-help">{t.body.balanceHelp}</span>
          {warningsList(step.warnings)}
        </>
      );
    case "commitments":
      return (
        <>
          {d.loans.length + d.debts.length === 0 ? <span className="ex-subtle">{t.body.noCommitments}</span> : null}
          {d.loans.map((l) => (
            <div key={l.id} className={`ov-li ${l.confirmed ? "" : "ov-li--warn"}`}>
              <span className="ov-li__main">
                <span className="ov-li__t">{commitmentLabel(l.name, locale)}</span>
                <span className="ex-subtle" style={{ fontSize: 12 }}>
                  {l.confirmed ? t.body.loanConfirmed : t.body.loanUnconfirmed}
                </span>
              </span>
              {link(`/statistics/finances/commitments/${l.id}`, t.page.open)}
            </div>
          ))}
          {d.debts.map((x) => (
            <div key={x.id} className={`ov-li ${x.stale ? "ov-li--warn" : ""}`}>
              <span className="ov-li__main">
                <span className="ov-li__t">{commitmentLabel(x.name, locale)}</span>
                <span className="ex-subtle" style={{ fontSize: 12 }}>
                  {t.body.debtLast(x.last ? day(x.last) : null)}
                </span>
              </span>
              {link(`/statistics/finances/commitments/${x.id}`, t.page.open)}
            </div>
          ))}
          {warningsList(step.warnings)}
        </>
      );
    case "critical":
      return v.facts.review.critical.length ? (
        <>
          {v.facts.review.critical.map((it) => (
            <div key={it.key} className="ov-li ov-li--warn">
              <span className="ov-li__main">{t.review.kinds[it.kind]({ subject: it.subject, count: it.count, date: it.date ? day(it.date) : null })}</span>
              {link(it.href, t.page.open)}
            </div>
          ))}
        </>
      ) : (
        <span className="ex-subtle">{t.body.criticalNone}</span>
      );
    case "warnings": {
      const all = v.steps.flatMap((x) => (x.key === "warnings" ? [] : x.warnings));
      return all.length + step.warnings.length ? (
        <>
          {warningsList([...all, ...step.warnings])}
          {step.warnings.length
            ? v.facts.review.warnings.map((it) => (
                <div key={it.key} className="ov-li">
                  <span className="ov-li__main ex-subtle" style={{ fontSize: 12 }}>
                    {t.review.kinds[it.kind]({ subject: it.subject, count: it.count, date: it.date ? day(it.date) : null })}
                  </span>
                  {link(it.href, t.page.open)}
                </div>
              ))
            : null}
        </>
      ) : (
        <span className="ex-subtle">{t.body.warningsNone}</span>
      );
    }
    case "budgets": {
      const top = d.budgets;
      return top.length ? (
        <div className="ov-tablewrap">
          <table className="ex-table cm-table">
            <thead>
              <tr>
                <th>{t.body.budgetCols.budget}</th>
                <th className="ex-num">{t.body.budgetCols.budgeted}</th>
                <th className="ex-num">{t.body.budgetCols.spent}</th>
                <th>{t.body.budgetCols.state}</th>
              </tr>
            </thead>
            <tbody>
              {top.map((l) => {
                const b = v.preview?.budgets.find((x) => x.categoryId === l.categoryId);
                return (
                  <tr key={l.budgetId} className={l.parentBudgetId ? "cm-tr--child" : ""}>
                    <td>{b ? namedLabel(b, names, t) : "—"}</td>
                    <td className="ex-num">
                      <Amount value={l.amount} t={fig} />
                    </td>
                    <td className="ex-num">
                      <Amount value={l.spent} t={fig} />
                    </td>
                    <td>{l.state === "over" ? <Badge tone="warning" icon={<TriangleAlert className="ex-ic ex-ic--sm" aria-hidden />}>{t.body.over}</Badge> : <Badge tone="success">{t.body.respected}</Badge>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <span className="ex-subtle">{t.body.budgetsNone}</span>
      );
    }
    case "envelopes":
    case "allocations": {
      const env = d.envelopes;
      if (!env.envelopes.length) return <span className="ex-subtle">{t.body.envelopesNone}</span>;
      const effect = (r: (typeof env.envelopes)[number]["preview"]) =>
        r.toSavings ? t.body.effects.savings : r.carryOut > 0 ? t.body.effects.carry : r.carryOut < 0 ? t.body.effects.carryDeficit : r.released ? t.body.effects.release : r.deducted ? t.body.effects.deduct : r.recorded ? t.body.effects.record : t.body.effects.none;
      return (
        <>
          {env.envelopes.some((e) => e.carryPending) ? <Alert severity="warning">{t.body.carryPending}</Alert> : null}
          {env.savingsPending ? <Alert severity="warning">{t.body.savingsPending(env.unclosedBefore.map((x) => formatMonth(x, locale)).join(", "))}</Alert> : null}
          <div className="ov-tablewrap">
            <table className="ex-table cm-table" data-testid="closing-envelopes">
              <thead>
                <tr>
                  <th>{t.body.envelopeCols.envelope}</th>
                  <th className="ex-num">{t.body.envelopeCols.available}</th>
                  <th className="ex-num">{t.body.envelopeCols.spent}</th>
                  <th className="ex-num">{t.body.envelopeCols.rest}</th>
                  {step.key === "allocations" ? <th>{t.body.envelopeCols.effect}</th> : null}
                </tr>
              </thead>
              <tbody>
                {env.envelopes.map((e) => {
                  const need = env.preview.needsResolution.find((n) => n.envelopeId === e.id);
                  const chosen = v.row?.resolutions[e.id] as "deduct_available" | "carry_deficit" | "record_only" | undefined;
                  return (
                    <tr key={e.id}>
                      <td>
                        <b>{e.name}</b>
                      </td>
                      <td className="ex-num">
                        <Amount value={e.preview.allocation + e.preview.carriedIn} t={fig} />
                      </td>
                      <td className="ex-num">
                        <Amount value={e.preview.spent} t={fig} />
                      </td>
                      <td className="ex-num">
                        <Amount value={e.preview.rest} t={fig} />
                      </td>
                      {step.key === "allocations" ? (
                        <td>
                          {need || chosen ? (
                            <Field label={t.body.resolution}>
                              <Select
                                aria-label={t.body.resolution}
                                value={chosen ?? ""}
                                onChange={(val) => void run(() => setDeficitResolutionAction({ month: v.month, envelopeId: e.id, resolution: (val || null) as "deduct_available" | "carry_deficit" | "record_only" | null }), t.body.resolution)}
                                options={[{ key: "", label: "—" }, ...(["deduct_available", "carry_deficit", "record_only"] as const).map((k) => ({ key: k, label: t.body.resolutions[k] }))]}
                              />
                            </Field>
                          ) : (
                            effect(e.preview)
                          )}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {step.key === "allocations" ? (
            <Alert severity="info">
              <PiggyBank className="ex-ic ex-ic--sm" aria-hidden /> {t.body.virtual}
            </Alert>
          ) : null}
        </>
      );
    }
    case "savings": {
      const sv = v.preview?.savings;
      return sv ? (
        <div className="fn-triple">
          {(
            [
              ["potential", sv.potential],
              ["allocated", sv.allocated],
              ["actual", sv.actual],
            ] as const
          ).map(([k, val]) => (
            <div key={k} className="fn-bal">
              <span className="ex-kpi__label">{t.body.savingsKinds[k][0]}</span>
              <span className="ex-kpi__value">
                <Amount value={val} t={fig} />
              </span>
              <span className="ex-kpi__meta">{t.body.savingsKinds[k][1]}</span>
            </div>
          ))}
        </div>
      ) : null;
    }
    case "summary":
      return v.preview ? <SummaryTable s={v.preview} fig={fig} names={names} /> : null;
    case "notes":
      return (
        <>
          <textarea className="ex-input fn-notes" rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t.body.notesPlaceholder} maxLength={4000} dir="auto" aria-label={t.steps.notes} />
          <span className="ex-help">{t.body.notesHelp}</span>
          <Button variant="secondary" size="sm" disabled={pending || notes === (v.row?.notes ?? "")} onClick={() => void run(() => setClosingNotesAction({ month: v.month, notes }), t.body.saveNotes)}>
            {t.body.saveNotes}
          </Button>
        </>
      );
    case "confirm": {
      const blocking = v.confirm.blocking.map((k) => t.steps[k].toLowerCase()).join(" · ");
      const pendingSteps = v.confirm.pending.map((k) => t.steps[k].toLowerCase()).join(" · ");
      const acked = v.steps.flatMap((x) => x.warnings).filter((w) => v.facts.acks.some((a) => a.key === w.key && a.fingerprint === w.fingerprint));
      return (
        <>
          {blocking ? <Alert severity="danger">{t.body.impossible(blocking)}</Alert> : null}
          {pendingSteps ? <Alert severity="warning">{t.body.toFinish(pendingSteps)}</Alert> : null}
          {acked.length ? <Alert severity="info">{t.body.limitations(acked.map(warningText).join(" · "))}</Alert> : null}
          <Button variant="primary" icon={<Lock className="ex-ic ex-ic--sm" aria-hidden />} disabled={!v.confirm.ok || pending || !v.row} onClick={onConfirm}>
            {t.body.confirm(formatMonth(v.month, locale))}
          </Button>
        </>
      );
    }
    case "report":
      return <span className="ex-subtle">{t.body.reportAfter}</span>;
    case "email":
      return (
        <>
          <span className="ex-subtle">{d.prefs.autoSend ? t.body.emailOn(recipient?.verified ? recipient.address : null, d.prefs.mode === "attachment" && d.prefs.attachOptIn ? t.body.modes.attachment : t.body.modes.link) : t.body.emailOff}</span>
          <Link className="ex-btn ex-btn--link" href="/settings/reports" style={{ alignSelf: "flex-start" }}>
            <Mail className="ex-ic ex-ic--sm" aria-hidden /> {t.body.reportSettings}
          </Link>
          <span className="ex-help">{t.body.emailFailureNote}</span>
        </>
      );
  }
}


function ReportsBlock({ v }: { v: ClosingViewData }) {
  const t = useClosingTexts();
  const { locale } = usePrivacy();
  const current = v.reports.filter((r) => r.revision === v.row?.revision);
  return (
    <div className="ex-stack" style={{ gap: 6 }}>
      {current.map((r) => (
        <div key={r.id} className="ov-li" data-testid="closing-report">
          <span className="ov-li__main">
            <span className="ov-li__t">
              <FileText className="ex-ic ex-ic--sm" aria-hidden /> {t.closed.version(r.revision)} · {t.reports.languages[r.locale]}
            </span>
            <span className="ex-subtle" style={{ fontSize: 12 }}>
              {r.status === "ready" ? `${t.reports.status.ready}${r.generatedAt ? ` · ${formatDay(r.generatedAt.slice(0, 10), locale, { today: v.today })}` : ""}${r.pages ? ` · ${t.reports.pages(r.pages)}` : ""}` : r.status === "queued" ? t.reports.generating : t.reports.status.failed}
            </span>
          </span>
          {r.status === "ready" ? (
            <a className="ex-btn ex-btn--secondary ex-btn--sm" href={`/api/reports/${r.id}/pdf`}>
              <Download className="ex-ic ex-ic--sm" aria-hidden /> {t.reports.download}
            </a>
          ) : null}
          <Link className="ex-btn ex-btn--ghost ex-btn--sm" href={`/statistics/reports/${r.id}`}>
            {t.page.open}
          </Link>
        </div>
      ))}
      {/* UI-014: the email at a glance; history, resend and recipient stay on the report page (one delivery system) */}
      <div className="ov-li" data-testid="closing-email">
        <span className="ov-li__main">
          <span className="ov-li__t">
            <Mail className="ex-ic ex-ic--sm" aria-hidden /> {t.closed.email}
          </span>
          <span className="ex-subtle" style={{ fontSize: 12 }}>
            {v.lastDelivery
              ? `${t.reports.deliveryStatus[v.lastDelivery.status as keyof typeof t.reports.deliveryStatus] ?? v.lastDelivery.status} · ${v.lastDelivery.address} · ${formatDay(v.lastDelivery.at.slice(0, 10), locale, { today: v.today })}`
              : v.autoSend
                ? t.closed.emailNone
                : t.body.emailOff}
          </span>
        </span>
        {current[0] ? (
          <Link className="ex-btn ex-btn--ghost ex-btn--sm" href={`/statistics/reports/${v.lastDelivery?.reportId ?? current[0].id}#rep-deliveries`}>
            {t.closed.emailHistory}
          </Link>
        ) : null}
      </div>
    </div>
  );
}

function ClosedView({ v, head, fig, names, c }: { v: ClosingViewData; head: React.ReactNode; fig: FigureTexts; names: Record<string, string>; c: CommonTexts }) {
  const t = useClosingTexts();
  const { locale } = usePrivacy();
  const { run, pending, error } = useRun(c);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const snap = v.current!.snapshot;
  const day = (iso: string) => formatDay(iso.slice(0, 10), locale, { today: v.today });
  return (
    <div className="ex-stack">
      {head}
      <Alert severity="success" title={v.closedAs ? t.closedAs[v.closedAs] : t.states[v.kind]}>
        {v.kind === "closed_lim" ? (
          <>
            {t.closed.limited(snap.limitations.length)}
            <ul style={{ margin: "4px 0 0", paddingInlineStart: 18 }}>
              {snap.limitations.map((l) => (
                <li key={l.key}>
                  {t.warnings[l.kind]({ names: l.kind === "review-warnings" ? "" : l.names.join(", "), count: l.count, percent: l.percent })}
                  {l.at ? <span className="ex-subtle"> · {t.body.acknowledgedOn(day(l.at))}</span> : null}
                </li>
              ))}
            </ul>
          </>
        ) : v.closedAs === "no-statements" ? (
          t.closed.noStatements
        ) : v.closedAs === "unverified" ? (
          t.closed.unverified
        ) : null}
      </Alert>
      <Section id="clo-sum" title={t.closed.summary} summary={t.closed.version(v.current!.revision)}>
        <SummaryTable s={snap} fig={fig} names={names} />
      </Section>
      <Section id="clo-rep" title={t.closed.reports}>
        <ReportsBlock v={v} />
      </Section>
      {snap.notes ? (
        <Section id="clo-notes" title={t.closed.notes}>
          <p style={{ margin: 0, whiteSpace: "pre-wrap" }} dir="auto">
            {snap.notes}
          </p>
        </Section>
      ) : null}
      <Section id="clo-versions" title={t.closed.versions} defaultClosed>
        <div className="ex-stack" style={{ gap: 4 }}>
          {v.versions.map((x) => (
            <div key={x.id} className="ov-li">
              <span className="ov-li__main">
                <span className="ov-li__t">
                  {t.closed.version(x.revision)} · {x.quality === "limited" ? t.states.closed_lim : t.states.closed}
                </span>
                <span className="ex-subtle" style={{ fontSize: 12 }}>
                  {day(x.confirmedAt)}
                  {x.reason ? ` · ${x.reason}` : ""}
                </span>
              </span>
            </div>
          ))}
        </div>
      </Section>
      <div className="ex-row" style={{ gap: 8 }}>
        <Button variant="secondary" onClick={() => setOpen(true)}>
          {t.closed.revalidate}
        </Button>
        <span className="ex-help" style={{ flex: 1 }}>
          {t.closed.revalidateHelp}
        </span>
      </div>
      <ConfirmDialog
        isOpen={open}
        onClose={() => setOpen(false)}
        title={t.closed.revalidate}
        description={t.closed.revalidateHelp}
        confirmLabel={t.closed.begin}
        cancelLabel={c.cancel}
        error={error}
        confirmDisabled={pending}
        onConfirm={async () => {
          if (await run(() => beginRevalidationAction({ month: v.month, reason }), t.closed.begin)) setOpen(false);
        }}
      >
        <Field label={t.closed.reason} optional={c.optional}>
          <TextInput value={reason} onChange={setReason} placeholder={t.closed.reasonPlaceholder} maxLength={300} />
        </Field>
      </ConfirmDialog>
    </div>
  );
}

function RevalidateView({ v, head, fig, names, c }: { v: ClosingViewData; head: React.ReactNode; fig: FigureTexts; names: Record<string, string>; c: CommonTexts }) {
  const t = useClosingTexts();
  const { locale } = usePrivacy();
  const { run, pending, error } = useRun(c);
  const [reason, setReason] = useState("");
  const day = (iso: string) => formatDay(iso.slice(0, 10), locale, { today: v.today });
  const label = (k: string, n: Named | null) => {
    if (k.startsWith("figure:")) return t.revalidate.figures[k.slice(7)] ?? k;
    if (k === "limitations") return t.revalidate.limitations;
    if (k === "notes") return t.revalidate.notes;
    if (k === "indicators") return t.revalidate.indicators;
    return n ? namedLabel(n, names, t) : k;
  };
  return (
    <div className="ex-stack">
      {head}
      <Alert severity="warning" title={t.revalidate.title}>
        {v.row?.invalidation === "dependent" ? t.revalidate.dependent : t.revalidate.direct}
        {v.row?.sources.length ? <div className="ex-subtle" style={{ fontSize: 12 }}>{v.row.sources.map((s) => t.revalidate.sources[s] ?? s).join(" · ")}</div> : null}
      </Alert>
      <Section id="rev-diff" title={t.revalidate.diff}>
        {v.diff.length ? (
          <div className="ov-tablewrap">
            <table className="ex-table cm-table" data-testid="revalidate-diff">
              <thead>
                <tr>
                  <th>{t.revalidate.diffCols.item}</th>
                  <th className="ex-num">{t.revalidate.diffCols.before}</th>
                  <th className="ex-num">{t.revalidate.diffCols.after}</th>
                </tr>
              </thead>
              <tbody>
                {v.diff.map((x) => (
                  <tr key={x.key}>
                    <td>{label(x.key, x.label)}</td>
                    <td className="ex-num">{x.key === "limitations" ? (x.before ?? "—") : x.key === "notes" || x.key === "indicators" ? "—" : <Amount value={x.before} t={fig} />}</td>
                    <td className="ex-num">{x.key === "limitations" ? (x.after ?? "—") : x.key === "notes" || x.key === "indicators" ? "—" : <Amount value={x.after} t={fig} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <span className="ex-subtle">{t.revalidate.noDiff}</span>
        )}
      </Section>
      {v.changes.length ? (
        <Section id="rev-changes" title={t.revalidate.changes} defaultClosed>
          <div className="ex-stack" style={{ gap: 2 }}>
            {v.changes.map((x, i) => (
              <span key={i} className="ex-subtle" style={{ fontSize: 12 }}>
                {day(x.at)} · {t.revalidate.changeLine(x.entity, x.action, x.origin)}
              </span>
            ))}
          </div>
        </Section>
      ) : null}
      <Section id="rev-start" title={t.closed.begin}>
        <div className="ex-stack">
          <Field label={t.closed.reason} optional={c.optional}>
            <TextInput value={reason} onChange={setReason} placeholder={t.closed.reasonPlaceholder} maxLength={300} />
          </Field>
          {error ? <Alert severity="danger">{error}</Alert> : null}
          <Button variant="primary" disabled={pending} onClick={() => void run(() => beginRevalidationAction({ month: v.month, reason }), t.closed.begin)}>
            {t.closed.begin}
          </Button>
        </div>
      </Section>
      <Section id="rev-current" title={t.closed.summary} summary={t.closed.version(v.current!.revision)} defaultClosed>
        <SummaryTable s={v.current!.snapshot} fig={fig} names={names} />
      </Section>
    </div>
  );
}
