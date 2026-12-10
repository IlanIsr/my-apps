"use client";

/**
 * Commitment dialogs (design `loanpay`, `loanrecon`, `ratenew`, `loanedit`,
 * `debtnew`, `debtpay`, `debtconfirm`, `debtedit`, `cmarch`). Each shows its
 * effects before confirming; money movements go through the quick-add
 * service (same checks as any entry), declarations through the commitments
 * service.
 */

import { Archive, ArchiveRestore, Pencil, Plus, Scale } from "lucide-react";
import { useState, useTransition } from "react";

import { checkRepayment, formatRate, parseRate } from "@/domain/commitments";
import { emptyDraft } from "@/domain/entry";
import type { Locale } from "@/domain/format";

import { Button, Field, Segmented, Select, TextInput } from "../../../_ui/controls";
import { Alert, ConfirmDialog } from "../../../_ui/feedback";
import { Amount, type FigureTexts } from "../../../_ui/privacy";
import type { CommonTexts } from "../../../settings/_components/common";
import {
  addPrimeAction,
  archiveCommitmentAction,
  commitmentEntryAction,
  completeAllocationAction,
  confirmSettlementAction,
  createLoanAction,
  previewPrimeAction,
  recordOutstandingAction,
  setRateTermsAction,
  updateCommitmentAction,
} from "../actions";
import { MoneyInput, agorotOf, useRun } from "./kit";
import { usePlanningTexts } from "../../../_ui/planning-texts";
import { useAppRouter } from "../../../_ui/navigation";

export interface Ctx {
  c: CommonTexts;
  fig: FigureTexts;
  today: string;
  locale: Locale;
  accounts: { id: string; name: string }[];
}

const fmtInput = (agorot: number) => (agorot / 100).toFixed(2).replace(".", ",");

// ── loan repayment ──────────────────────────────────────────────────────────

export function LoanPayButton({ loan, x }: { loan: { id: string; name: string; accountId: string | null; outstanding: number | null; monthly: number | null }; x: Ctx }) {
  const t = usePlanningTexts().finance;
  const k = t.dialogs.loanPay;
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<"monthly" | "early">("monthly");
  const [f, setF] = useState({ date: x.today, total: "", p: "", i: "", fee: "", account: loan.accountId ?? "" });
  const [tried, setTried] = useState(false);
  const { run, error, setError } = useRun(x.c);
  const P = agorotOf(f.p) ?? 0;
  const I = agorotOf(f.i) ?? 0;
  const F = agorotOf(f.fee) ?? 0;
  const T = P + I + F;
  const debited = f.total.trim() ? agorotOf(f.total) : null;
  const mismatch = f.total.trim() !== "" && debited !== T;
  const close = () => {
    setOpen(false);
    setTried(false);
    setError(null);
  };
  const save = async () => {
    setTried(true);
    if (T <= 0 || mismatch || !f.account || f.date > x.today) return;
    const draft = {
      ...emptyDraft("loan_pay", f.date, "cash"),
      amount: f.total,
      accountId: f.account,
      commitmentId: loan.id,
      components: { principal: f.p || "0", interest: f.i || "0", fees: f.fee || "0" },
    };
    if (await run(() => commitmentEntryAction(draft, null), k.done)) close();
  };
  return (
    <>
      <Button variant="primary" size="sm" icon={<Plus className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setOpen(true)}>
        {t.loan.repay}
      </Button>
      <ConfirmDialog
        isOpen={open}
        onClose={close}
        title={k.title(loan.name)}
        confirmLabel={k.save}
        cancelLabel={x.c.cancel}
        confirmDisabled={mismatch}
        error={error}
        onConfirm={save}
        impact={[
          { label: x.accounts.find((a) => a.id === f.account)?.name ?? k.noAccount, note: <b><Amount value={-T} t={x.fig} sign="always" /></b> },
          { label: k.impactExpense(fmtInput(I), fmtInput(F)), note: <b><Amount value={I + F} t={x.fig} sign="always" /></b> },
          {
            label: k.impactOutstanding,
            from: <Amount value={loan.outstanding} t={x.fig} />,
            to: <Amount value={loan.outstanding === null ? null : loan.outstanding - P} t={x.fig} />,
          },
          { label: k.impactBudget, note: null },
        ]}
      >
        <Segmented
          value={kind}
          onChange={(v) => {
            setKind(v);
            if (v === "monthly" && loan.monthly) setF({ ...f, total: fmtInput(loan.monthly) });
          }}
          options={[
            { value: "monthly", label: k.monthly },
            { value: "early", label: k.early },
          ]}
          aria-label={k.monthly}
        />
        <div className="cm-form">
          <Field label={k.date} error={tried && f.date > x.today ? t.dialogs.dateInvalid : null}>
            <TextInput type="date" value={f.date} max={x.today} onChange={(v) => setF({ ...f, date: v })} />
          </Field>
          <Field label={k.debited} optional={x.c.optional} help={k.debitedHelp}>
            <MoneyInput value={f.total} onChange={(v) => setF({ ...f, total: v })} label={k.debited} />
          </Field>
          <Field label={k.principal}>
            <MoneyInput value={f.p} onChange={(v) => setF({ ...f, p: v })} label={k.principal} />
          </Field>
          <Field label={k.interest}>
            <MoneyInput value={f.i} onChange={(v) => setF({ ...f, i: v })} label={k.interest} />
          </Field>
          <Field label={k.fees}>
            <MoneyInput value={f.fee} onChange={(v) => setF({ ...f, fee: v })} label={k.fees} />
          </Field>
          <Field label={t.dialogs.loan.account} error={tried && !f.account ? t.dialogs.required : null}>
            <Select value={f.account} onChange={(v) => setF({ ...f, account: v })} aria-label={t.dialogs.loan.account} options={x.accounts.map((a) => ({ key: a.id, label: a.name }))} />
          </Field>
        </div>
        <div className="ex-row">
          <span className="ex-subtle" style={{ flex: 1 }}>
            {k.total}
          </span>
          <b>
            <Amount value={T} t={x.fig} />
          </b>
        </div>
        {tried && T <= 0 ? <Alert severity="danger">{k.missing}</Alert> : null}
        {mismatch ? <Alert severity="danger">{k.mismatch(fmtInput(T), f.total, fmtInput((debited ?? 0) - T))}</Alert> : null}
        <div className="title-sm">{k.effects}</div>
      </ConfirmDialog>
    </>
  );
}

