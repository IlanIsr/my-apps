"use client";

/**
 * A pending statement line reconciled on its own (FW-09): the line as read
 * (and its original cells) on one side, the possible operations on the
 * other with their criteria — amount, days apart, merchant evidence — the
 * same candidates and rules as an import. Match, create or ignore; the
 * server re-plans the line and refuses a stale view, then the line joins
 * its import (undoing the import undoes it). No re-import.
 */

import { ArrowLeft, ChevronLeft, ChevronRight, CircleCheck, FilePlus2, FileText, Link2 } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";

import { formatDay, formatMoney, plural } from "@/domain/format";
import { type Decision, NEEDS_CATEGORY } from "@/domain/imports/impact";
import type { LineKind } from "@/domain/imports/plan";
import type { pendingLineView } from "@/server/imports";

import { parseShekels } from "@/domain/money";

import { useImportTexts } from "../../../_ui/import-texts";
import { Button, Field, Select, TextInput } from "../../../_ui/controls";
import { Alert, Badge, ConfirmDialog } from "../../../_ui/feedback";
import { PageHeader } from "../../../_ui/PageHeader";
import { Amount, type FigureTexts, RawText, usePrivacy } from "../../../_ui/privacy";
import { Section } from "../../../_ui/Section";
import { useToast } from "../../../_ui/Toast";
import { assignPendingLineLoanAction, resolvePendingLineAction } from "../actions";
import { useAppRouter } from "../../../_ui/navigation";

type View = Awaited<ReturnType<typeof pendingLineView>>;

/** Where the line stands in the list it was opened from (same filters, same order): REAL-037. */
export interface PendingNav {
  /** The list's filters as a query string (`?source=…`), empty when none. */
  query: string;
  index: number | null;
  total: number;
  previous: string | null;
  next: string | null;
}

