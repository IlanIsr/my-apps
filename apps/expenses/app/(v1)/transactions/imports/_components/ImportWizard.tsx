"use client";

/**
 * Steps 3–12 of a statement import (spec §20.2, design `FPAGES.import`):
 * period covered, header row, columns, parsed lines, classification,
 * existing transactions, reconciliation results, financial impact, explicit
 * confirmation, summary. Matches are proposals with their criteria; nothing
 * ambiguous is decided for the user; a stale preview is recomputed.
 */

import { Check, CircleHelp, Link2, Plus } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, useTransition } from "react";

import { formatDay, formatMoney, formatMonth } from "@/domain/format";
import { type Decision, NEEDS_CATEGORY, creatableKinds, importImpact, proposedDecision } from "@/domain/imports/impact";
import type { Mapping } from "@/domain/imports/parse";
import type { LineKind, LineStatus, PlannedLine } from "@/domain/imports/plan";
import { parseShekels } from "@/domain/money";
import { nameKey } from "@/domain/references";

import { Button, Checkbox, Field, Segmented, Select, TextInput } from "../../../_ui/controls";
import { Alert, Badge } from "../../../_ui/feedback";
import { useImportTexts } from "../../../_ui/import-texts";
import { Amount, type FigureTexts, RawText, rawLabel, usePrivacy } from "../../../_ui/privacy";
import { useToast } from "../../../_ui/Toast";
import type { CommonTexts } from "../../../settings/_components/common";
import { applyImportAction, deleteDraftAction, manualCandidatesAction, previewImportAction, updateDraftAction } from "../actions";
import type { ImportTexts } from "./texts";
import { useAppRouter } from "../../../_ui/navigation";

const STEPS = ["file", "source", "period", "header", "columns", "preview", "classify", "existing", "review", "impact", "confirm", "summary"] as const;
type Step = (typeof STEPS)[number];
const FIELDS = ["date", "chargeDate", "description", "amount", "debit", "credit", "category", "reference", "details"] as const;

export interface DraftData {
  id: string;
  revision: number;
  sourceKind: "bank" | "card";
  sourceLabel: string;
  fileName: string;
  headerRow: number;
  mapping: Mapping;
  periodFrom: string | null;
  periodTo: string | null;
  rows: string[][];
  header: string[];
  lines: { row: number; date: string; chargeDate: string | null; amount: number; description: string; category: string }[];
  skipped: { row: number; reason: "date" | "amount" | "description" }[];
  guess: { from: string | null; to: string | null };
  sameFile: boolean;
}

export interface WizardOptions {
  today: string;
  categories: { id: string; label: string; kind: "expense" | "income" }[];
  accounts: { id: string; label: string }[];
  cards: { id: string; label: string; accountId: string; deferred: boolean }[];
}

type Preview = Extract<Awaited<ReturnType<typeof previewImportAction>>, { ok: true }>["data"];

const STATUS_TONE: Record<LineStatus, "success" | "info" | "warning" | "neutral" | "brand"> = {
  already: "neutral",
  duplicate: "warning",
  match: "success",
  ambiguous: "warning",
  new: "info",
  bill: "success",
  "bill-new": "brand",
  occurrence: "brand",
  review: "warning",
};