// ── the split of a payment recorded without it (D-046) ──────────────────────

/** Completes a confirmed loan payment's split: the same operation, no other cash movement; the sum must equal the payment. */
export function AllocationButton({ payment, day, x }: { payment: { transactionId: string; revision: number; date: string; amount: number }; day: string; x: Ctx }) {
  const t = usePlanningTexts().finance;
  const k = t.dialogs.allocation;
  const labels = t.dialogs.loanPay;
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ p: "", i: "", fee: "" });
  const { run, error, setError } = useRun(x.c);
  const parts = { principal: f.p.trim() ? agorotOf(f.p) : null, interest: f.i.trim() ? agorotOf(f.i) : 0, fees: f.fee.trim() ? agorotOf(f.fee) : 0 };
  const valid = parts.principal !== null && parts.interest !== null && parts.fees !== null && parts.principal >= 0 && parts.interest >= 0 && parts.fees >= 0;
  const left = valid ? payment.amount - (parts.principal! + parts.interest! + parts.fees!) : null;
  const close = () => {
    setOpen(false);
    setError(null);
  };
  return (
    <>
      <Button variant="link" size="sm" onClick={() => setOpen(true)} data-testid="allocation-open">
        {k.open}
      </Button>
      <ConfirmDialog
        isOpen={open}
        onClose={close}
        title={k.title(day)}
        confirmLabel={k.save}
        cancelLabel={x.c.cancel}
        confirmDisabled={left !== 0}
        error={error}
        onConfirm={async () => {
          if (left !== 0) return;
          if (await run(() => completeAllocationAction(payment.transactionId, payment.revision, { principal: parts.principal!, interest: parts.interest!, fees: parts.fees! }), k.done)) close();
        }}
        impact={[{ label: k.noMovement, note: <b><Amount value={payment.amount} t={x.fig} /></b> }]}
      >
        <p className="ex-subtle" style={{ margin: 0 }}>
          {k.text}
        </p>
        <div className="cm-form">
          <Field label={labels.principal}>
            <MoneyInput value={f.p} onChange={(v) => setF({ ...f, p: v })} label={labels.principal} />
          </Field>
          <Field label={labels.interest}>
            <MoneyInput value={f.i} onChange={(v) => setF({ ...f, i: v })} label={labels.interest} />
          </Field>
          <Field label={labels.fees}>
            <MoneyInput value={f.fee} onChange={(v) => setF({ ...f, fee: v })} label={labels.fees} />
          </Field>
        </div>
        <Alert severity={left === 0 ? "success" : "info"} quiet data-testid="allocation-state">
          {left === null ? k.text : left === 0 ? k.exact : left > 0 ? <>{k.left} <Amount value={left} t={x.fig} /></> : <>{k.over} <Amount value={-left} t={x.fig} /></>}
        </Alert>
      </ConfirmDialog>
    </>
  );
}

