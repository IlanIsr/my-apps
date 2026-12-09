"use client";

/**
 * A receipt (design `COM_PAGES.receipt`): its type and financial effects,
 * its lines with paid and effective prices, the category split and the
 * linked transaction; changing its type or deleting it asks an explicit
 * decision about the transaction, with the impact shown first (spec §17.6).
 */

import { Pencil, Receipt, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { formatDay, formatMoney, merchantStoreLabel } from "@/domain/format";
import type { FinalizeError, ReceiptKind } from "@/domain/receipts";
import { operationHref } from "@/domain/stats/drill";

import { useCommerceTexts } from "../../_ui/commerce-texts";
import { Button, Checkbox, Select } from "../../_ui/controls";
import { Alert, Badge, ConfirmDialog } from "../../_ui/feedback";
import { Amount, type FigureTexts, usePrivacy } from "../../_ui/privacy";
import { useToast } from "../../_ui/Toast";
import type { CommonTexts } from "../../settings/_components/common";
import { Kpi, PageHead } from "../../statistics/finances/_components/head";
import { conversionImpactAction, convertReceiptAction, deleteReceiptAction } from "../actions";
import { KindBadge } from "./StoresView";
import { useAppRouter } from "../../_ui/navigation";

export interface DetailData {
  id: string;
  revision: number;
  kind: ReceiptKind;
  status: "draft" | "final";
  source: "manual" | "photo" | "text" | "legacy";
  date: string | null;
  store: string | null;
  merchant: string | null;
  merchantId: string | null;
  payer: string | null;
  note: string | null;
  totals: { itemsTotal: number; adjustments: number; total: number };
  globalDiscount: number;
  declaredTotal: number | null;
  errors: FinalizeError[];
  items: {
    id: string;
    kind: "item" | "adjustment";
    productId: string | null;
    product: string | null;
    label: string;
    unit: "unit" | "kg";
    quantityMilli: number;
    unitPrice: number;
    discount: number;
    deposit: number;
    paid: number | null;
    effectivePrice: number | null;
    category: string | null;
    promo: string | null;
  }[];
  allocations: { category: string; amount: number }[];
  transaction: { id: string; amount: number; date: string; cashRounding: number } | null;
}

type Impact = Extract<Awaited<ReturnType<typeof conversionImpactAction>>, { ok: true }>["data"];
type Decision = "detach" | "delete" | "new" | "link" | "keep" | null;

export function ReceiptDetail({ d, c, fig, today, payments }: { d: DetailData; c: CommonTexts; fig: FigureTexts; today: string; payments: { value: string; label: string }[] }) {
  const t = useCommerceTexts();
  const x = t.detail;
  const router = useAppRouter();
  const toast = useToast();
  const { locale, level } = usePrivacy();
  const [convertTo, setConvertTo] = useState<ReceiptKind | null>(null);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [decision, setDecision] = useState<Decision>(null);
  const [linkId, setLinkId] = useState<string>("");
  const [payer, setPayer] = useState("");
  const [payment, setPayment] = useState("");
  const [resolved, setResolved] = useState<{ refunds: boolean; occurrence: boolean; envelope: boolean }>({ refunds: false, occurrence: false, envelope: false });
  const [removing, setRemoving] = useState(false);
  const [removeDecision, setRemoveDecision] = useState<"detach" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const day = (v: string | null) => (v ? formatDay(v, locale, { today, year: true }) : "—");
  const qty = (m: number, unit: "unit" | "kg") => (unit === "kg" ? `${(m / 1000).toLocaleString(locale)} kg` : (m / 1000).toLocaleString(locale));

  async function openConvert(to: ReceiptKind) {
    setError(null);
    setDecision(null);
    setLinkId("");
    setPayment("");
    setResolved({ refunds: false, occurrence: false, envelope: false });
    setConvertTo(to);
    setImpact(null);
    const r = await conversionImpactAction(d.id, to);
    if (!r.ok) return setError(c.errors[r.error]);
    setImpact(r.data);
  }

  async function confirmConvert() {
    if (!convertTo) return;
    setError(null);
    const body =
      d.status === "draft"
        ? { transaction: "none" as const }
        : decision === "detach"
          ? { transaction: "detach" as const }
          : decision === "delete"
            ? { transaction: "delete" as const }
            : decision === "link"
              ? { transaction: "link" as const, transactionId: linkId }
              : decision === "keep"
                ? {
                    transaction: "keep" as const,
                    payer: convertTo === "third_party" ? payer.trim() || null : null,
                    payment: convertTo === "personal" ? payment || null : null,
                    resolutions: {
                      ...(resolved.refunds ? { refunds: "detach" as const } : {}),
                      ...(resolved.occurrence ? { occurrence: "unlink" as const } : {}),
                      ...(resolved.envelope ? { envelope: "clear" as const } : {}),
                    },
                  }
                : { transaction: "new" as const, payer: convertTo === "third_party" ? payer.trim() || null : null };
    const r = await convertReceiptAction(d.id, d.revision, convertTo, body);
    if (!r.ok) return setError(c.errors[r.error]);
    toast(x.convert.done);
    setConvertTo(null);
    router.refresh();
  }

  async function confirmRemove() {
    setError(null);
    const r = await deleteReceiptAction(d.id, d.revision, d.transaction ? removeDecision : null);
    if (!r.ok) return setError(c.errors[r.error]);
    toast(x.remove.done);
    router.push("/commerce/stores?view=receipts");
    router.refresh();
  }

  // the decisions this change needs (none is preselected)
  const from = d.kind;
  const needs: Decision[] =
    d.status === "draft" ? [] : convertTo === "external" ? ["detach", "delete"] : from === "external" ? ["new", "link"] : ["keep"];
  const cf = impact?.conflicts ?? null;
  const unresolved = !!cf && ((cf.refunds.length > 0 && !resolved.refunds) || (!!cf.occurrence && !resolved.occurrence) || (cf.envelope && !resolved.envelope) || cf.reconciled);
  const ready =
    d.status === "draft" ||
    (decision !== null &&
      (decision !== "link" || !!linkId) &&
      (convertTo !== "third_party" || (decision !== "new" && decision !== "keep") || from === "third_party" || !!payer.trim()) &&
      (decision !== "keep" || convertTo !== "personal" || !!payment) &&
      (decision !== "keep" || !unresolved));
  const fin = !!impact?.transaction || (convertTo !== "external" && d.status === "final");
  const effect = (row: keyof typeof x.convert.rows) => {
    if (!convertTo || d.status === "draft") return x.convert.none;
    if (row === "prices") return x.convert.kept;
    if (convertTo === "external") return decision === "detach" ? x.convert.kept : decision === "delete" ? x.convert.removed : "—";
    if (from === "external") return decision === "link" ? x.convert.kept : decision === "new" ? x.convert.created : "—";
    // personal ↔ third party: the funding changes
    return row === "expenses" || row === "budgets" || row === "envelopes" || row === "accounts" ? (convertTo === "personal" ? x.convert.created : x.convert.removed) : x.convert.kept;
  };

  return (
    <div className="ov-page cm-page">
      <PageHead
        back={{ href: "/commerce/stores?view=receipts", label: t.crumbs.receipts }}
        crumbs={[t.crumbs.commerce, t.crumbs.receipts]}
        title={d.store ? (merchantStoreLabel(d.merchant, d.store) ?? d.store) : t.receipts.unknownStore}
        icon={Receipt}
        badges={
          <>
            <KindBadge kind={d.kind} />
            {d.status === "draft" ? <Badge tone="warning">{t.receipts.status.draft}</Badge> : null}
          </>
        }
        sub={`${day(d.date)} · ${t.receipts.sources[d.source]}${d.payer ? ` · ${t.editor.payer} ${d.payer}` : ""}`}
        actions={
          <>
            <Link className="ex-btn ex-btn--secondary ex-btn--sm" href={`/commerce/receipts/${d.id}/edit`}>
              <Pencil className="ex-ic ex-ic--sm" aria-hidden />
              {x.edit}
            </Link>
            <Select
              aria-label={x.changeType}
              value=""
              onChange={(v) => v && void openConvert(v as ReceiptKind)}
              options={[{ key: "", label: x.changeType }, ...(["personal", "third_party", "external"] as const).filter((k) => k !== d.kind).map((k) => ({ key: k, label: t.receipts.kinds[k] }))]}
            />
            <Button size="sm" variant="ghost" icon={<Trash2 className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setRemoving(true)}>
              {x.delete}
            </Button>
          </>
        }
      />

      {d.status === "draft" && d.errors.length ? (
        <Alert severity="warning" title={x.draftErrors}>
          <ul style={{ margin: 0, paddingInlineStart: 18 }}>
            {d.errors.map((e) => (
              <li key={e}>{t.editor.errors[e]}</li>
            ))}
          </ul>
          <span className="ex-subtle">{x.finalizeHint}</span>
        </Alert>
      ) : null}

      <div className="cm-kpis">
        <Kpi
          label={x.kpis.total}
          value={<Amount value={d.totals.total} t={fig} direction={d.kind === "external" ? "neutral" : undefined} />}
          meta={
            d.declaredTotal !== null ? (
              <>
                {t.editor.totals.declared} : <Amount value={d.declaredTotal} t={fig} />
              </>
            ) : undefined
          }
        />
        <Kpi label={x.kpis.items} value={d.items.filter((i) => i.kind === "item").length} />
        <Kpi label={x.kpis.discounts} value={<Amount value={d.items.reduce((s, i) => s + i.discount, 0) + d.globalDiscount} t={fig} />} />
        <Kpi
          label={x.kpis.transaction}
          value={d.transaction ? <Amount value={d.transaction.amount} t={fig} /> : t.receipts.noTransaction}
          meta={
            d.transaction ? (
              <Link href={operationHref(d.transaction.id)} className="ex-btn ex-btn--link ex-btn--sm">
                {x.openTransaction}
              </Link>
            ) : undefined
          }
        />
      </div>

      <div className="cm-grid">
        <section className="ex-card cm-span2">
          <div className="ex-card__head">
            <span className="ex-card__title">{x.lines}</span>
          </div>
          <div className="ex-card__body" style={{ padding: 0, overflowX: "auto" }}>
            <table className="ex-table cm-table">
              <thead>
                <tr>
                  <th>{x.cols.item}</th>
                  <th className="num">{x.cols.quantity}</th>
                  <th className="num">{x.cols.unitPrice}</th>
                  <th className="num">{x.cols.discount}</th>
                  <th className="num">{x.cols.paid}</th>
                  <th className="num">{x.cols.effective}</th>
                  <th>{x.cols.category}</th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((i) => (
                  <tr key={i.id} data-testid="receipt-item">
                    <td>
                      {i.productId ? <Link href={`/commerce/products/${i.productId}`}>{i.product ?? i.label}</Link> : <span>{i.kind === "adjustment" ? `${x.adjustment} · ${i.label}` : i.label}</span>}
                      {i.product && i.product !== i.label ? <div className="ex-subtle cm-raw">{i.label}</div> : null}
                      {i.promo ? <div className="cm-promo">{`${x.promo} · ${i.promo}`}</div> : null}
                    </td>
                    <td className="num">{i.kind === "item" ? qty(i.quantityMilli, i.unit) : "—"}</td>
                    <td className="num">
                      <Amount value={i.unitPrice} t={fig} />
                    </td>
                    <td className="num">{i.discount ? <Amount value={-i.discount} t={fig} /> : "—"}</td>
                    <td className="num">{i.paid !== null ? <Amount value={i.paid} t={fig} /> : "—"}</td>
                    <td className="num">{i.effectivePrice !== null ? <Amount value={i.effectivePrice} t={fig} /> : "—"}</td>
                    <td>{i.category ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section className="ex-card">
          <div className="ex-card__head">
            <span className="ex-card__title">{x.allocation}</span>
          </div>
          <div className="ex-card__body">
            {d.kind === "external" ? (
              <p className="ex-subtle">{t.editor.allocationEmpty}</p>
            ) : (
              <dl className="ov-dl">
                {d.allocations.map((a) => (
                  <span key={a.category} style={{ display: "contents" }}>
                    <dt>{a.category}</dt>
                    <dd>
                      <Amount value={a.amount} t={fig} />
                    </dd>
                  </span>
                ))}
              </dl>
            )}
          </div>
        </section>
        <section className="ex-card">
          <div className="ex-card__head">
            <span className="ex-card__title">{x.effects}</span>
          </div>
          <div className="ex-card__body">
            <ul className="ex-stack" style={{ gap: 4, margin: 0, paddingInlineStart: 18, fontSize: 13 }}>
              {t.editor.effects[d.kind].map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
            {d.note ? <p className="ex-subtle" style={{ marginTop: 10 }}>{d.note}</p> : null}
          </div>
        </section>
      </div>

      <ConfirmDialog
        isOpen={convertTo !== null}
        onClose={() => setConvertTo(null)}
        title={x.convert.title}
        description={convertTo ? `${t.receipts.kinds[d.kind]} → ${t.receipts.kinds[convertTo]}` : undefined}
        confirmLabel={x.convert.confirm}
        cancelLabel={c.cancel}
        confirmDisabled={!impact || !ready}
        onConfirm={confirmConvert}
        error={error}
        impact={
          impact && fin
            ? (["expenses", "budgets", "envelopes", "accounts", "reconciliation", "closing", "statistics", "prices"] as const).map((row) => ({ label: x.convert.rows[row], note: <b>{effect(row)}</b> }))
            : undefined
        }
      >
        {impact ? (
          <div className="ex-stack" data-testid="convert-dialog">
            {needs.length ? <p className="ex-subtle">{x.convert.noDefault}</p> : null}
            {impact.transaction?.reconciled ? <Alert severity="warning">{x.convert.reconciled}</Alert> : null}
            {impact.closedMonths.length ? <Alert severity="warning">{x.convert.closedMonths(impact.closedMonths.join(", "))}</Alert> : null}
            {needs.map((n) => (
              <label key={n} className={`cm-typeopt ${decision === n ? "cm-typeopt--on" : ""}`}>
                <input type="radio" name="convert-decision" checked={decision === n} onChange={() => setDecision(n)} disabled={n === "delete" && !!impact.transaction?.reconciled} />
                <span>
                  <b>{n === "detach" ? x.convert.detach : n === "delete" ? x.convert.del : n === "new" ? x.convert.createNew : n === "keep" ? x.convert.keep : x.convert.link}</b>
                  <span className="ex-subtle" style={{ display: "block", fontSize: 12 }}>
                    {n === "detach" ? x.convert.detachText : n === "delete" ? x.convert.delText : n === "new" ? x.convert.createNewText : n === "keep" ? x.convert.keepText : x.convert.linkText}
                  </span>
                </span>
              </label>
            ))}
            {decision === "link" ? (
              impact.candidates.length ? (
                <Select
                  aria-label={x.convert.candidates}
                  value={linkId}
                  onChange={setLinkId}
                  options={[
                    { key: "", label: x.convert.candidates },
                    // amounts in a picker label follow the privacy level too
                    ...impact.candidates.map((k) => ({ key: k.id, label: `${day(k.date)} · ${level === "visible" ? formatMoney(k.amount, locale) : fig.masked}` })),
                  ]}
                />
              ) : (
                <p className="ex-subtle">{x.convert.noCandidates}</p>
              )
            ) : null}
            {decision === "keep" && cf && (cf.refunds.length || cf.occurrence || cf.envelope || cf.reconciled) ? (
              <div className="ex-stack" data-testid="convert-conflicts">
                <b>{x.convert.conflicts}</b>
                {cf.reconciled ? <Alert severity="danger">{x.convert.reconciled}</Alert> : null}
                {cf.refunds.length ? (
                  <Checkbox checked={resolved.refunds} onChange={(v) => setResolved({ ...resolved, refunds: v })}>
                    {x.convert.resolveRefunds(cf.refunds.length)}
                  </Checkbox>
                ) : null}
                {cf.occurrence ? (
                  <Checkbox checked={resolved.occurrence} onChange={(v) => setResolved({ ...resolved, occurrence: v })}>
                    {x.convert.resolveOccurrence(cf.occurrence.rule, day(cf.occurrence.dueDate))}
                  </Checkbox>
                ) : null}
                {cf.envelope ? (
                  <Checkbox checked={resolved.envelope} onChange={(v) => setResolved({ ...resolved, envelope: v })}>
                    {x.convert.resolveEnvelope}
                  </Checkbox>
                ) : null}
              </div>
            ) : null}
            {decision === "keep" && convertTo === "personal" ? (
              <Select aria-label={t.editor.payment} value={payment} onChange={setPayment} options={[{ key: "", label: x.convert.paymentNeeded }, ...payments.map((p) => ({ key: p.value, label: p.label }))]} />
            ) : null}
            {(decision === "new" || decision === "keep") && convertTo === "third_party" && from !== "third_party" ? (
              <input className="ex-input" value={payer} onChange={(e) => setPayer(e.target.value)} placeholder={t.editor.payerPlaceholder} aria-label={t.editor.payer} />
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={removing}
        onClose={() => setRemoving(false)}
        title={x.remove.title}
        description={x.remove.text}
        confirmLabel={x.remove.confirm}
        cancelLabel={c.cancel}
        danger
        confirmDisabled={!!d.transaction && !removeDecision}
        onConfirm={confirmRemove}
        error={error}
      >
        {d.transaction ? (
          <div className="ex-stack">
            <p className="ex-subtle">{x.convert.noDefault}</p>
            {(["detach", "delete"] as const).map((n) => (
              <label key={n} className={`cm-typeopt ${removeDecision === n ? "cm-typeopt--on" : ""}`}>
                <input type="radio" name="remove-decision" checked={removeDecision === n} onChange={() => setRemoveDecision(n)} />
                <span>
                  <b>{n === "detach" ? x.remove.keep : x.remove.del}</b>
                  <span className="ex-subtle" style={{ display: "block", fontSize: 12 }}>
                    {n === "detach" ? x.remove.keepText : x.remove.delText}
                  </span>
                </span>
              </label>
            ))}
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
