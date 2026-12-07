"use client";

/**
 * A pending statement line reconciled on its own (FW-09): the line as read
 * (and its original cells) on one side, the possible operations on the
 * other with their criteria — amount, days apart, merchant evidence — the
 * same candidates and rules as an import. Match, create or ignore; the
 * server re-plans the line and refuses a stale view, then the line joins
 * its import (undoing the import undoes it). No re-import.
 */

import { CircleCheck, FileText, Link2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { formatDay, plural } from "@/domain/format";
import type { Decision } from "@/domain/imports/impact";
import type { LineKind } from "@/domain/imports/plan";
import type { pendingLineView } from "@/server/imports";

import { useImportTexts } from "../../../_ui/import-texts";
import { Button, Field, Select } from "../../../_ui/controls";
import { Alert, Badge, ConfirmDialog } from "../../../_ui/feedback";
import { PageHeader } from "../../../_ui/PageHeader";
import { Amount, type FigureTexts, RawText, usePrivacy } from "../../../_ui/privacy";
import { useToast } from "../../../_ui/Toast";
import { resolvePendingLineAction } from "../actions";

type View = Awaited<ReturnType<typeof pendingLineView>>;

export function PendingLineView({ view, today, fig, cancel, kinds, categories }: { view: View; today: string; fig: FigureTexts; cancel: string; kinds: LineKind[]; categories: { id: string; label: string; kind: string }[] }) {
  const t = useImportTexts();
  const p = t.pendingLines;
  const { locale } = usePrivacy();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<LineKind | "">(kinds[0] ?? "");
  const wanted = kind === "income" || kind === "reimbursement" ? "income" : "expense";
  const cats = categories.filter((c) => c.kind === wanted);
  const [category, setCategory] = useState("");
  const [ignoring, setIgnoring] = useState(false);
  const day = (d: string) => formatDay(d, locale, { today, year: true });
  const l = view.line;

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
      router.push("/transactions/imports#pending");
    });

  const raw = Array.isArray(l.raw) ? (l.raw as unknown[]).map(String) : [];
  return (
    <div className="ov-page" aria-busy={pending || undefined}>
      <PageHeader band={false} crumbs={<Link href="/transactions/imports">{p.crumb}</Link>} title={p.pageTitle} description={p.help} />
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
              <dt>{p.kind}</dt>
              <dd>{t.kinds[l.kind as LineKind] ?? l.kind}</dd>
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
                  <Button variant="primary" size="sm" disabled={pending} onClick={() => resolve({ action: "match", transactionId: c.transactionId, settlementId: c.settlementId })}>
                    {p.match}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>
      <section className="ex-card" style={{ marginTop: 12 }} aria-labelledby="pl-create">
        <div className="ex-card__head">
          <span className="ex-card__title" id="pl-create">
            {p.create}
          </span>
        </div>
        <div className="ex-card__body ex-stack">
          <span className="ex-help">{p.createHelp}</span>
          {kinds.length ? (
            <div className="ex-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
              <Field label={p.kind}>
                <Select aria-label={p.kind} value={kind} onChange={(v) => (setKind(v as LineKind), setCategory(""))} options={kinds.map((k) => ({ key: k, label: t.kinds[k] }))} />
              </Field>
              <Field label={p.categoryPick}>
                <Select aria-label={p.categoryPick} value={category} onChange={setCategory} placeholder={p.categoryPick} options={cats.map((c) => ({ key: c.id, label: c.label }))} />
              </Field>
              <Button variant="secondary" disabled={pending || !kind || !category} onClick={() => kind && resolve({ action: "create", kind, categoryId: category, merchantName: null, merchantId: null, counterAccountId: null })}>
                {p.createButton}
              </Button>
            </div>
          ) : null}
          <span className="ex-subtle" style={{ fontSize: 12 }}>
            {p.limited}
          </span>
        </div>
      </section>
      <div className="ex-row" style={{ gap: 8, marginTop: 12, justifyContent: "flex-end" }}>
        <Button variant="ghost" disabled={pending} onClick={() => setIgnoring(true)}>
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