// ── declared outstanding (loan statement / debt confirmation) ───────────────

export function OutstandingButton({
  c,
  kind,
  x,
}: {
  c: { id: string; name: string; outstanding: number | null; lastDeclared: { date: string; amount: number } | null; after: number };
  kind: "statement" | "confirmation";
  x: Ctx;
}) {
  const t = usePlanningTexts().finance;
  const loan = kind === "statement";
  const k = t.dialogs.reconcile;
  const kc = t.dialogs.debtConfirm;
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ date: x.today, amount: "", reason: "", source: "" });
  const [tried, setTried] = useState(false);
  const { run, error, setError } = useRun(x.c);
  const value = agorotOf(f.amount);
  const gap = value === null || c.outstanding === null ? null : value - c.outstanding;
  const needsReason = gap !== null && gap !== 0;
  const close = () => {
    setOpen(false);
    setTried(false);
    setError(null);
  };
  const save = async () => {
    setTried(true);
    if (value === null || f.date > x.today || (needsReason && !f.reason.trim())) return;
    if (await run(() => recordOutstandingAction(c.id, { date: f.date, amount: value, kind, reason: f.reason.trim(), source: f.source.trim() || null }), loan ? k.done : kc.done)) close();
  };
  return (
    <>
      <Button variant="secondary" size="sm" icon={<Scale className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setOpen(true)}>
        {loan ? t.loan.reconcile : t.debt.confirm}
      </Button>
      <ConfirmDialog
        isOpen={open}
        onClose={close}
        title={loan ? k.title : kc.title(c.name)}
        confirmLabel={loan ? k.save : kc.save}
        cancelLabel={x.c.cancel}
        error={error}
        onConfirm={save}
        description={<span className="ex-subtle">{loan ? k.text : kc.text(c.name)}</span>}
        impact={
          loan
            ? [
                { label: k.impactReference, note: <b>{value === null ? "—" : <Amount value={value} t={x.fig} />}</b> },
                { label: k.impactEstimates, note: <b>{k.impactEstimatesNote}</b> },
                { label: k.impactExpenses, note: <b>{k.none}</b> },
              ]
            : undefined
        }
      >
        <div className="cm-form">
          <Field label={loan ? k.date : kc.date} error={tried && f.date > x.today ? t.dialogs.dateInvalid : null}>
            <TextInput type="date" value={f.date} max={x.today} onChange={(v) => setF({ ...f, date: v })} />
          </Field>
          <Field label={loan ? k.amount : kc.amount} error={tried && value === null ? k.amountRequired : null}>
            <MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} label={loan ? k.amount : kc.amount} invalid={tried && value === null} autoFocus />
          </Field>
        </div>
        <dl className="ov-dl">
          {loan && c.lastDeclared ? (
            <>
              <dt>{k.lastStatement}</dt>
              <dd>
                <Amount value={c.lastDeclared.amount} t={x.fig} /> · {c.lastDeclared.date}
              </dd>
            </>
          ) : null}
          <dt>{loan ? k.estimateAt(f.date) : kc.computed}</dt>
          <dd>
            <b>
              <Amount value={c.outstanding} t={x.fig} estimated={loan} />
            </b>
          </dd>
          <dt>{loan ? k.gap : kc.gap}</dt>
          <dd>{gap === null ? "—" : gap === 0 ? (loan ? k.noGap : kc.noGap) : <Amount value={gap} t={x.fig} sign="always" />}</dd>
        </dl>
        {needsReason ? (
          <>
            {loan ? <Alert severity="warning">{k.gapWarning}</Alert> : null}
            <Field label={loan ? k.reason : kc.reason} error={tried && !f.reason.trim() ? (loan ? k.reasonRequired : kc.reasonRequired) : null}>
              <TextInput value={f.reason} onChange={(v) => setF({ ...f, reason: v })} placeholder={loan ? k.reasonPlaceholder : kc.reasonPlaceholder} maxLength={300} invalid={tried && !f.reason.trim()} />
            </Field>
          </>
        ) : null}
        {loan ? (
          <Field label={k.source} optional={x.c.optional}>
            <TextInput value={f.source} onChange={(v) => setF({ ...f, source: v })} maxLength={120} />
          </Field>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

// ── Prime ───────────────────────────────────────────────────────────────────

export function PrimeButton({ x, label }: { x: Ctx; label?: string }) {
  const t = usePlanningTexts().finance;
  const k = t.dialogs.prime;
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ value: "", from: x.today, note: "" });
  const [tried, setTried] = useState(false);
  const [preview, setPreview] = useState<{ id: string; name: string; before: number | null; after: number | null }[] | null>(null);
  const [, start] = useTransition();
  const { run, error, setError } = useRun(x.c);
  const rate = parseRate(f.value);
  const refresh = (next: typeof f) => {
    setF(next);
    const r = parseRate(next.value);
    if (r === null || !next.from) return setPreview(null);
    start(async () => {
      const res = await previewPrimeAction(next.from, r);
      setPreview(res.ok ? res.data : null);
    });
  };
  const close = () => {
    setOpen(false);
    setTried(false);
    setError(null);
  };
  const pct = (v: number | null) => (v === null ? "—" : formatRate(v, x.locale));
  return (
    <>
      <Button variant="secondary" size="sm" icon={<Plus className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setOpen(true)}>
        {label ?? t.loan.newPrime}
      </Button>
      <ConfirmDialog
        isOpen={open}
        onClose={close}
        title={k.title}
        confirmLabel={k.save}
        cancelLabel={x.c.cancel}
        error={error}
        onConfirm={async () => {
          setTried(true);
          if (rate === null || !f.from) return;
          if (await run(() => addPrimeAction(f.from, rate, f.note.trim() || null), k.done)) close();
        }}
        impact={[
          ...(preview ?? []).map((p) => ({ label: p.name, from: pct(p.before), to: pct(p.after) })),
          { label: k.impactRepayments, note: <b>{k.impactRepaymentsNote}</b> },
          { label: k.impactProjections, note: <b>{k.impactProjectionsNote}</b> },
        ]}
      >
        <div className="cm-form">
          <Field label={k.value} error={tried && rate === null ? k.invalid : null}>
            <TextInput value={f.value} onChange={(v) => refresh({ ...f, value: v })} inputMode="decimal" placeholder="6,00" invalid={tried && rate === null} />
          </Field>
          <Field label={k.from}>
            <TextInput type="date" value={f.from} onChange={(v) => refresh({ ...f, from: v })} />
          </Field>
        </div>
        <Field label={k.note} optional={x.c.optional}>
          <TextInput value={f.note} onChange={(v) => setF({ ...f, note: v })} placeholder={k.notePlaceholder} maxLength={200} />
        </Field>
        {preview && preview.length === 0 ? <span className="ex-subtle">{k.noLoan}</span> : null}
        {preview && preview.length > 0 ? <div className="title-sm">{k.preview}</div> : null}
      </ConfirmDialog>
    </>
  );
}