export function PendingLineView({ view, today, fig, cancel, nav, categories }: { view: View; today: string; fig: FigureTexts; cancel: string; nav: PendingNav; categories: { id: string; label: string; kind: string }[] }) {
  const t = useImportTexts();
  const p = t.pendingLines;
  const { locale, level } = usePrivacy();
  // a figure inside a select's label follows the privacy level too
  const money = (v: number) => (level === "visible" ? formatMoney(v, locale) : fig.masked);
  const router = useAppRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const kinds = view.kinds;
  // D-044: a debit attached to a loan is completed as that loan's repayment — the form opens on it
  const assigned = view.assigned;
  const [kind, setKind] = useState<LineKind | "">(assigned && kinds.includes("loan") ? "loan" : (kinds[0] ?? ""));
  const wanted = kind === "income" || kind === "reimbursement" ? "income" : "expense";
  const cats = categories.filter((c) => c.kind === wanted);
  const [category, setCategory] = useState("");
  const [counter, setCounter] = useState("");
  const [original, setOriginal] = useState(view.originals.length === 1 ? view.originals[0]!.transactionId : "");
  const [loan, setLoan] = useState(assigned?.commitmentId ?? (view.loans.length === 1 ? view.loans[0]!.id : ""));
  const [split, setSplit] = useState({ principal: "", interest: "", fees: "" });
  const [ignoring, setIgnoring] = useState(false);
  const day = (d: string) => formatDay(d, locale, { today, year: true });
  const l = view.line;
  const debit = l.amount < 0;
  // a repayment is principal + interest + fees = the debit, to the agora; an empty interest or fee is 0, an empty principal is not
  const part = (v: string, emptyIsZero: boolean) => (v.trim() ? parseShekels(v) : emptyIsZero ? 0 : null);
  const parts = { principal: part(split.principal, false), interest: part(split.interest, true), fees: part(split.fees, true) };
  const valid = parts.principal !== null && parts.interest !== null && parts.fees !== null && parts.principal >= 0 && parts.interest >= 0 && parts.fees >= 0;
  const left = valid ? Math.abs(l.amount) - (parts.principal! + parts.interest! + parts.fees!) : null;
  const needsCategory = kind !== "" && NEEDS_CATEGORY.has(kind);
  const ready =
    kind === "" ? false : needsCategory ? !!category : kind === "transfer" ? !!counter : kind === "refund" ? !!original : kind === "loan" ? !!loan && (!debit || left === 0) : false;
  const listHref = `/transactions/imports${nav.query}#pending`;
  const lineHref = (id: string) => `/transactions/imports/lines/${id}${nav.query}`;

  const resolve = (decision: Decision) =>
    start(async () => {
      setError(null);
      const r = await resolvePendingLineAction(l.id, { token: view.token, decision });
      if (!r.ok) return setError(r.error);
      if (r.data.kind === "stale") {
        setError(p.stale);
        router.refresh();
        return;
      }
      toast(p.done[r.data.outcome]);
      // on to the next pending line of the same list — shown, never decided for the user (REAL-037)
      router.push(nav.next ? lineHref(nav.next) : listHref);
    });
  const attach = (commitmentId: string | null) =>
    start(async () => {
      setError(null);
      const r = await assignPendingLineLoanAction(l.id, commitmentId);
      if (!r.ok) return setError(r.error);
      toast(commitmentId ? p.assignDone : p.detachDone);
      router.refresh();
    });
  const estimate = kind === "loan" && debit ? (view.loans.find((x) => x.id === loan)?.interestEstimate ?? null) : null;
  const create = () => {
    if (!kind || !ready) return;
    resolve({
      action: "create",
      kind,
      categoryId: needsCategory ? category : null,
      merchantName: null,
      merchantId: null,
      counterAccountId: kind === "transfer" ? counter : null,
      ...(kind === "refund" ? { linkedTo: original } : {}),
      ...(kind === "loan" ? { commitmentId: loan, components: debit ? { principal: parts.principal!, interest: parts.interest!, fees: parts.fees! } : null } : {}),
    });
  };

  const raw = Array.isArray(l.raw) ? (l.raw as unknown[]).map(String) : [];
  return (
    <div className="ov-page" aria-busy={pending || undefined}>
      <PageHeader band={false} crumbs={<Link href={listHref}>{p.crumb}</Link>} title={p.pageTitle} description={p.help} />
      <nav className="ex-toolbar ex-toolbar--plain" aria-label={p.navLabel} data-testid="pending-nav">
        <Link className="ex-btn ex-btn--secondary" href={listHref}>
          <ArrowLeft className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
          {p.back}
        </Link>
        <span className="ex-subtle" style={{ flex: 1 }} role="status">
          {nav.index ? p.position(nav.index, nav.total) : p.outOfList}
          {nav.query ? ` · ${p.filtered}` : ""}
        </span>
        {nav.previous ? (
          <Link className="ex-btn ex-btn--secondary" href={lineHref(nav.previous)}>
            <ChevronLeft className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
            {p.previous}
          </Link>
        ) : null}
        {nav.next ? (
          <Link className="ex-btn ex-btn--secondary" href={lineHref(nav.next)}>
            {p.next}
            <ChevronRight className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
          </Link>
        ) : null}
      </nav>
      {error ? <Alert severity="danger">{error}</Alert> : null}
      <div className="pl-grid" data-testid="pending-line">
        <section className="ex-card" aria-labelledby="pl-line">
          <div className="ex-card__head">
            <span className="ex-card__title" id="pl-line">
              <FileText className="ex-ic ex-ic--sm" aria-hidden /> {p.line}
            </span>
          </div>
          <div className="ex-card__body">
            <dl className="pl-kv">
              <dt>{p.source}</dt>
              <dd>
                <Link href={`/transactions/imports/${view.batch.id}`}>{view.batch.fileName}</Link>
              </dd>
              <dt>{p.label}</dt>
              <dd>
                <bdi dir="auto">
                  <b>{l.description}</b>
                </bdi>
              </dd>
              <dt>{p.kindRead}</dt>
              <dd>{p.kindGuess(t.kinds[l.kind as LineKind] ?? l.kind)}</dd>
              <dt>{p.charge}</dt>
              <dd>{day(l.date)}{l.chargeDate && l.chargeDate !== l.date ? ` → ${day(l.chargeDate)}` : ""}</dd>
              <dt>{p.amount}</dt>
              <dd className="pl-amount">
                <Amount value={l.amount} t={fig} />
              </dd>
              {l.details ? (
                <>
                  <dt>{p.details}</dt>
                  <dd>
                    <bdi dir="auto">{l.details}</bdi>
                  </dd>
                </>
              ) : null}
              {l.categoryText ? (
                <>
                  <dt>{p.category}</dt>
                  <dd>
                    <bdi dir="auto">{l.categoryText}</bdi>
                  </dd>
                </>
              ) : null}
              {l.reference ? (
                <>
                  <dt>{p.reference}</dt>
                  <dd className="ex-ltr">{l.reference}</dd>
                </>
              ) : null}
            </dl>
            {raw.length ? (
              <details style={{ marginTop: 8 }}>
                <summary className="ex-subtle">{p.raw}</summary>
                <ol className="pl-raw">
                  {raw.map((cell, i) => (
                    <li key={i}>
                      <RawText text={cell} t={fig} />
                    </li>
                  ))}
                </ol>
              </details>
            ) : null}
          </div>
        </section>
        <section className="ex-card" aria-labelledby="pl-cand">
          <div className="ex-card__head">
            <span className="ex-card__title" id="pl-cand">
              <Link2 className="ex-ic ex-ic--sm" aria-hidden /> {p.candidates}
            </span>
          </div>
          <div className="ex-card__body ex-stack">
            <span className="ex-help">{p.candidatesHelp}</span>
            {view.candidates.length === 0 ? <p className="ex-subtle">{p.noCandidates}</p> : null}
            <ul className="ex-stack" style={{ listStyle: "none", margin: 0, padding: 0, gap: 8 }}>
              {view.candidates.map((c) => (
                <li key={`${c.transactionId}-${c.settlementId}`} className="pl-cand" data-testid="pending-candidate">
                  <div className="pl-cand__main">
                    <b>
                      <bdi dir="auto">{c.merchant ?? c.note ?? "—"}</bdi>
                    </b>
                    <span className="ex-subtle">
                      {c.date ? day(c.date) : ""}
                      {c.settlementDate && c.settlementDate !== c.date ? ` → ${day(c.settlementDate)}` : ""}
                    </span>
                    <span className="pl-crit">
                      <Badge tone={c.evidence.amount === "equal" ? "success" : "warning"}>{c.evidence.amount === "equal" ? p.amountEqual : p.amountDifferent}</Badge>
                      <Badge tone={c.evidence.dateDays === 0 ? "success" : "neutral"}>{plural(p.days, { n: c.evidence.dateDays }, locale)}</Badge>
                      <Badge tone={c.evidence.merchant === "other" ? "warning" : "neutral"}>{p.evidence[c.evidence.merchant]}</Badge>
                      {c.strong ? <Badge tone="brand" icon={<CircleCheck className="ex-ic ex-ic--sm" aria-hidden />}>{p.strong}</Badge> : null}
                    </span>
                  </div>
                  <span className="pl-cand__amt">{c.amount !== null ? <Amount value={c.amount} t={fig} /> : null}</span>
                  <Button variant="primary" size="sm" disabled={pending || !!assigned} onClick={() => resolve({ action: "match", transactionId: c.transactionId, settlementId: c.settlementId })}>
                    {p.match}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>
      <div style={{ height: 12 }} />
      <Section id="imp:pl-create" title={p.create} iconNode={<FilePlus2 className="ex-ic ex-ic--sm" aria-hidden />} data-testid="pending-create">
        <div className="ex-stack">
          <span className="ex-help">{p.createHelp}</span>
          {kinds.length ? (
            <>
              {assigned ? (
                <Alert
                  severity="info"
                  title={p.assignedTitle(assigned.name)}
                  data-testid="pending-assigned"
                  actions={
                    <Button size="sm" variant="ghost" disabled={pending} onClick={() => attach(null)}>
                      {p.detach}
                    </Button>
                  }
                >
                  {p.assignedText}
                </Alert>
              ) : null}
              <div className="ex-toolbar ex-toolbar--plain">
                <Field label={p.kind}>
                  <Select aria-label={p.kind} value={kind} onChange={(v) => (setKind(v as LineKind), setCategory(""))} options={(assigned ? kinds.filter((k) => k === "loan") : kinds).map((k) => ({ key: k, label: k === "loan" ? (debit ? p.loanRepayment : p.loanProceeds) : t.kinds[k] }))} />
                </Field>
                {needsCategory ? (
                  <Field label={p.categoryPick}>
                    <Select aria-label={p.categoryPick} value={category} onChange={setCategory} placeholder={p.categoryPick} options={cats.map((c) => ({ key: c.id, label: c.label }))} />
                  </Field>
                ) : null}
                {kind === "transfer" ? (
                  <Field label={debit ? p.transferTo : p.transferFrom}>
                    <Select aria-label={debit ? p.transferTo : p.transferFrom} value={counter} onChange={setCounter} placeholder={p.accountPick} options={view.accounts.map((a) => ({ key: a.id, label: a.name }))} />
                  </Field>
                ) : null}
                {kind === "refund" ? (
                  <Field label={p.original}>
                    <Select aria-label={p.original} value={original} onChange={setOriginal} placeholder={p.originalPick} options={view.originals.map((o) => ({ key: o.transactionId, label: `${day(o.date)} · ${money(Math.abs(o.amount))}` }))} />
                  </Field>
                ) : null}
                {kind === "loan" ? (
                  <Field label={p.loan}>
                    <Select aria-label={p.loan} value={loan} onChange={setLoan} placeholder={p.loanPick} options={view.loans.filter((x) => !assigned || x.id === assigned.commitmentId).map((x) => ({ key: x.id, label: x.name }))} />
                  </Field>
                ) : null}
                {kind === "loan" && debit ? (
                  <>
                    <Field label={p.principal}>
                      <TextInput inputMode="decimal" value={split.principal} onChange={(v) => setSplit({ ...split, principal: v })} />
                    </Field>
                    <Field label={p.interest}>
                      <TextInput inputMode="decimal" value={split.interest} onChange={(v) => setSplit({ ...split, interest: v })} />
                    </Field>
                    <Field label={p.fees}>
                      <TextInput inputMode="decimal" value={split.fees} onChange={(v) => setSplit({ ...split, fees: v })} />
                    </Field>
                  </>
                ) : null}
                <Button variant="primary" disabled={pending || !ready} onClick={create}>
                  {p.createButton}
                </Button>
                {kind === "loan" && debit && view.assignable && !assigned ? (
                  <Button variant="secondary" disabled={pending || !loan} onClick={() => attach(loan)} data-testid="pending-assign">
                    {p.assign}
                  </Button>
                ) : null}
              </div>
              {kind === "loan" && debit ? (
                <Alert severity={left === 0 ? "success" : "info"} quiet data-testid="split-state">
                  {left === null ? p.splitHelp : left === 0 ? p.splitExact : <>{p.splitLeft} <Amount value={left} t={fig} sign="always" /></>}
                  <div className="ex-subtle" style={{ fontSize: 12, marginTop: 4 }}>
                    {assigned ? null : view.assignable ? p.assignHelp : p.splitUnknown}
                  </div>
                  {estimate !== null ? (
                    <div className="ex-subtle" style={{ fontSize: 12, marginTop: 4 }} data-testid="interest-estimate">
                      {p.interestEstimate} <Amount value={estimate} t={fig} estimated /> — {p.interestEstimateNote}
                    </div>
                  ) : null}
                </Alert>
              ) : null}
              {kind === "loan" && !debit ? <span className="ex-help">{p.proceedsHelp}</span> : null}
              {kind === "transfer" && view.accounts.length === 0 ? <span className="ex-help">{p.noOtherAccount}</span> : null}
              {kind === "loan" && view.loans.length === 0 ? <span className="ex-help">{p.noLoan}</span> : null}
            </>
          ) : (
            <span className="ex-subtle">{p.matchOnly}</span>
          )}
          <span className="ex-subtle" style={{ fontSize: 12 }}>
            {p.limited}
          </span>
        </div>
      </Section>
      <div className="ex-row" style={{ gap: 8, marginTop: 12, justifyContent: "flex-end" }}>
        <Button variant="ghost" disabled={pending || !!assigned} onClick={() => setIgnoring(true)}>
          {p.ignore}
        </Button>
      </div>
      <ConfirmDialog
        isOpen={ignoring}
        onClose={() => setIgnoring(false)}
        title={p.ignore}
        description={p.ignoreHelp}
        confirmLabel={p.ignore}
        cancelLabel={cancel}
        onConfirm={() => {
          setIgnoring(false);
          resolve({ action: "ignore" });
        }}
      />
    </div>
  );
}