export function ImportWizard({ draft, opts, c, fig }: { draft: DraftData; opts: WizardOptions; c: CommonTexts; fig: FigureTexts }) {
  const t = useImportTexts();
  const router = useAppRouter();
  const toast = useToast();
  const { locale, level } = usePrivacy();
  const [step, setStep] = useState<Step>(draft.periodFrom ? "header" : "period");
  const [revision, setRevision] = useState(draft.revision);
  const [from, setFrom] = useState(draft.periodFrom ?? draft.guess.from ?? opts.today);
  const [to, setTo] = useState(draft.periodTo ?? draft.guess.to ?? opts.today);
  const [headerRow, setHeaderRow] = useState(draft.headerRow);
  const [mapping, setMapping] = useState<Mapping>(draft.mapping);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [decisions, setDecisions] = useState<Map<number, Decision | null>>(new Map());
  const [rules, setRules] = useState<Map<number, string>>(new Map());
  const [filter, setFilter] = useState<"all" | LineStatus>("all");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const day = (d: string) => formatDay(d, locale, { today: opts.today, year: true });
  const idx = STEPS.indexOf(step);

  const save = (patch: Parameters<typeof updateDraftAction>[2], next: Step) =>
    start(async () => {
      setError(null);
      const r = await updateDraftAction(draft.id, revision, patch);
      if (!r.ok) return setError(c.errors[r.error]);
      setRevision(r.data.revision);
      router.refresh();
      setStep(next);
    });

  const loadPlan = (next: Step, msg: string | null = null) =>
    start(async () => {
      setError(null);
      const r = await previewImportAction(draft.id);
      if (!r.ok) return setError(c.errors[r.error]);
      setPreview(r.data);
      setRevision(r.data.revision);
      setDecisions(new Map(r.data.lines.filter((l) => l.status !== "already").map((l) => [l.line.row, proposedDecision(l as PlannedLine)])));
      setRules(new Map());
      setConfirmed(false);
      setNotice(msg);
      setStep(next);
    });

  const impact = useMemo(() => (preview ? importImpact(preview.lines as PlannedLine[], decisions) : null), [preview, decisions]);
  const mappingOk = mapping.date >= 0 && mapping.description >= 0 && (mapping.amount >= 0 || mapping.debit >= 0 || mapping.credit >= 0);

  function apply() {
    if (!preview || !impact) return;
    start(async () => {
      setError(null);
      const r = await applyImportAction(draft.id, {
        token: preview.token,
        expectedRevision: revision,
        decisions: [...decisions.entries()].flatMap(([row, d]) => (d ? [{ row, decision: d }] : [])),
        rules: [...rules.entries()].flatMap(([row, pattern]) => {
          const d = decisions.get(row);
          const p = preview.lines.find((l) => l.line.row === row);
          if (!d || !p || !pattern.trim()) return [];
          return [
            {
              pattern,
              sourceKind: draft.sourceKind,
              kind: d.action === "create" ? d.kind : p.kind,
              merchantId: d.action === "create" ? d.merchantId : null,
              categoryId: d.action === "create" ? d.categoryId : null,
            },
          ];
        }),
      });
      if (!r.ok) return setError(c.errors[r.error]);
      if (r.data.kind === "stale") return loadPlan("review", t.confirm.stale);
      if (r.data.kind === "rejected") {
        const label: Record<string, string> = {
          category: t.decide.category,
          original: t.decide.original,
          "counter-account": t.decide.counterAccount,
          kind: t.decide.kind,
          candidate: t.decide.match,
          occurrence: t.statuses.occurrence,
          components: t.decide.components,
          card: t.statuses["bill-new"],
          attach: t.statuses["bill-new"],
          undecided: t.decide.title,
        };
        return setError(t.confirm.rejected(r.data.row, r.data.fields.map((f) => label[f] ?? f).join(", ")));
      }
      toast(t.summary.done);
      setStep("summary");
      // the applied import opens as its detail (lines, outcomes, rollback)
      router.refresh();
    });
  }

  const lines = (preview?.lines ?? []) as PlannedLine[];
  const shown = lines.filter((l) => {
    if (step === "existing") return l.candidates.length > 0 || l.status === "already" || l.status === "occurrence" || l.status === "bill";
    if (step === "review") return l.status !== "already";
    return filter === "all" || l.status === filter;
  });

  let body: React.ReactNode = null;
  if (step === "period") {
    body = (
      <div className="ex-stack">
        {draft.sameFile ? <Alert severity="warning">{t.file.sameFile}</Alert> : null}
        <span className="ex-help">{t.period.help}</span>
        {draft.guess.from && draft.guess.to ? <span className="ex-subtle">{t.period.guess(day(draft.guess.from), day(draft.guess.to))}</span> : null}
        <div className="cm-form">
          <Field label={t.period.from}>
            <TextInput type="date" value={from} onChange={setFrom} />
          </Field>
          <Field label={t.period.to}>
            <TextInput type="date" value={to} onChange={setTo} />
          </Field>
        </div>
      </div>
    );
  } else if (step === "header") {
    body = (
      <div className="ex-stack">
        <span className="ex-help">{t.header.help}</span>
        <Select aria-label={t.header.label} value={String(headerRow)} onChange={(v) => setHeaderRow(Number(v))} options={draft.rows.slice(0, 15).map((r, i) => ({ key: String(i), label: `${t.header.row(i + 1)} · ${rawLabel(r.filter(Boolean).slice(0, 4).join(" | "), level, fig.masked)}` }))} />
        <RowsTable rows={draft.rows.slice(0, 8)} highlight={headerRow} fig={fig} />
      </div>
    );
  } else if (step === "columns") {
    body = (
      <div className="ex-stack">
        <span className="ex-help">{t.columns.help}</span>
        <span className="ex-subtle" style={{ fontSize: 12 }}>
          {draft.sourceKind === "card" ? t.columns.signCard : t.columns.signBank}
        </span>
        <div className="cm-form">
          {FIELDS.map((f) => (
            <Field key={f} label={t.columns.fields[f]}>
              <Select
                aria-label={t.columns.fields[f]}
                value={String(mapping[f])}
                onChange={(v) => setMapping({ ...mapping, [f]: Number(v) })}
                options={[{ key: "-1", label: t.columns.none }, ...draft.header.map((h, i) => ({ key: String(i), label: h || `#${i + 1}` }))]}
              />
            </Field>
          ))}
        </div>
        {!mappingOk ? <Alert severity="warning">{t.columns.required}</Alert> : null}
      </div>
    );
  } else if (step === "preview") {
    body = (
      <div className="ex-stack">
        <b>{t.preview.lines(draft.lines.length)}</b>
        {draft.skipped.length ? (
          <Alert severity="warning" title={t.preview.skipped(draft.skipped.length)}>
            {draft.skipped.slice(0, 12).map((s) => `${t.preview.row(s.row)} : ${t.preview.reasons[s.reason]}`).join(" · ")}
          </Alert>
        ) : null}
        <div className="fn-lines">
          {draft.lines.slice(0, 200).map((l) => (
            <div className="fn-line" key={l.row}>
              <span className="fn-line__n">{l.row}</span>
              <span>
                <b className="cm-raw">{l.description}</b>
                <span className="ex-subtle" style={{ display: "block", fontSize: 12 }}>
                  {day(l.date)}
                  {l.chargeDate ? ` · ${t.columns.fields.chargeDate} ${day(l.chargeDate)}` : ""}
                  {l.category ? ` · ${l.category}` : ""}
                </span>
              </span>
              <Amount value={l.amount} t={fig} direction={l.amount > 0 ? "in" : undefined} />
              <span />
            </div>
          ))}
        </div>
      </div>
    );
  } else if (step === "classify" || step === "existing" || step === "review") {
    body = (
      <div className="ex-stack">
        {notice ? <Alert severity="warning">{notice}</Alert> : null}
        {step === "classify" ? (
          <Segmented
            aria-label={t.steps.classify}
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: `${t.filters.all} · ${lines.length}` },
              ...(["match", "new", "ambiguous", "review", "bill", "bill-new", "occurrence", "already"] as const)
                .filter((s) => lines.some((l) => l.status === s))
                .map((s) => ({ value: s, label: `${t.statuses[s]} · ${lines.filter((l) => l.status === s).length}` })),
            ]}
          />
        ) : null}
        {step === "review" && impact?.undecided.length ? <Alert severity="warning">{t.decide.undecided(impact.undecided.length)}</Alert> : null}
        <div className="fn-lines">
          {shown.map((p) => (
            <LineCard
              key={p.line.row}
              p={p}
              t={t}
              fig={fig}
              day={day}
              sourceKind={draft.sourceKind}
              opts={opts}
              occurrences={preview?.occurrences ?? []}
              draftId={draft.id}
              decision={decisions.get(p.line.row) ?? null}
              setDecision={(d) => setDecisions(new Map(decisions).set(p.line.row, d))}
              rule={rules.get(p.line.row) ?? null}
              setRule={(r) => {
                const m = new Map(rules);
                if (r === null) m.delete(p.line.row);
                else m.set(p.line.row, r);
                setRules(m);
              }}
            />
          ))}
        </div>
      </div>
    );
  } else if (step === "impact" && impact) {
    body = (
      <div className="ex-stack" data-testid="import-impact">
        <span className="ex-help">{t.impact.text}</span>
        <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
          {(Object.keys(t.impact.counts) as (keyof typeof t.impact.counts)[]).map((k) =>
            impact.counts[k] ? (
              <Badge key={k} tone="neutral">
                {impact.counts[k]} {t.impact.counts[k]}
              </Badge>
            ) : null,
          )}
        </div>
        <table className="ex-table">
          <thead>
            <tr>
              {(["month", "expenses", "incomes", "refunds", "transfers", "bills", "matched"] as const).map((k) => (
                <th key={k} className={k === "month" ? "" : "num"}>
                  {t.impact.cols[k]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {impact.months.map((m) => (
              <tr key={m.month}>
                <td>{formatMonth(m.month, locale)}</td>
                <td className="num">{m.expenses ? <Amount value={m.expenses} t={fig} /> : "—"}</td>
                <td className="num">{m.incomes ? <Amount value={m.incomes} t={fig} direction="in" /> : "—"}</td>
                <td className="num">{m.refunds ? <Amount value={m.refunds} t={fig} direction="in" /> : "—"}</td>
                <td className="num">{m.transfers ? <Amount value={m.transfers} t={fig} direction="neutral" /> : "—"}</td>
                <td className="num">{m.bills ? <Amount value={m.bills} t={fig} direction="neutral" /> : "—"}</td>
                <td className="num">{m.matched || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {impact.counts.bills || impact.counts.billsNew ? <span className="ex-help">{t.impact.billNote}</span> : null}
        {preview?.closedMonths.length ? <Alert severity="warning">{t.impact.closed(preview.closedMonths.map((m) => formatMonth(m, locale)).join(", "))}</Alert> : null}
        {impact.undecided.length ? <Alert severity="danger">{t.decide.undecided(impact.undecided.length)}</Alert> : null}
      </div>
    );
  } else if (step === "confirm" && impact) {
    body = (
      <div className="ex-stack">
        <Checkbox checked={confirmed} onChange={setConfirmed}>
          {t.confirm.check}
        </Checkbox>
        {impact.undecided.length ? <Alert severity="danger">{t.decide.undecided(impact.undecided.length)}</Alert> : null}
      </div>
    );
  } else if (step === "summary") {
    body = (
      <div className="ex-stack">
        <Alert severity="success">{t.summary.done}</Alert>
        <Link href={`/transactions/imports/${draft.id}`} className="ex-btn ex-btn--primary">
          {t.summary.open}
        </Link>
      </div>
    );
  }

  const nextAction = () => {
    if (step === "period") return save({ period: { from, to } }, "header");
    if (step === "header") return save({ headerRow }, "columns");
    if (step === "columns") return save({ mapping }, "preview");
    if (step === "preview") return loadPlan("classify");
    if (step === "confirm") return apply();
    setStep(STEPS[idx + 1]!);
  };
  const canNext =
    !pending &&
    (step !== "period" || (!!from && !!to && from <= to)) &&
    (step !== "columns" || mappingOk) &&
    (step !== "confirm" || (confirmed && !!impact && !impact.undecided.length)) &&
    step !== "summary";

  return (
    <div className="fn-wizard">
      <ol className="fn-steps" aria-label={t.title}>
        {STEPS.map((k, i) => (
          <li key={k} className={`fn-step ${i === idx ? "fn-step--on" : ""} ${i < idx ? "fn-step--done" : ""}`}>
            <button type="button" disabled={i >= idx || i < 2 || step === "summary" || (i >= 6 && !preview)} onClick={() => setStep(k)}>
              <span className="fn-step__n">{i < idx ? <Check className="ex-ic ex-ic--sm" aria-hidden /> : i + 1}</span>
              {t.steps[k]}
            </button>
          </li>
        ))}
      </ol>
      <div className="fn-wizard__main">
        <div className="ex-card">
          <div className="ex-card__head">
            <span className="ex-card__title">
              {idx + 1}. {t.steps[step]}
            </span>
            <span className="ex-subtle" style={{ fontSize: 12 }}>
              {draft.sourceLabel} · {draft.fileName} · {t.stepOf(idx + 1, STEPS.length)}
            </span>
          </div>
          <div className="ex-card__body">{body}</div>
        </div>
        {error ? <Alert severity="danger">{error}</Alert> : null}
        {step !== "summary" ? (
          <div className="fn-wizard__nav">
            {idx > 2 ? (
              <Button variant="ghost" disabled={pending} onClick={() => setStep(STEPS[idx - 1]!)}>
                {t.back}
              </Button>
            ) : (
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    await deleteDraftAction(draft.id);
                    router.push("/transactions/imports");
                  })
                }
              >
                {t.detail.deleteDraft}
              </Button>
            )}
            <span style={{ flex: 1 }} />
            <Button variant="primary" disabled={!canNext} onClick={nextAction}>
              {step === "confirm" ? (pending ? t.confirm.applying : t.confirm.apply) : t.next}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function RowsTable({ rows, highlight, fig }: { rows: string[][]; highlight: number; fig: FigureTexts }) {
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="ex-table cm-raw">
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} style={i === highlight ? { background: "var(--brand-soft)", fontWeight: 600 } : undefined}>
              <td className="ex-subtle">{i + 1}</td>
              {r.slice(0, 10).map((cell, j) => (
                <td key={j}>
                  <RawText text={cell} t={fig} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LineCard({
  draftId,
  p,
  t,
  fig,
  day,
  sourceKind,
  opts,
  occurrences,
  decision,
  setDecision,
  rule,
  setRule,
}: {
  draftId: string;
  p: PlannedLine;
  t: ImportTexts;
  fig: FigureTexts;
  day: (d: string) => string;
  sourceKind: "bank" | "card";
  opts: WizardOptions;
  occurrences: Preview["occurrences"];
  decision: Decision | null;
  setDecision: (d: Decision | null) => void;
  rule: string | null;
  setRule: (r: string | null) => void;
}) {
  const { locale, level } = usePrivacy();
  const [open, setOpen] = useState(p.status === "ambiguous" || p.status === "review" || p.status === "duplicate");
  const [manual, setManual] = useState<{ transactionId: string; settlementId: string | null; date: string; amount: number }[] | null>(null);
  const money = (v: number) => (level === "visible" ? formatMoney(v, locale) : fig.masked);
  const occ = p.proposal.occurrence ? occurrences.find((o) => o.ruleId === p.proposal.occurrence!.ruleId && o.dueDate === p.proposal.occurrence!.dueDate) : null;
  // a loan movement needs its loan and its split: decided on the pending line's own screen (REAL-036), left « later » here
  const kinds = creatableKinds(p.line, sourceKind).filter((k) => k !== "loan" && (k !== "refund" || p.originals.length > 0));
  const createDefault = (kind: LineKind = kinds.includes(p.kind) ? p.kind : kinds[0]!): Decision => ({
    action: "create",
    kind,
    categoryId: kind === p.kind ? p.categoryId : null,
    merchantName: p.merchantId ? null : p.line.description.slice(0, 80),
    merchantId: p.merchantId,
    counterAccountId: null,
    linkedTo: p.originals.length === 1 ? (p.originals[0]!.transactionId ?? null) : null,
    linkedToRow: p.originals.length === 1 ? (p.originals[0]!.row ?? null) : null,
  });
  const reject = (txId: string) => {
    const r = decision && "reject" in decision ? (decision.reject ?? []) : [];
    if (!decision || decision.action === "bill" || decision.action === "bill-new") return;
    setDecision({ ...decision, reject: r.includes(txId) ? r.filter((x) => x !== txId) : [...r, txId] } as Decision);
  };
  const rejected = decision && "reject" in decision ? (decision.reject ?? []) : [];
  const cats = (kind: LineKind) => opts.categories.filter((x) => x.kind === (kind === "income" ? "income" : "expense"));
  const radio = (on: boolean, label: React.ReactNode, onPick: () => void, testid?: string) => (
    <label className={`cm-typeopt ${on ? "cm-typeopt--on" : ""}`} data-testid={testid}>
      <input type="radio" name={`d-${p.line.row}`} checked={on} onChange={onPick} />
      <span style={{ flex: 1 }}>{label}</span>
    </label>
  );
  const evidence = (cnd: PlannedLine["candidates"][number]) => (
    <span className="ex-row" style={{ gap: 4, flexWrap: "wrap" }}>
      {cnd.evidence.amount === "equal" ? <Badge tone="success">{t.evidence.amount}</Badge> : <Badge tone="warning">{t.evidence.amountDifferent(money(Math.abs(cnd.difference ?? 0)))}</Badge>}
      <Badge tone={cnd.evidence.dateDays === 0 ? "success" : "neutral"}>{cnd.evidence.dateDays === 0 ? t.evidence.sameDate : t.evidence.date(cnd.evidence.dateDays)}</Badge>
      <Badge tone={cnd.evidence.merchant === "other" ? "danger" : cnd.evidence.merchant === "none" ? "warning" : "success"}>
        {cnd.evidence.merchant === "alias"
          ? t.evidence.merchant
          : cnd.evidence.merchant === "counterparty"
            ? t.evidence.counterparty
            : cnd.evidence.merchant === "nature"
              ? t.evidence.nature
              : cnd.evidence.merchant === "other"
                ? t.evidence.otherMerchant
                : t.evidence.noMerchant}
      </Badge>
    </span>
  );
  const isMatch = (cnd: PlannedLine["candidates"][number]) =>
    !!decision && (decision.action === "match" || decision.action === "bill") && decision.transactionId === cnd.transactionId && decision.settlementId === cnd.settlementId;
  return (
    <div className={`fn-line ${p.status === "ambiguous" || p.status === "review" ? "fn-line--ambiguous" : ""} ${decision?.action === "ignore" ? "fn-line--ignore" : ""}`} data-testid="import-line" data-status={p.status} style={{ gridTemplateColumns: "28px minmax(0,1fr) auto auto" }}>
      <span className="fn-line__n">{p.line.row}</span>
      <button type="button" className="ov-linkish" onClick={() => setOpen(!open)} aria-expanded={open} style={{ minWidth: 0 }}>
        <b className="cm-raw">{p.line.description}</b>
        <span className="ex-subtle" style={{ display: "block", fontSize: 12 }}>
          {day(p.line.date)} · {t.kinds[p.kind]}
          {p.candidates.length ? ` · ${t.evidence.candidates(p.candidates.length)}` : ""}
        </span>
      </button>
      <Amount value={p.line.amount} t={fig} direction={p.line.amount > 0 ? "in" : undefined} />
      <Badge tone={STATUS_TONE[p.status]}>{p.status === "match" || p.status === "bill" ? <Link2 className="ex-ic ex-ic--sm" aria-hidden /> : p.status === "new" ? <Plus className="ex-ic ex-ic--sm" aria-hidden /> : p.status === "ambiguous" || p.status === "review" ? <CircleHelp className="ex-ic ex-ic--sm" aria-hidden /> : null}{t.statuses[p.status]}</Badge>
      {open && p.status !== "already" ? (
        <div className="ex-stack" style={{ gridColumn: "1 / -1", paddingInlineStart: 38, gap: 8 }}>
          {p.reason ? <Alert severity="warning">{t.decide.reasons[p.reason]}</Alert> : null}
          {p.deferredBefore ? <span className="ex-help">{t.decide.deferredBefore}</span> : null}
          {p.status === "duplicate" ? (
            <>
              <span className="ex-help">{t.decide.skipHelp}</span>
              {radio(decision?.action === "skip", <b>{t.decide.skip}</b>, () => setDecision({ action: "skip" }), "decide-skip")}
            </>
          ) : null}
          {p.candidates.map((cnd) => (
            <div key={`${cnd.transactionId}-${cnd.settlementId}`} className="ex-stack" style={{ gap: 4 }}>
              {radio(
                isMatch(cnd),
                <>
                  <b>{p.kind === "card_bill" ? t.decide.bill : t.decide.match}</b> {evidence(cnd)}
                </>,
                () =>
                  setDecision(
                    p.kind === "card_bill"
                      ? { action: "bill", transactionId: cnd.transactionId, settlementId: cnd.settlementId! }
                      : { action: "match", transactionId: cnd.transactionId, settlementId: cnd.settlementId, reject: rejected.filter((x) => x !== cnd.transactionId) },
                  ),
                "decide-match",
              )}
              {p.kind !== "card_bill" ? (
                <Checkbox checked={rejected.includes(cnd.transactionId)} onChange={() => reject(cnd.transactionId)}>
                  {rejected.includes(cnd.transactionId) ? t.decide.rejected : t.decide.reject}
                </Checkbox>
              ) : null}
            </div>
          ))}
          {p.kind !== "installment" ? (
            <div className="ex-stack" style={{ gap: 4 }}>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  const r = await manualCandidatesAction(draftId, p.line.row);
                  setManual(r.ok ? r.data : []);
                }}
              >
                {t.decide.manualSearch}
              </Button>
              {manual ? (
                manual.length ? (
                  <>
                    <span className="ex-help">{t.decide.manualHelp}</span>
                    {manual
                      .filter((m) => !p.candidates.some((cnd) => cnd.transactionId === m.transactionId && cnd.settlementId === m.settlementId))
                      .map((m) =>
                        radio(
                          !!decision && (decision.action === "match" || decision.action === "bill") && decision.transactionId === m.transactionId && decision.settlementId === m.settlementId,
                          t.decide.manual(day(m.date), money(m.amount)),
                          () =>
                            setDecision(
                              p.kind === "card_bill"
                                ? { action: "bill", transactionId: m.transactionId, settlementId: m.settlementId!, manual: true }
                                : { action: "match", transactionId: m.transactionId, settlementId: m.settlementId, manual: true },
                            ),
                          "decide-manual",
                        ),
                      )}
                  </>
                ) : (
                  <span className="ex-help">{t.decide.manualNone}</span>
                )
              ) : null}
            </div>
          ) : null}
          {p.proposal.occurrence && occ
            ? radio(decision?.action === "occurrence", <b>{t.decide.occurrence(occ.name, day(occ.dueDate))}</b>, () =>
                setDecision({ action: "occurrence", ruleId: occ.ruleId, dueDate: occ.dueDate, components: null }),
              )
            : null}
          {decision?.action === "occurrence" && occ?.kind === "loan_pay" ? <Components t={t} decision={decision} setDecision={setDecision} /> : null}
          {p.kind === "card_bill" && (p.status === "bill-new" || p.reason === "card" || p.status === "ambiguous")
            ? opts.cards
                .filter((x) => x.deferred)
                .map((card) =>
                  radio(
                    decision?.action === "bill-new" && decision.cardId === card.id,
                    <>
                      <b>{t.decide.billNew(card.label)}</b>
                      {p.proposal.cardId === card.id && p.proposal.attach?.length ? <span className="ex-subtle" style={{ display: "block", fontSize: 12 }}>{t.decide.attach(p.proposal.attach.length)}</span> : null}
                    </>,
                    () => setDecision({ action: "bill-new", cardId: card.id, attach: p.proposal.cardId === card.id ? (p.proposal.attach ?? []) : [] }),
                  ),
                )
            : null}
          {p.kind !== "card_bill" && p.kind !== "installment" && kinds.length
            ? radio(decision?.action === "create", <b>{t.decide.create}</b>, () => setDecision(createDefault()), "decide-create")
            : null}
          {decision?.action === "create" ? (
            <div className="cm-form">
              <Field label={t.decide.kind}>
                <Select aria-label={t.decide.kind} value={decision.kind} onChange={(v) => setDecision(createDefault(v as LineKind))} options={kinds.map((k) => ({ key: k, label: sourceKind === "card" && k === "transfer" ? t.cardWithdrawal : t.kinds[k] }))} />
              </Field>
              {NEEDS_CATEGORY.has(decision.kind) ? (
                <Field label={t.decide.category}>
                  <Select
                    aria-label={t.decide.category}
                    value={decision.categoryId ?? ""}
                    onChange={(v) => setDecision({ ...decision, categoryId: v || null })}
                    options={[{ key: "", label: "—" }, ...cats(decision.kind).map((x) => ({ key: x.id, label: x.label }))]}
                  />
                </Field>
              ) : null}
              {decision.kind !== "transfer" && !decision.merchantId ? (
                <Field label={t.decide.merchant}>
                  <TextInput value={decision.merchantName ?? ""} onChange={(v) => setDecision({ ...decision, merchantName: v || null })} />
                </Field>
              ) : null}
              {decision.kind === "transfer" ? (
                <Field label={t.decide.counterAccount}>
                  <Select
                    aria-label={t.decide.counterAccount}
                    value={decision.counterAccountId ?? ""}
                    onChange={(v) => setDecision({ ...decision, counterAccountId: v || null })}
                    options={[{ key: "", label: "—" }, ...opts.accounts.map((a) => ({ key: a.id, label: a.label }))]}
                  />
                </Field>
              ) : null}
              {decision.kind === "refund" ? (
                <Field label={t.decide.original}>
                  <Select
                    aria-label={t.decide.original}
                    value={decision.linkedToRow ? `row:${decision.linkedToRow}` : decision.linkedTo ? `tx:${decision.linkedTo}` : ""}
                    onChange={(v) => setDecision({ ...decision, linkedTo: v.startsWith("tx:") ? v.slice(3) : null, linkedToRow: v.startsWith("row:") ? Number(v.slice(4)) : null })}
                    options={[
                      { key: "", label: "—" },
                      ...p.originals.map((o) => (o.row !== undefined ? { key: `row:${o.row}`, label: `${t.decide.originalRow(o.row)} · ${day(o.date)} · ${money(o.amount)}` } : { key: `tx:${o.transactionId}`, label: `${day(o.date)} · ${money(o.amount)}` })),
                    ]}
                  />
                </Field>
              ) : null}
            </div>
          ) : null}
          {radio(decision?.action === "later", t.decide.later, () => setDecision({ action: "later", reject: rejected }), "decide-later")}
          {radio(decision?.action === "ignore", t.decide.ignore, () => setDecision({ action: "ignore", reject: rejected }), "decide-ignore")}
          {decision && (decision.action === "create" || decision.action === "match") ? (
            <div className="ex-stack" style={{ gap: 4 }}>
              <Checkbox checked={rule !== null} onChange={(v) => setRule(v ? nameKey(p.line.description).split(" ").slice(0, 3).join(" ") : null)}>
                {t.decide.rule}
              </Checkbox>
              {rule !== null ? (
                <Field label={t.decide.rulePattern} help={t.decide.ruleHelp}>
                  <TextInput value={rule} onChange={setRule} />
                </Field>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Components({ t, decision, setDecision }: { t: ImportTexts; decision: Extract<Decision, { action: "occurrence" }>; setDecision: (d: Decision) => void }) {
  const [v, setV] = useState({ principal: "", interest: "", fees: "" });
  const update = (k: keyof typeof v, x: string) => {
    const next = { ...v, [k]: x };
    setV(next);
    const p = parseShekels(next.principal || "0");
    const i = parseShekels(next.interest || "0");
    const f = parseShekels(next.fees || "0");
    setDecision({ ...decision, components: p !== null && i !== null && f !== null ? { principal: p, interest: i, fees: f } : null });
  };
  return (
    <div className="cm-form" aria-label={t.decide.components}>
      {(["principal", "interest", "fees"] as const).map((k) => (
        <Field key={k} label={t.decide[k]}>
          <TextInput value={v[k]} onChange={(x) => update(k, x)} inputMode="decimal" />
        </Field>
      ))}
    </div>
  );
}