// ── rate terms ──────────────────────────────────────────────────────────────

export function TermsButton({ loanId, x }: { loanId: string; x: Ctx }) {
  const t = usePlanningTexts().finance;
  const k = t.dialogs.terms;
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ from: x.today, kind: "variable" as "variable" | "fixed", rate: "", reason: "" });
  const [tried, setTried] = useState(false);
  const { run, error, setError } = useRun(x.c);
  const rate = parseRate(f.rate);
  const close = () => {
    setOpen(false);
    setTried(false);
    setError(null);
  };
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        {t.loan.changeTerms}
      </Button>
      <ConfirmDialog
        isOpen={open}
        onClose={close}
        title={k.title}
        confirmLabel={k.save}
        cancelLabel={x.c.cancel}
        error={error}
        onConfirm={async () => {
          setTried(true);
          if (rate === null || (f.kind === "fixed" && rate < 0) || !f.from) return;
          const terms = f.kind === "fixed" ? { kind: "fixed" as const, fixedRate: rate } : { kind: "variable" as const, margin: rate, reference: "prime" as const };
          if (await run(() => setRateTermsAction(loanId, { effectiveDate: f.from, terms, reason: f.reason.trim() || null }), k.done)) close();
        }}
      >
        <div className="cm-form">
          <Field label={k.from}>
            <TextInput type="date" value={f.from} onChange={(v) => setF({ ...f, from: v })} />
          </Field>
          <Field label={k.kind}>
            <Segmented
              value={f.kind}
              onChange={(v) => setF({ ...f, kind: v })}
              options={[
                { value: "variable", label: k.variable },
                { value: "fixed", label: k.fixed },
              ]}
              aria-label={k.kind}
            />
          </Field>
          <Field label={f.kind === "fixed" ? k.fixedRate : k.margin} error={tried && rate === null ? k.invalid : null}>
            <TextInput value={f.rate} onChange={(v) => setF({ ...f, rate: v })} inputMode="decimal" invalid={tried && rate === null} />
          </Field>
          <Field label={k.reason} optional={x.c.optional}>
            <TextInput value={f.reason} onChange={(v) => setF({ ...f, reason: v })} maxLength={300} />
          </Field>
        </div>
        <Alert severity="info">{k.info}</Alert>
      </ConfirmDialog>
    </>
  );
}

