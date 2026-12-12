"use client";

/**
 * Transaction detail (TX-08, TX-09; spec §28 « Detail views »): a side panel
 * on desktop, a bottom sheet on mobile. Type and direction, amounts and
 * dates (purchase and each debit), allocation lines, merchant and store,
 * payment, account and card, commitment, refunds and reimbursements,
 * nature, recurrence, note and audit history. Actions: edit, duplicate,
 * refund, create a favourite, delete with impact.
 */

import { Copy, Pencil, Receipt, Star, Trash2, Undo2 } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { Drawer } from "@repo/ui/drawer";
import Link from "next/link";

import { commitmentLabel } from "@/domain/commitments";
import { formatDay, merchantStoreLabel } from "@/domain/format";
import { FAVORITE_FIELDS, type FavoriteField, draftFromTransaction, emptyDraft, entryDirection, entryKindOf, favoriteFromDraft } from "@/domain/entry";

import type { CommonTexts } from "../../settings/_components/common";
import { Button, Checkbox, Field, Select, TextInput } from "../../_ui/controls";
import { Alert, Badge, ConfirmDialog } from "../../_ui/feedback";
import { useIsMobile } from "../../_ui/media";
import { Amount, Sensitive, usePrivacy } from "../../_ui/privacy";
import { useToast } from "../../_ui/Toast";
import { createFavoriteAction, deleteTransactionAction, recategorizeReceiptAction, transactionDetailAction } from "../actions";
import { type QuickAddTexts, openQuickAdd, ENTRY_CHANGED_EVENT } from "./QuickAdd";
import type { RegisterOptionsData } from "./RegisterView";

export interface DetailTexts {
  /** Reconciled with a statement line. */
  statement: string;
  /** TX-08 / TX-09. */
  receipt: string;
  openReceipt: string;
  attachReceipt: string;
  /** L1 (SY1Utrof): the categories of a receipt-linked operation change here, line by line. */
  receiptCategories: { edit: string; title: string; all: string; save: string; cancel: string; saved: string; fromReceipt: string };
  reconcile: string;
  /** « {file} · ligne {row} » (a template: texts cross the server → client boundary, T-016). */
  statementLine: string;
  title: string;
  loading: string;
  close: string;
  cardBill: string;
  sections: { amounts: string; categories: string; merchant: string; payment: string; links: string; more: string; history: string };
  purchaseDate: string;
  debits: string;
  debit: Record<"confirmed" | "expected", string>;
  unknownDate: string;
  viaCardBill: string;
  noDebit: string;
  account: string;
  card: string;
  method: string;
  commitment: string;
  refundOf: string;
  refundedBy: string;
  reimbursementOf: string;
  reimbursedBy: string;
  pending: string;
  counterparty: string;
  nature: string;
  fixed: string;
  variable: string;
  recurring: string;
  oneOff: string;
  note: string;
  rounding: string;
  liters: string;
  uncategorised: string;
  directions: Record<"in" | "out" | "neutral" | "none", string>;
  historyActions: Record<string, string>;
  /** REAL-042 / REAL-043: the envelope, the recurrence wording, and events or origins without their own wording. */
  envelope: string;
  cashToReturn: string;
  /** `{date}` = the day it was marked (this dictionary crosses to the client: plain strings only). */
  cashReturned: string;
  recurrence: string;
  recurringOf: string;
  natureUnset: string;
  historyOther: string;
  originOther: string;
  origins: Record<string, string>;
  actions: { edit: string; duplicate: string; refund: string; favorite: string; delete: string };
  deleteDialog: { title: string; amount: string; month: string; history: string; historyValue: string; confirm: string; done: string };
  favoriteDialog: { title: string; name: string; keep: string; done: string };
}

type Detail = Extract<Awaited<ReturnType<typeof transactionDetailAction>>, { ok: true }>["data"];
const ic = "ex-ic ex-ic--sm";

