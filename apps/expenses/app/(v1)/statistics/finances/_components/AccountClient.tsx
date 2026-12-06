"use client";

/** Account page actions: declare a balance (design `balForm`), correct a declaration (`balcorr`). */

import { useState } from "react";

import { Button, Field, TextInput } from "../../../_ui/controls";
import { ConfirmDialog } from "../../../_ui/feedback";
import { Amount, type FigureTexts } from "../../../_ui/privacy";
import type { CommonTexts } from "../../../settings/_components/common";
import { correctBalanceAction, declareBalanceAction } from "../actions";
import { MoneyInput, agorotOf, useRun } from "./kit";
import { usePlanningTexts } from "../../../_ui/planning-texts";

export function DeclareForm({ accountId, today, initialDate, c }: { accountId: string; today: string; initialDate?: string; c: CommonTexts }) {
  const t = usePlanningTexts().finance.account.declare;
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(initialDate ?? today);
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const { run, pending, error } = useRun(c);
  const value = agorotOf(amount, true);
  const dateErr = !date ? t.invalid : date > today ? t.future : null;
  const save = async () => {
    setTried(true);
    if (value === null || dateErr) return;
    if (await run(() => declareBalanceAction(accountId, date, value, note), t.done)) {
      setAmount("");
      setNote("");
      setTried(false);
    }
  };
  return (
    <div className="ex-card fn-form" style={{ boxShadow: "none", background: "var(--surface-sunken)" }}>
      <div className="ex-card__body ex-stack" style={{ gap: 10 }}>
        <div className="title-sm">{t.title}</div>
        <div className="ex-row" style={{ gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 140 }}>
            <Field label={t.amount} error={tried && value === null ? t.invalid : null}>
              <MoneyInput value={amount} onChange={setAmount} label={t.amount} invalid={tried && value === null} />
            </Field>
          </div>
          <div style={{ width: 170 }}>
            <Field label={t.date} error={tried ? dateErr : null}>
              <TextInput type="date" value={date} onChange={setDate} max={today} invalid={tried && !!dateErr} />
            </Field>
          </div>
        </div>
        <TextInput value={note} onChange={setNote} placeholder={t.notePlaceholder} aria-label={t.note} maxLength={300} />
        <span className="ex-help">{t.help}</span>
        {error ? <span className="ex-error">{error}</span> : null}
        <Button variant="primary" onClick={save} disabled={pending}>
          {t.save}
        </Button>
      </div>
    </div>
  );
}

export function CorrectButton({
  snapshot,
  accountName,
  dateLabel,
  isLatest,
  c,
  fig,
}: {
  snapshot: { id: string; amount: number };
  accountName: string;
  dateLabel: string;
  isLatest: boolean;
  c: CommonTexts;
  fig: FigureTexts;
}) {
  const t = usePlanningTexts().finance.account;
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const { run, error, setError } = useRun(c);
  const value = agorotOf(amount, true);
  const k = t.correction;
  const close = () => {
    setOpen(false);
    setTried(false);
    setError(null);
  };
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        {t.correct}
      </Button>
      <ConfirmDialog
        isOpen={open}
        onClose={close}
        title={k.title}
        confirmLabel={k.confirm}
        cancelLabel={c.cancel}
        error={error}
        onConfirm={async () => {
          setTried(true);
          if (value === null || value === snapshot.amount || !reason.trim()) return;
          if (await run(() => correctBalanceAction(snapshot.id, value, reason.trim()), k.done)) close();
        }}
        impact={[
          { label: k.impactOld, note: <b>{k.impactOldNote}</b> },
          { label: k.impactEstimates, note: <b>{isLatest ? k.impactLatest : k.impactOlder}</b> },
          ...(value !== null ? [{ label: k.gap, note: <b><Amount value={value - snapshot.amount} t={fig} sign="always" /></b> }] : []),
        ]}
      >
        <dl className="ov-dl">
          <dt>{k.account}</dt>
          <dd>{accountName}</dd>
          <dt>{k.date}</dt>
          <dd>{dateLabel}</dd>
          <dt>{k.recorded}</dt>
          <dd>
            <Amount value={snapshot.amount} t={fig} />
          </dd>
        </dl>
        <Field label={k.value} error={tried && (value === null || value === snapshot.amount) ? t.declare.invalid : null}>
          <MoneyInput value={amount} onChange={setAmount} label={k.value} invalid={tried && value === null} autoFocus />
        </Field>
        <Field label={k.reason} error={tried && !reason.trim() ? k.reasonRequired : null}>
          <TextInput value={reason} onChange={setReason} placeholder={k.reasonPlaceholder} invalid={tried && !reason.trim()} maxLength={300} />
        </Field>
      </ConfirmDialog>
    </>
  );
}