// ── loan form (new / edit) ──────────────────────────────────────────────────

export interface LoanEditable {
  id: string;
  revision: number;
  name: string;
  counterparty: string | null;
  initialPrincipal: number | null;
  monthlyPayment: number | null;
  paymentDay: number | null;
  startDate: string | null;
  expectedEndDate: string | null;
  accountId: string | null;
}

export function LoanFormButton({ loan, x }: { loan?: LoanEditable; x: Ctx }) {
  const t = usePlanningTexts().finance;
  const k = t.dialogs.loan;
  const router = useAppRouter();
  const [open, setOpen] = useState(false);
  const init = () => ({
    name: loan?.name ?? "",
    lender: loan?.counterparty ?? "",
    initial: loan?.initialPrincipal ? fmtInput(loan.initialPrincipal) : "",
    monthly: loan?.monthlyPayment ? fmtInput(loan.monthlyPayment) : "",
    day: loan?.paymentDay ? String(loan.paymentDay) : "",
    start: loan?.startDate ?? "",
    end: loan?.expectedEndDate ?? "",
    account: loan?.accountId ?? "",
    kind: "variable" as "variable" | "fixed",
    rate: "",
    out: "",
    outDate: x.today,
    source: "",
  });
  const [f, setF] = useState(init);
  const [tried, setTried] = useState(false);
  const { run, error, setError } = useRun(x.c);
  const rate = parseRate(f.rate);
  const out = agorotOf(f.out);
  const initial = f.initial.trim() ? agorotOf(f.initial) : null;
  const monthly = f.monthly.trim() ? agorotOf(f.monthly) : null;
  const endErr = f.start && f.end && f.end < f.start;
  const day = f.day.trim() ? Number(f.day) : null;
  const dayErr = day !== null && (!Number.isInteger(day) || day < 1 || day > 31);
  const close = () => {
    setOpen(false);
    setTried(false);
    setError(null);
  };
  const save = async () => {
    setTried(true);
    if (!f.name.trim() || !f.lender.trim() || endErr || dayErr) return;
    if ((f.initial.trim() && initial === null) || (f.monthly.trim() && monthly === null)) return;
    const common = {
      name: f.name.trim(),
      initialPrincipal: initial,
      monthlyPayment: monthly,
      paymentDay: day,
      startDate: f.start || null,
      expectedEndDate: f.end || null,
      accountId: f.account || null,
    };
    if (loan) {
      if (await run(() => updateCommitmentAction(loan.id, loan.revision, { ...common, counterparty: f.lender.trim() }), k.saved)) close();
      return;
    }
    if (rate === null || out === null || f.outDate > x.today) return;
    const r = { kind: f.kind, ...(f.kind === "fixed" ? { fixedRate: rate } : { margin: rate, reference: "prime" as const }) } as Parameters<typeof createLoanAction>[0]["rate"];
    await run(
      () => createLoanAction({ ...common, lender: f.lender.trim(), rate: r, outstanding: { date: f.outDate, amount: out, source: f.source.trim() || null } }),
      k.created,
      (d) => router.push(`/statistics/finances/commitments/${d.id}`),
    );
  };
  return (
    <>
      <Button
        variant={loan ? "ghost" : "secondary"}
        size="sm"
        icon={loan ? <Pencil className="ex-ic ex-ic--sm" aria-hidden /> : <Plus className="ex-ic ex-ic--sm" aria-hidden />}
        onClick={() => {
          setF(init());
          setOpen(true);
        }}
      >
        {loan ? t.loan.edit : t.commitments.newLoan}
      </Button>
      <ConfirmDialog isOpen={open} onClose={close} title={loan ? k.editTitle : k.newTitle} confirmLabel={k.save} cancelLabel={x.c.cancel} error={error} onConfirm={save}>
        <div className="cm-form">
          <Field label={k.name} error={tried && !f.name.trim() ? t.dialogs.required : null}>
            <TextInput value={f.name} onChange={(v) => setF({ ...f, name: v })} maxLength={80} invalid={tried && !f.name.trim()} />
          </Field>
          <Field label={k.lender} error={tried && !f.lender.trim() ? t.dialogs.required : null}>
            <TextInput value={f.lender} onChange={(v) => setF({ ...f, lender: v })} maxLength={80} invalid={tried && !f.lender.trim()} />
          </Field>
          <Field label={k.initial} optional={x.c.optional}>
            <MoneyInput value={f.initial} onChange={(v) => setF({ ...f, initial: v })} label={k.initial} invalid={tried && !!f.initial.trim() && initial === null} />
          </Field>
          <Field label={k.monthly} optional={x.c.optional}>
            <MoneyInput value={f.monthly} onChange={(v) => setF({ ...f, monthly: v })} label={k.monthly} invalid={tried && !!f.monthly.trim() && monthly === null} />
          </Field>
          <Field label={k.paymentDay} help={k.paymentDayHelp} optional={x.c.optional} error={tried && dayErr ? t.dialogs.dateInvalid : null}>
            <TextInput value={f.day} onChange={(v) => setF({ ...f, day: v })} inputMode="numeric" maxLength={2} invalid={tried && dayErr} />
          </Field>
          <Field label={k.start} optional={x.c.optional}>
            <TextInput type="date" value={f.start} onChange={(v) => setF({ ...f, start: v })} />
          </Field>
          <Field label={k.end} optional={x.c.optional} error={tried && endErr ? t.dialogs.dateInvalid : null}>
            <TextInput type="date" value={f.end} onChange={(v) => setF({ ...f, end: v })} />
          </Field>
          <Field label={k.account}>
            <Select value={f.account} onChange={(v) => setF({ ...f, account: v })} aria-label={k.account} options={[{ key: "", label: k.noAccount }, ...x.accounts.map((a) => ({ key: a.id, label: a.name }))]} />
          </Field>
          {loan ? null : (
            <>
              <Field label={k.rateKind}>
                <Segmented
                  value={f.kind}
                  onChange={(v) => setF({ ...f, kind: v })}
                  options={[
                    { value: "variable", label: t.loan.variable },
                    { value: "fixed", label: t.loan.fixed },
                  ]}
                  aria-label={k.rateKind}
                />
              </Field>
              <Field label={f.kind === "fixed" ? k.fixedRate : k.margin} error={tried && rate === null ? t.dialogs.terms.invalid : null}>
                <TextInput value={f.rate} onChange={(v) => setF({ ...f, rate: v })} inputMode="decimal" invalid={tried && rate === null} />
              </Field>
              <Field label={k.outstanding} help={k.outstandingHelp} error={tried && out === null ? t.dialogs.amountRequired : null}>
                <MoneyInput value={f.out} onChange={(v) => setF({ ...f, out: v })} label={k.outstanding} invalid={tried && out === null} />
              </Field>
              <Field label={k.outstandingDate} error={tried && f.outDate > x.today ? t.dialogs.dateInvalid : null}>
                <TextInput type="date" value={f.outDate} max={x.today} onChange={(v) => setF({ ...f, outDate: v })} />
              </Field>
              <Field label={k.outstandingSource} optional={x.c.optional}>
                <TextInput value={f.source} onChange={(v) => setF({ ...f, source: v })} maxLength={120} />
              </Field>
            </>
          )}
        </div>
        {loan ? <Alert severity="info">{k.editInfo}</Alert> : null}
      </ConfirmDialog>
    </>
  );
}