export function DetailPanel({
  id,
  onClose,
  onChanged,
  options,
  t,
  q,
  c,
}: {
  id: string | null;
  onClose: () => void;
  onChanged: () => void;
  options: RegisterOptionsData;
  t: DetailTexts;
  q: QuickAddTexts;
  c: CommonTexts;
}) {
  const mobile = useIsMobile();
  const { locale } = usePrivacy();
  const toast = useToast();
  const pathname = usePathname();
  const params = useSearchParams();
  /** UI-018: this page as it is now (filters, view) with this operation open — where the receipt editor comes back to. */
  const returnTo = (txId: string) => {
    const q = new URLSearchParams(params.toString());
    q.set("open", txId);
    return `${pathname}?${q}`;
  };
  const [loaded, setLoaded] = useState<{ id: string; data: Detail | null; error: string | null } | null>(null);
  const [actionError, setError] = useState<string | null>(null);
  const data = loaded && loaded.id === id ? loaded.data : null;
  const error = (loaded && loaded.id === id ? loaded.error : null) ?? actionError;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [fav, setFav] = useState<{ name: string; keep: FavoriteField[] } | null>(null);
  // true while the operation is (re)loading: its actions wait for the current revision
  const [refreshing, start] = useTransition();
  /** L1 (SY1Utrof): the receipt lines' categories being changed (line id → category id), null when not editing. */
  const [recat, setRecat] = useState<{ id: string; choice: Record<string, string>; fromEdit: boolean } | null>(null);
  const [savingRecat, startRecat] = useTransition();

  // load the operation, and load it again whenever it is saved (an edit bumps its revision)
  useEffect(() => {
    if (!id) return;
    const load = () =>
      start(async () => {
        const r = await transactionDetailAction(id);
        setLoaded(r.ok ? { id, data: r.data, error: null } : { id, data: null, error: c.errors[r.error] });
      });
    load();
    const on = () => load();
    window.addEventListener(ENTRY_CHANGED_EVENT, on);
    return () => window.removeEventListener(ENTRY_CHANGED_EVENT, on);
  }, [id, c.errors]);

  const s = data?.stored;
  const kind = s ? entryKindOf(s) : null;
  const receipt = data?.receipt ?? null;
  const editingRecat = recat && data && recat.id === data.id ? recat : null;
  const expenseCats = options.categories.filter((x) => x.kind === "expense").map((x) => ({ key: x.id, label: x.label }));
  const openRecat = (fromEdit: boolean) =>
    data && receipt && setRecat({ id: data.id, fromEdit, choice: Object.fromEntries(receipt.lines.map((l) => [l.id, l.categoryId ?? ""])) });
  const saveRecat = () =>
    data &&
    receipt &&
    editingRecat &&
    receipt.revision !== null &&
    startRecat(async () => {
      const lines = receipt.lines.flatMap((l) => {
        const c = editingRecat.choice[l.id];
        return c && c !== l.categoryId ? [{ itemId: l.id, categoryId: c }] : [];
      });
      if (!lines.length) return setRecat(null);
      const r = await recategorizeReceiptAction(receipt.id, receipt.revision!, lines);
      if (!r.ok) return setError(c.errors[r.error]);
      setError(null);
      setRecat(null);
      toast(t.receiptCategories.saved);
      window.dispatchEvent(new Event(ENTRY_CHANGED_EVENT));
      onChanged();
    });
  const day = (d: string | null) => (d ? formatDay(d, locale, { today: options.today, year: true }) : t.unknownDate);
  const cat = (cid: string | null) => (cid ? (options.categories.find((x) => x.id === cid)?.label ?? "—") : t.uncategorised);
  const merchant = s?.merchantId ? (options.merchants.find((m) => m.id === s.merchantId)?.name ?? null) : null;
  const store = s?.storeId ? (options.stores.find((x) => x.id === s.storeId)?.name ?? null) : null;
  const account = (aid: string | null) => (aid ? (options.accounts.find((a) => a.id === aid)?.name ?? "—") : "—");
  const title = merchant ?? s?.counterparty ?? (kind ? q.kinds[kind].label : t.cardBill);
  const dir = kind ? entryDirection(kind, s?.direction === "out" ? -1 : 1) : "out";

  const row = (label: string, value: React.ReactNode) => (
    <div key={label}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );

  const body = !id ? null : error ? (
    <Alert severity="danger">{error}</Alert>
  ) : !data || !s ? (
    <div className="ex-subtle">{t.loading}</div>
  ) : (
    <div className="ex-stack" style={{ padding: "12px 16px" }}>
      <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
        <Badge tone="neutral">{kind ? q.kinds[kind].label : t.cardBill}</Badge>
        <Badge tone={dir === "in" ? "info" : "neutral"}>{t.directions[dir]}</Badge>
        {s.status === "pending" ? <Badge tone="warning">{t.pending}</Badge> : null}
      </div>
      <Amount value={dir === "out" ? -s.amount : s.amount} t={c.figures} sign={dir === "out" ? "always" : undefined} direction={dir === "in" ? "in" : undefined} className="tx-amount-xl" />
      {s.components ? (
        <div className="tx-tiles">
          <div>
            {q.fields.principal}
            <b>
              <Amount value={s.components.principal} t={c.figures} />
            </b>
          </div>
          <div>
            {q.fields.interest}
            <b>
              <Amount value={s.components.interest} t={c.figures} />
            </b>
          </div>
          <div>
            {q.fields.fees}
            <b>
              <Amount value={s.components.fees} t={c.figures} />
            </b>
          </div>
        </div>
      ) : null}

      <section className="tx-panel-section">
        <div className="title-sm">{t.sections.amounts}</div>
        <div className="tx-kv">
          {row(t.purchaseDate, day(s.date))}
          {data.settlements.length === 0
            ? row(t.debits, t.noDebit)
            : data.settlements.map((x, i) =>
                row(
                  `${t.debits}${data.settlements.length > 1 ? ` ${i + 1}/${data.settlements.length}` : ""}`,
                  <>
                    {day(x.date)} · <Amount value={x.amount} t={c.figures} /> · {t.debit[x.status]}
                    {x.viaCardBill ? ` · ${t.viaCardBill}` : ""} · {account(x.accountId)}
                  </>,
                ),
              )}
          {s.cashRounding ? row(t.rounding, <Amount value={s.cashRounding} t={c.figures} sign="always" />) : null}
          {s.litersMilli && s.pricePerLiter
            ? row(
                t.liters,
                <>
                  <Sensitive t={c.figures}>{`${(s.litersMilli / 1000).toString().replace(".", ",")} L`}</Sensitive> × <Amount value={s.pricePerLiter} t={c.figures} />
                </>,
              )
            : null}
        </div>
      </section>

      {s.allocations.length ? (
        <section className="tx-panel-section">
          <div className="title-sm">{t.sections.categories}</div>
          <div className="tx-kv">
            {s.allocations.map((a, i) => (
              <div key={i}>
                <span>{a.label ? `${a.label} · ${cat(a.categoryId)}` : cat(a.categoryId)}</span>
                <b>
                  <Amount value={a.amount} t={c.figures} />
                </b>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {receipt?.final && receipt.lines.length ? (
        <section className="tx-panel-section" data-testid="receipt-categories">
          {editingRecat ? (
            <div className="ex-stack" style={{ gap: 8 }}>
              <div className="title-sm">{t.receiptCategories.title}</div>
              {editingRecat.fromEdit ? (
                <Alert severity="info" quiet>
                  {t.receiptCategories.fromReceipt} <Link href={`/commerce/receipts/${receipt.id}`}>{t.openReceipt}</Link>
                </Alert>
              ) : null}
              {receipt.lines.length > 1 ? (
                <Field label={t.receiptCategories.all}>
                  <Select
                    aria-label={t.receiptCategories.all}
                    value=""
                    placeholder="—"
                    options={expenseCats}
                    onChange={(v) => v && setRecat({ ...editingRecat, choice: Object.fromEntries(receipt.lines.map((l) => [l.id, v])) })}
                  />
                </Field>
              ) : null}
              {receipt.lines.map((l) => (
                <div key={l.id} className="ex-row" style={{ gap: 8, alignItems: "center", justifyContent: "space-between" }} data-testid="receipt-category-line">
                  <span className="ex-stack" style={{ gap: 0, minWidth: 0 }}>
                    <bdi dir="auto">{l.label}</bdi>
                    {l.paid !== null ? <Amount value={l.paid} t={c.figures} className="ex-subtle" /> : null}
                  </span>
                  <span style={{ minWidth: 180 }}>
                    <Select aria-label={`${t.sections.categories} · ${l.label}`} size="sm" value={editingRecat.choice[l.id] ?? ""} placeholder={t.uncategorised} options={expenseCats} onChange={(v) => setRecat({ ...editingRecat, choice: { ...editingRecat.choice, [l.id]: v } })} />
                  </span>
                </div>
              ))}
              <div className="ex-row" style={{ gap: 8 }}>
                <Button variant="primary" size="sm" disabled={savingRecat || refreshing} onClick={saveRecat}>
                  {t.receiptCategories.save}
                </Button>
                <Button variant="ghost" size="sm" disabled={savingRecat} onClick={() => setRecat(null)}>
                  {t.receiptCategories.cancel}
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="secondary" size="sm" disabled={refreshing} onClick={() => openRecat(false)}>
              {t.receiptCategories.edit}
            </Button>
          )}
        </section>
      ) : null}

      <section className="tx-panel-section">
        <div className="title-sm">{t.sections.payment}</div>
        <div className="tx-kv">
          {merchant ? row(t.sections.merchant, <bdi dir="auto">{merchantStoreLabel(merchant, store)}</bdi>) : null}
          {s.counterparty ? row(t.counterparty, s.counterparty) : null}
          {s.cardId ? row(t.card, options.cards.find((x) => x.id === s.cardId)?.label ?? "—") : null}
          {s.paymentMethodId ? row(t.method, options.methods.find((x) => x.id === s.paymentMethodId)?.name ?? "—") : null}
          {s.method === "cash" ? row(t.method, c.payments.cash) : s.method === "cibus" ? row(t.method, c.payments.cibus) : null}
          {s.accountId ? row(t.account, account(s.accountId)) : null}
          {data.statements?.length
            ? row(
                t.statement,
                <span className="ex-stack" style={{ gap: 2 }}>
                  {data.statements.map((x) => (
                    <a key={`${x.batchId}-${x.row}`} href={`/transactions/imports/${x.batchId}`}>
                      {t.statementLine.replace("{file}", x.fileName).replace("{row}", String(x.row))}
                    </a>
                  ))}
                </span>,
              )
            : null}
          {s.counterAccountId ? row("→", account(s.counterAccountId)) : null}
          {data.commitment ? row(t.commitment, commitmentLabel(data.commitment.name, locale)) : null}
          {data.envelope
            ? row(
                t.envelope,
                <span className="ex-stack" style={{ gap: 2, alignItems: "flex-end" }} data-testid="detail-envelope">
                  <Link href={`/statistics/budgets?month=${s.date.slice(0, 7)}`}>{data.envelope.name}</Link>
                  {data.envelope.toReturn ? <Badge tone={data.envelope.toReturn === "pending" ? "info" : "success"}>{data.envelope.toReturn === "pending" ? t.cashToReturn : t.cashReturned.replace("{date}", day(data.envelope.returnedOn))}</Badge> : null}
                </span>,
              )
            : null}
          {/* TX-08 / TX-09: the receipt, or entering it for this operation; the reconciliation entry point */}
          {data.receipt ? row(t.receipt, <Link href={`/commerce/receipts/${data.receipt.id}`}>{t.openReceipt}</Link>) : null}
        </div>
        <div className="ex-row" style={{ gap: 8, flexWrap: "wrap", marginTop: 6 }}>
          {data.canAttachReceipt ? (
            // UI-017: a visible secondary button (receipt icon, border); UI-018: the editor knows where to come back to
            <Link className="ex-btn ex-btn--secondary ex-btn--sm" href={`/commerce/receipts/new?for=${data.id}&from=${encodeURIComponent(returnTo(data.id))}`} data-testid="attach-receipt">
              <Receipt className="ex-ic ex-ic--sm" aria-hidden />
              {t.attachReceipt}
            </Link>
          ) : null}
          {data.canReconcile ? (
            <Link className="ex-btn ex-btn--ghost ex-btn--sm" href="/transactions/imports#pending">
              {t.reconcile}
            </Link>
          ) : null}
        </div>
      </section>

      {data.links.length ? (
        <section className="tx-panel-section">
          <div className="title-sm">{t.sections.links}</div>
          <div className="tx-kv">
            {data.links.map((l, i) => (
              <div key={i}>
                <span>{l.type === "refund_of" ? (l.outgoing ? t.refundOf : t.refundedBy) : l.outgoing ? t.reimbursementOf : t.reimbursedBy}</span>
                <b>
                  {l.other ? (
                    <>
                      {day(l.other.date)} · <Amount value={l.other.amount} t={c.figures} />
                      {l.other.status === "pending" ? ` · ${t.pending}` : ""}
                    </>
                  ) : (
                    "—"
                  )}
                </b>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="tx-panel-section">
        <div className="title-sm">{t.sections.more}</div>
        <div className="tx-kv">
          {row(t.nature, s.fixedVariable === "fixed" ? t.fixed : s.fixedVariable === "variable" ? t.variable : t.natureUnset)}
          {row(
            t.recurrence,
            data.rule ? (
              <span>
                {t.recurringOf}{" "}
                <Link href={`/settings/recurring/${data.rule.ruleId}`} className="ex-btn ex-btn--link" style={{ fontSize: 13 }}>
                  {data.rule.name}
                </Link>
              </span>
            ) : s.recurring ? (
              t.recurring
            ) : (
              t.oneOff
            ),
          )}
          {s.note ? row(t.note, s.note) : null}
        </div>
      </section>

      <section className="tx-panel-section">
        <div className="title-sm">{t.sections.history}</div>
        {/* REAL-043: one event per block — what happened and by which way, when, then the reason on its own line */}
        <ol className="tx-history" data-testid="detail-history">
          {data.history.map((h, i) => (
            <li key={i}>
              <span className="tx-history__what">
                <b>{t.historyActions[h.action] ?? t.historyOther}</b> <span className="ex-subtle">· {t.origins[h.origin] ?? t.originOther}</span>
              </span>
              <time className="ex-subtle" dateTime={h.at}>
                {new Date(h.at).toLocaleString(locale === "he" ? "he-IL" : locale === "en" ? "en-GB" : "fr-FR", { dateStyle: "medium", timeStyle: "short" })}
              </time>
              {h.reason ? (
                <span className="tx-history__why">
                  <bdi dir="auto">{h.reason}</bdi>
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );

  const editable = data && s && kind;
  const foot = editable ? (
    <div className="tx-foot" data-testid="detail-actions">
      <Button
        disabled={refreshing}
        variant="primary"
        size="sm"
        icon={<Pencil className={ic} />}
        onClick={() => {
          // L1 (SY1Utrof): a receipt's operation changes its categories here; its amount, date and payment from the receipt
          if (receipt?.final) return openRecat(true);
          const d = draftFromTransaction(s, "edit", options.today);
          if (d) openQuickAdd({ draft: d, edit: { id: data.id, revision: data.revision } });
          onClose();
        }}
      >
        {t.actions.edit}
      </Button>
      <Button
        disabled={refreshing}
        variant="secondary"
        size="sm"
        icon={<Copy className={ic} />}
        onClick={() => {
          const d = draftFromTransaction(s, "duplicate", options.today);
          if (d) openQuickAdd({ draft: d });
          onClose();
        }}
      >
        {t.actions.duplicate}
      </Button>
      {kind === "expense" || kind === "installment" ? (
        <Button
        disabled={refreshing}
          variant="secondary"
          size="sm"
          icon={<Undo2 className={ic} />}
          onClick={() => {
            const pay = s.cardId ? `card:${s.cardId}` : s.paymentMethodId ? `pm:${s.paymentMethodId}` : s.method === "cibus" ? "cibus" : "cash";
            openQuickAdd({ draft: { ...emptyDraft("refund", options.today, pay), linkedTo: data.id } });
            onClose();
          }}
        >
          {t.actions.refund}
        </Button>
      ) : null}
      <Button disabled={refreshing} variant="ghost" size="sm" icon={<Star className={ic} />} onClick={() => setFav({ name: title, keep: ["category", "merchant", "payment"] })}>
        {t.actions.favorite}
      </Button>
      <span style={{ flex: 1 }} />
      <Button disabled={refreshing} variant="ghost" size="sm" className="ex-btn--danger-text" icon={<Trash2 className={ic} />} onClick={() => setConfirmDelete(true)}>
        {t.actions.delete}
      </Button>
    </div>
  ) : null;

  return (
    <>
      <Drawer.Backdrop isOpen={!!id} onOpenChange={(o: boolean) => !o && onClose()}>
        <Drawer.Content placement={mobile ? "bottom" : "right"}>
          <Drawer.Dialog aria-label={title || t.title} className="ex-panel-drawer">
            <Drawer.Header>
              <Drawer.Heading>{title || t.title}</Drawer.Heading>
              <Drawer.CloseTrigger aria-label={t.close} />
            </Drawer.Header>
            <Drawer.Body>{body}</Drawer.Body>
            {foot ? <Drawer.Footer>{foot}</Drawer.Footer> : null}
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>

      {data && s ? (
        <ConfirmDialog
          isOpen={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          title={t.deleteDialog.title.replace("{name}", title)}
          cancelLabel={c.cancel}
          confirmLabel={t.deleteDialog.confirm}
          danger
          error={error}
          impact={[
            { label: t.deleteDialog.amount, to: <Amount value={s.amount} t={c.figures} /> },
            { label: t.deleteDialog.month, to: day(s.date) },
            { label: t.deleteDialog.history, to: t.deleteDialog.historyValue },
          ]}
          onConfirm={async () => {
            const r = await deleteTransactionAction(data.id, data.revision);
            if (!r.ok) return setError(c.errors[r.error]);
            toast(t.deleteDialog.done);
            setConfirmDelete(false);
            onClose();
            onChanged();
          }}
        />
      ) : null}

      {data && s && fav ? (
        <ConfirmDialog
          isOpen
          onClose={() => setFav(null)}
          title={t.favoriteDialog.title}
          cancelLabel={c.cancel}
          confirmLabel={c.create}
          confirmDisabled={!fav.name.trim()}
          onConfirm={async () => {
            const d = draftFromTransaction(s, "duplicate", options.today);
            if (!d) return;
            const r = await createFavoriteAction(fav.name.trim(), favoriteFromDraft(d, fav.keep));
            toast(r.ok ? t.favoriteDialog.done.replace("{name}", fav.name.trim()) : c.errors[r.error]);
            if (r.ok) setFav(null);
          }}
        >
          <div className="ex-stack">
            <Field label={t.favoriteDialog.name}>
              <TextInput value={fav.name} onChange={(v) => setFav({ ...fav, name: v })} maxLength={60} autoFocus />
            </Field>
            <span className="ex-label">{t.favoriteDialog.keep}</span>
            <div className="ex-row" style={{ gap: 10, flexWrap: "wrap" }}>
              {FAVORITE_FIELDS.map((f) => (
                <Checkbox key={f} checked={fav.keep.includes(f)} onChange={(v) => setFav({ ...fav, keep: v ? [...fav.keep, f] : fav.keep.filter((x) => x !== f) })}>
                  {q.footer.keep[f]}
                </Checkbox>
              ))}
            </div>
          </div>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