// ── personal debts and receivables ──────────────────────────────────────────

export function DebtNewButton({ x }: { x: Ctx }) {
  const t = usePlanningTexts().finance;
  const k = t.dialogs.debtNew;
  const router = useAppRouter();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ dir: "owe" as "owe" | "owed", who: "", amount: "", date: x.today, account: x.accounts[0]?.id ?? "", plan: "", end: "" });
  const [tried, setTried] = useState(false);
  const { run, error, setError } = useRun(x.c);
  const value = agorotOf(f.amount);
  const close = () => {
    setOpen(false);
    setTried(false);
    setError(null);
  };
  const save = async () => {
    setTried(true);
    if (!f.who.trim() || value === null || !f.account || f.date > x.today || (f.end && f.end < f.date)) return;
    const draft = { ...emptyDraft(f.dir === "owe" ? "debt_in" : "lent", f.date, "cash"), amount: f.amount, accountId: f.account, counterparty: f.who.trim() };
    await run(
      () => commitmentEntryAction(draft, { plan: f.plan.trim() || null, expectedEndDate: f.end || null }),
      k.done,
      (d) => {
        close();
        if (d.commitmentId) router.push(`/statistics/finances/commitments/${d.commitmentId}`);
      },
    );
  };
  const acc = x.accounts.find((a) => a.id === f.account)?.name ?? "—";
  return (
    <>
      <Button variant="primary" size="sm" icon={<Plus className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setOpen(true)}>
        {t.commitments.newDebt}
      </Button>
      <ConfirmDialog
        isOpen={open}
        onClose={close}
        title={k.title}
        confirmLabel={k.create}
        cancelLabel={x.c.cancel}
        error={error}
        onConfirm={save}
        impact={[
          { label: acc, note: <b><Amount value={value === null ? null : f.dir === "owe" ? value : -value} t={x.fig} sign="always" /></b> },
          { label: k.impactIncome, note: <b>{k.none}</b> },
          { label: f.dir === "owe" ? k.impactDebts : k.impactReceivables, note: <b><Amount value={value} t={x.fig} sign="always" /></b> },
        ]}
      >
        <Segmented
          value={f.dir}
          onChange={(v) => setF({ ...f, dir: v })}
          options={[
            { value: "owe", label: k.owe },
            { value: "owed", label: k.owed },
          ]}
          aria-label={k.title}
        />
        <div className="cm-form">
          <Field label={k.who} error={tried && !f.who.trim() ? t.dialogs.required : null}>
            <TextInput value={f.who} onChange={(v) => setF({ ...f, who: v })} maxLength={120} invalid={tried && !f.who.trim()} />
          </Field>
          <Field label={k.amount} error={tried && value === null ? t.dialogs.amountRequired : null}>
            <MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} label={k.amount} invalid={tried && value === null} />
          </Field>
          <Field label={k.date}>
            <TextInput type="date" value={f.date} max={x.today} onChange={(v) => setF({ ...f, date: v })} />
          </Field>
          <Field label={k.account} error={tried && !f.account ? t.dialogs.required : null}>
            <Select value={f.account} onChange={(v) => setF({ ...f, account: v })} aria-label={k.account} options={x.accounts.map((a) => ({ key: a.id, label: a.name }))} />
          </Field>
          <Field label={k.plan} optional={x.c.optional} help={k.planHelp}>
            <TextInput value={f.plan} onChange={(v) => setF({ ...f, plan: v })} placeholder={k.planPlaceholder} maxLength={200} />
          </Field>
          <Field label={k.end} optional={x.c.optional} error={tried && f.end && f.end < f.date ? t.dialogs.dateInvalid : null}>
            <TextInput type="date" value={f.end} onChange={(v) => setF({ ...f, end: v })} />
          </Field>
        </div>
      </ConfirmDialog>
    </>
  );
}

export function DebtPayButton({ debt, x }: { debt: { id: string; who: string; owe: boolean; outstanding: number | null; accountId: string | null }; x: Ctx }) {
  const t = usePlanningTexts().finance;
  const k = t.dialogs.debtPay;
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ amount: "", date: x.today, account: debt.accountId ?? x.accounts[0]?.id ?? "" });
  const [tried, setTried] = useState(false);
  const { run, error, setError } = useRun(x.c);
  const value = agorotOf(f.amount);
  const over = value !== null && checkRepayment(debt.outstanding, value) === "exceeds";
  const close = () => {
    setOpen(false);
    setTried(false);
    setError(null);
  };
  const save = async () => {
    setTried(true);
    if (value === null || over || !f.account || f.date > x.today) return;
    const draft = { ...emptyDraft(debt.owe ? "debt_pay" : "recv_pay", f.date, "cash"), amount: f.amount, accountId: f.account, commitmentId: debt.id };
    if (await run(() => commitmentEntryAction(draft, null), k.done)) close();
  };
  return (
    <>
      <Button variant="primary" size="sm" icon={<Plus className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setOpen(true)}>
        {debt.owe ? t.debt.repay : t.debt.received}
      </Button>
      <ConfirmDialog
        isOpen={open}
        onClose={close}
        title={debt.owe ? k.titleOwe(debt.who) : k.titleOwed(debt.who)}
        confirmLabel={k.save}
        cancelLabel={x.c.cancel}
        confirmDisabled={over}
        error={error}
        onConfirm={save}
        impact={[
          { label: x.accounts.find((a) => a.id === f.account)?.name ?? "—", note: <b><Amount value={value === null ? null : debt.owe ? -value : value} t={x.fig} sign="always" /></b> },
          {
            label: debt.owe ? k.impactRemainingDebt : k.impactRemainingReceivable,
            from: <Amount value={debt.outstanding} t={x.fig} />,
            to: <Amount value={debt.outstanding === null || value === null ? debt.outstanding : debt.outstanding - value} t={x.fig} />,
          },
          { label: k.impactNone, note: <b>{debt.owe ? k.impactNoneOwe : k.impactNoneOwed}</b> },
        ]}
      >
        <div className="cm-form">
          <Field label={k.amount} error={over ? k.exceeds : tried && value === null ? t.dialogs.amountRequired : null}>
            <MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} label={k.amount} invalid={over || (tried && value === null)} autoFocus />
          </Field>
          <Field label={k.date}>
            <TextInput type="date" value={f.date} max={x.today} onChange={(v) => setF({ ...f, date: v })} />
          </Field>
          <Field label={k.account}>
            <Select value={f.account} onChange={(v) => setF({ ...f, account: v })} aria-label={k.account} options={x.accounts.map((a) => ({ key: a.id, label: a.name }))} />
          </Field>
        </div>
      </ConfirmDialog>
    </>
  );
}

export function DebtEditButton({ debt, x }: { debt: { id: string; revision: number; who: string; plan: string | null; end: string | null; start: string | null }; x: Ctx }) {
  const t = usePlanningTexts().finance;
  const k = t.dialogs.debtEdit;
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ who: debt.who, plan: debt.plan ?? "", end: debt.end ?? "" });
  const [tried, setTried] = useState(false);
  const { run, error, setError } = useRun(x.c);
  const endErr = !!f.end && !!debt.start && f.end < debt.start;
  const close = () => {
    setOpen(false);
    setTried(false);
    setError(null);
  };
  return (
    <>
      <Button variant="ghost" size="sm" icon={<Pencil className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setOpen(true)}>
        {t.debt.edit}
      </Button>
      <ConfirmDialog
        isOpen={open}
        onClose={close}
        title={k.title(debt.who)}
        confirmLabel={k.save}
        cancelLabel={x.c.cancel}
        error={error}
        onConfirm={async () => {
          setTried(true);
          if (!f.who.trim() || endErr) return;
          if (await run(() => updateCommitmentAction(debt.id, debt.revision, { name: f.who.trim(), counterparty: f.who.trim(), plan: f.plan.trim() || null, expectedEndDate: f.end || null }), k.done)) close();
        }}
        impact={[{ label: k.impactRepayments, note: <b>{k.impactRepaymentsNote}</b> }]}
      >
        <div className="cm-form">
          <Field label={k.who} error={tried && !f.who.trim() ? t.dialogs.required : null}>
            <TextInput value={f.who} onChange={(v) => setF({ ...f, who: v })} maxLength={80} />
          </Field>
          <Field label={k.end} optional={x.c.optional} error={tried && endErr ? t.dialogs.dateInvalid : null}>
            <TextInput type="date" value={f.end} onChange={(v) => setF({ ...f, end: v })} />
          </Field>
          <Field label={k.plan} optional={x.c.optional} help={t.dialogs.debtNew.planHelp}>
            <TextInput value={f.plan} onChange={(v) => setF({ ...f, plan: v })} placeholder={t.dialogs.debtNew.planPlaceholder} maxLength={200} />
          </Field>
        </div>
      </ConfirmDialog>
    </>
  );
}

// ── archive, instalment debit ───────────────────────────────────────────────

export function ArchiveButton({ c, x }: { c: { id: string; name: string; archived: boolean; history: number; outstanding: number | null }; x: Ctx }) {
  const t = usePlanningTexts().finance;
  const k = t.dialogs.archive;
  const [open, setOpen] = useState(false);
  const { run, error, setError } = useRun(x.c);
  if (c.archived)
    return (
      <Button variant="ghost" size="sm" icon={<ArchiveRestore className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => void run(() => archiveCommitmentAction(c.id, false), k.restored)}>
        {t.loan.restore}
      </Button>
    );
  return (
    <>
      <Button variant="ghost" size="sm" icon={<Archive className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setOpen(true)}>
        {t.loan.archive}
      </Button>
      <ConfirmDialog
        isOpen={open}
        onClose={() => {
          setOpen(false);
          setError(null);
        }}
        title={k.title(c.name)}
        confirmLabel={k.confirm}
        cancelLabel={x.c.cancel}
        error={error}
        onConfirm={async () => {
          if (await run(() => archiveCommitmentAction(c.id, true), k.done)) setOpen(false);
        }}
        impact={[
          { label: k.history(c.history), note: null },
          ...(c.outstanding ? [{ label: k.remaining, note: <b><Amount value={c.outstanding} t={x.fig} /></b> }] : []),
          { label: k.lists, note: <b>{k.listsNote}</b> },
        ]}
      />
    </>
  );
}

export function MarkDebitedButton({ settlementId, x }: { settlementId: string; x: Ctx }) {
  const t = usePlanningTexts().finance;
  const { run, pending } = useRun(x.c);
  return (
    <Button variant="ghost" size="sm" disabled={pending} onClick={() => void run(() => confirmSettlementAction(settlementId), t.installment.marked)}>
      {t.installment.markDebited}
    </Button>
  );
}
