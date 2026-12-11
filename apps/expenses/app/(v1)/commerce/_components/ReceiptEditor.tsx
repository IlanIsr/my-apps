"use client";

/**
 * Receipt editor (design `COM_PAGES.redit`, spec §17.4): manual entry,
 * barcode scanning, photo reading (always reviewed: read lines stay
 * « à vérifier » until checked), product matching or creation, the three
 * receipt types with their financial effects, live totals checked against
 * the printed total, category allocation preview. A draft saves anything;
 * finalising is refused while the domain says something is missing.
 */

import { Camera, Plus, ScanBarcode, Trash2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { BarcodeScanner } from "@/app/components/BarcodeScanner";
import { cashRound, parseShekels, toShekelsString } from "@/domain/money";
import { type FinalizeError, type ReceiptDraft, type ReceiptKind, type ReceiptLine, finalizeErrors, lineTotal, receiptAllocations, receiptTotals } from "@/domain/receipts";

import { useCommerceTexts } from "../../_ui/commerce-texts";
import { Button, Checkbox, Combo, Field, Select, TextInput } from "../../_ui/controls";
import { Alert, Badge } from "../../_ui/feedback";
import { Amount, type FigureTexts } from "../../_ui/privacy";
import { useToast } from "../../_ui/Toast";
import type { CommonTexts } from "../../settings/_components/common";
import { type SaveOutcome, matchLinesAction, readReceiptPhotoAction, saveReceiptAction } from "../actions";
import { useAppRouter } from "../../_ui/navigation";
import { merchantStoreLabel } from "@/domain/format";

export interface EditorProduct {
  id: string;
  name: string;
  unit: "unit" | "kg";
  barcodes: string[];
  defaultCategoryId: string | null;
}

export interface EditorOptions {
  today: string;
  stores: { id: string; name: string; merchant: string }[];
  products: EditorProduct[];
  categories: { id: string; label: string }[];
  payments: { value: string; label: string }[];
  defaultPayment: string;
  defaultCategoryId: string | null;
  envelopes: { id: string; name: string; categoryIds: string[] }[];
}

interface Row {
  key: string;
  kind: "item" | "adjustment";
  productId: string | null;
  productText: string;
  createProduct: boolean;
  matchedBy: "barcode" | "label" | "name" | null;
  /** Several products fit the printed label: the user picks one (never guessed). */
  candidates: string[];
  barcode: string;
  label: string;
  unit: "unit" | "kg";
  quantity: string;
  unitPrice: string;
  discount: string;
  deposit: string;
  categoryId: string | null;
  regularPrice: string;
  promo: { note: string; condition: "none" | "min_quantity" | "unknown"; min: string; end: string } | null;
  uncertain: boolean;
  open: boolean;
}

export interface EditorInitial {
  id: string;
  revision: number;
  status: "draft" | "final";
  kind: ReceiptKind;
  storeId: string | null;
  date: string | null;
  declaredTotal: number | null;
  globalDiscount: number;
  defaultCategoryId: string | null;
  payment: string | null;
  /** P-5: part paid in cash (agorot), the rest by `payment`. */
  cashPart?: number | null;
  payer: string | null;
  note: string | null;
  source: "manual" | "photo" | "text" | "legacy";
  lines: (ReceiptLine & { productName: string | null })[];
}

let seq = 0;
const newKey = () => `l${++seq}`;
const money = (v: number | null) => (v === null ? "" : toShekelsString(v));
/** "2" pieces → 2000; "0,334" kg → 334. */
function milli(text: string): number | null {
  const s = text.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,3})?$/.test(s)) return null;
  const v = Math.round(Number(s) * 1000);
  return v > 0 && v <= 10_000_000 ? v : null;
}
const milliText = (v: number) => String(v / 1000).replace(".", ",");
const signedAgorot = (text: string) => {
  const s = text.trim();
  if (!s) return null;
  const neg = /^[-−]/.test(s);
  const v = parseShekels(neg ? s.replace(/^[-−]\s*/, "") : s);
  return v === null ? null : neg ? -v : v;
};

function emptyRow(kind: Row["kind"] = "item"): Row {
  return {
    key: newKey(),
    kind,
    productId: null,
    productText: "",
    createProduct: false,
    matchedBy: null,
    candidates: [],
    barcode: "",
    label: "",
    unit: "unit",
    quantity: "1",
    unitPrice: "",
    discount: "",
    deposit: "",
    categoryId: null,
    regularPrice: "",
    promo: null,
    uncertain: false,
    open: false,
  };
}

/** A row as a domain line, or null with the fields that are not valid. */
function toLine(r: Row): { line: ReceiptLine | null; bad: Set<string> } {
  const bad = new Set<string>();
  const q = r.kind === "adjustment" ? 1000 : milli(r.quantity);
  const p = r.kind === "adjustment" ? signedAgorot(r.unitPrice) : parseShekels(r.unitPrice);
  const d = r.discount.trim() ? parseShekels(r.discount) : 0;
  const dep = r.deposit.trim() ? parseShekels(r.deposit) : 0;
  const reg = r.regularPrice.trim() ? parseShekels(r.regularPrice) : null;
  if (q === null) bad.add("quantity");
  if (p === null) bad.add("unitPrice");
  if (d === null) bad.add("discount");
  if (dep === null) bad.add("deposit");
  if (r.regularPrice.trim() && reg === null) bad.add("regularPrice");
  if (!r.label.trim()) bad.add("label");
  const min = r.promo?.condition === "min_quantity" ? milli(r.promo.min) : null;
  if (r.promo && (!r.promo.note.trim() || (r.promo.condition === "min_quantity" && min === null))) bad.add("promo");
  if (bad.size) return { line: null, bad };
  return {
    bad,
    line: {
      kind: r.kind,
      productId: r.kind === "item" ? r.productId : null,
      barcode: r.barcode.trim() || null,
      label: r.label.trim(),
      unit: r.unit,
      quantityMilli: q!,
      unitPrice: p!,
      discount: d!,
      deposit: dep!,
      categoryId: r.categoryId,
      regularPrice: reg,
      promo: r.promo ? { note: r.promo.note.trim(), condition: r.promo.condition, minQuantityMilli: min, endDate: r.promo.end || null } : null,
      uncertain: r.uncertain,
    },
  };
}

/** A photo → a JPEG data URL, at most 2000 px on its long side (never stored). */
async function shrink(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.85);
}

/** `linkTo` (TX-09): entering the receipt of an existing operation — date, total and payment prefilled, saved linked to it. */
export interface ReceiptLinkTarget {
  id: string;
  date: string;
  amount: number;
  payment: string;
  storeId: string | null;
}

export function ReceiptEditor({ opts, initial, c, fig, linkTo = null, returnTo = null }: { opts: EditorOptions; initial: EditorInitial | null; c: CommonTexts; fig: FigureTexts; linkTo?: ReceiptLinkTarget | null; returnTo?: string | null }) {
  const t = useCommerceTexts();
  const e = t.editor;
  const router = useAppRouter();
  const toast = useToast();
  const clientKey = useRef(crypto.randomUUID());
  const [kind, setKind] = useState<ReceiptKind>(initial?.kind ?? "personal");
  const [storeId, setStoreId] = useState<string | null>(initial?.storeId ?? linkTo?.storeId ?? null);
  const [storeText, setStoreText] = useState(() => {
    const s = opts.stores.find((x) => x.id === (initial?.storeId ?? linkTo?.storeId));
    return s ? `${s.merchant} · ${s.name}` : "";
  });
  const [date, setDate] = useState(initial?.date ?? linkTo?.date ?? opts.today);
  const [payment, setPayment] = useState(initial?.payment ?? linkTo?.payment ?? opts.defaultPayment);
  const [payer, setPayer] = useState(initial?.payer ?? "");
  const [cashPart, setCashPart] = useState(money(initial?.cashPart ?? null));
  const [defaultCategoryId, setDefaultCategoryId] = useState<string | null>(initial?.defaultCategoryId ?? opts.defaultCategoryId);
  const [envelopeId, setEnvelopeId] = useState<string | null>(null);
  const [note, setNote] = useState(initial?.note ?? "");
  const [declared, setDeclared] = useState(money(initial?.declaredTotal ?? linkTo?.amount ?? null));
  const [globalDiscount, setGlobalDiscount] = useState(initial?.globalDiscount ? money(initial.globalDiscount) : "");
  const [source, setSource] = useState(initial?.source ?? "manual");
  const [rows, setRows] = useState<Row[]>(() =>
    initial?.lines.length
      ? initial.lines.map((l) => ({
          ...emptyRow(l.kind),
          productId: l.productId,
          productText: l.productName ?? "",
          barcode: l.barcode ?? "",
          label: l.label,
          unit: l.unit,
          quantity: milliText(l.quantityMilli),
          unitPrice: l.kind === "adjustment" ? (l.unitPrice < 0 ? `-${money(-l.unitPrice)}` : money(l.unitPrice)) : money(l.unitPrice),
          discount: l.discount ? money(l.discount) : "",
          deposit: l.deposit ? money(l.deposit) : "",
          categoryId: l.categoryId,
          regularPrice: money(l.regularPrice),
          promo: l.promo ? { note: l.promo.note, condition: l.promo.condition, min: l.promo.minQuantityMilli ? milliText(l.promo.minQuantityMilli) : "", end: l.promo.endDate ?? "" } : null,
          uncertain: l.uncertain,
        }))
      : [emptyRow()],
  );
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [reading, setReading] = useState(false);
  const [duplicates, setDuplicates] = useState<Extract<SaveOutcome, { kind: "duplicate" }>["candidates"] | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);

  const productOf = useMemo(() => new Map(opts.products.map((p) => [p.id, p])), [opts.products]);
  const byBarcode = useMemo(() => new Map(opts.products.flatMap((p) => p.barcodes.map((b) => [b, p] as const))), [opts.products]);
  const catLabel = (id: string | null) => opts.categories.find((x) => x.id === id)?.label ?? "—";

  // the envelope a category funds by default (personal receipts), as in quick add, until the user picks one
  const [envelopeTouched, setEnvelopeTouched] = useState(false);
  const envelope = envelopeTouched ? envelopeId : (opts.envelopes.find((x) => defaultCategoryId && x.categoryIds.includes(defaultCategoryId))?.id ?? null);

  const parsed = rows.map(toLine);
  const lines = parsed.flatMap((p) => (p.line ? [p.line] : []));
  const rowsInvalid = parsed.some((p) => p.bad.size > 0);
  const gd = globalDiscount.trim() ? parseShekels(globalDiscount) : 0;
  const decl = declared.trim() ? signedAgorot(declared) : null;
  const draft: ReceiptDraft = {
    kind,
    storeId,
    date: date || null,
    declaredTotal: decl,
    globalDiscount: gd ?? 0,
    defaultCategoryId,
    payment: { method: payment === "cash" ? "cash" : payment === "cibus" ? "cibus" : payment.startsWith("card:") ? "card" : "bank" },
    // a line created on save counts as identified
    lines: lines.map((l, i) => (l.kind === "item" && !l.productId && rows.filter((r) => toLine(r).line)[i]?.createProduct ? { ...l, productId: "new" } : l)),
  };
  const totals = receiptTotals(draft.lines, draft.globalDiscount);
  const errors: FinalizeError[] = finalizeErrors(draft);
  // P-5: a part paid in cash beside another payment — strictly between nothing and the total
  const cashPartAmount = kind === "personal" && payment !== "cash" && cashPart.trim() ? parseShekels(cashPart) : null;
  const cashPartInvalid = kind === "personal" && payment !== "cash" && cashPart.trim() !== "" && (cashPartAmount === null || cashPartAmount <= 0 || cashPartAmount >= totals.total);
  const blocked = errors.length > 0 || rowsInvalid || gd === null || (declared.trim() !== "" && decl === null) || (kind === "third_party" && !payer.trim()) || (kind === "personal" && !payment) || cashPartInvalid;
  const defaults = new Map(opts.products.map((p) => [p.id, p.defaultCategoryId]));
  const allocations = kind === "external" || !lines.length ? [] : receiptAllocations(draft, defaults, kind === "personal" && payment === "cash" ? cashRound(totals.total) : totals.total);
  const lineDiscounts = draft.lines.reduce((s, l) => s + (l.kind === "item" ? l.discount : 0), 0);

  const setRow = (key: string, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));

  async function autoMatch(next: Row[], store: string | null) {
    const todo = next.filter((r) => r.kind === "item" && !r.productId && (r.barcode || r.label));
    if (!todo.length) return;
    const res = await matchLinesAction(store, todo.map((r) => ({ barcode: r.barcode || null, label: r.label })));
    if (!res.ok) return;
    setRows((rs) =>
      rs.map((r) => {
        const i = todo.findIndex((x) => x.key === r.key);
        const m = i >= 0 ? res.data[i] : null;
        if (!m || r.productId) return r;
        if (m.productId === null) return { ...r, candidates: m.candidates, createProduct: false };
        const p = productOf.get(m.productId);
        return { ...r, productId: m.productId, productText: p?.name ?? r.productText, matchedBy: m.by, candidates: [], createProduct: false };
      }),
    );
  }

  function onScan(code: string) {
    const p = byBarcode.get(code);
    const row: Row = p
      ? { ...emptyRow(), productId: p.id, productText: p.name, label: p.name, unit: p.unit, barcode: code, matchedBy: "barcode" }
      : { ...emptyRow(), barcode: code, createProduct: true };
    setRows((rs) => [...rs.filter((r) => r.label || r.productId || r.unitPrice), row]);
    if (!p) toast(e.scanUnknown(code));
    if (source === "manual") setSource("manual");
    return true;
  }

  async function onPhoto(file: File) {
    setReading(true);
    setNotice(null);
    setServerError(null);
    let r;
    try {
      r = await readReceiptPhotoAction(await shrink(file));
    } catch {
      r = null;
    }
    setReading(false);
    if (!r || !r.ok) return setServerError(r ? c.errors[r.error] : e.photoErrors["photo-unreadable"]);
    if (r.data.kind === "error") return setServerError(e.photoErrors[r.data.code]);
    const d = r.data;
    if (d.storeId && !storeId) {
      const s = opts.stores.find((x) => x.id === d.storeId);
      setStoreId(d.storeId);
      if (s) setStoreText(`${s.merchant} · ${s.name}`);
    } else if (!storeId && d.storeName) setStoreText(d.storeName);
    if (d.date) setDate(d.date);
    if (d.declaredTotal !== null) setDeclared(money(d.declaredTotal));
    setSource("photo");
    const read: Row[] = d.lines.map((l) => ({
      ...emptyRow(),
      productId: l.productId,
      productText: l.productId ? (productOf.get(l.productId)?.name ?? "") : "",
      matchedBy: l.matchedBy,
      candidates: l.candidates,
      createProduct: !l.productId && !l.candidates.length,
      barcode: l.barcode ?? "",
      label: l.label,
      unit: l.unit,
      quantity: milliText(l.quantityMilli),
      unitPrice: money(l.unitPrice),
      discount: l.discount ? money(l.discount) : "",
      deposit: l.deposit ? money(l.deposit) : "",
      // everything read from a photo is checked by the user before it can be finalised
      uncertain: true,
    }));
    setRows((rs) => [...rs.filter((x) => x.label || x.productId || x.unitPrice), ...read]);
    setNotice(e.photoRead(read.length));
  }

  async function save(finalize: boolean, chosen: { mode: "auto" } | { mode: "new" } | { mode: "link"; transactionId: string } = { mode: "auto" }) {
    // entered for an existing operation: linked to it unless another choice was made
    const transaction = linkTo && chosen.mode === "auto" ? ({ mode: "link", transactionId: linkTo.id } as const) : chosen;
    setTried(true);
    setServerError(null);
    if (rowsInvalid || gd === null) return;
    if (finalize && blocked) return;
    setBusy(true);
    const input = {
      clientKey: initial ? null : clientKey.current,
      kind,
      storeId,
      date: date || null,
      declaredTotal: decl,
      globalDiscount: gd,
      defaultCategoryId,
      payment: kind === "personal" ? payment : null,
      otherPart: kind === "personal" && cashPartAmount !== null ? { payment: "cash" as const, amount: cashPartAmount } : null,
      payer: kind === "third_party" ? payer.trim() || null : null,
      note: note.trim() || null,
      source,
      envelopeId: kind === "personal" ? envelope : null,
      finalize,
      transaction,
      lines: rows.map((r) => {
        const l = toLine(r).line!;
        return {
          kind: l.kind,
          productId: l.productId,
          createProduct: r.kind === "item" && !r.productId && r.createProduct,
          barcode: l.barcode && /^[0-9]{3,32}$/.test(l.barcode) ? l.barcode : null,
          label: l.label,
          unit: l.unit,
          quantityMilli: l.quantityMilli,
          unitPrice: l.unitPrice,
          discount: l.discount,
          deposit: l.deposit,
          categoryId: l.categoryId,
          regularPrice: l.regularPrice,
          promo: l.promo,
          uncertain: l.uncertain,
        };
      }),
    };
    const r = await saveReceiptAction(input, initial ? { id: initial.id, expectedRevision: initial.revision } : null);
    setBusy(false);
    if (!r.ok) return setServerError(c.errors[r.error]);
    const o = r.data;
    if (o.kind === "duplicate") return setDuplicates(o.candidates);
    if (o.kind === "rejected") return setServerError(o.errors.map((x) => e.errors[x as FinalizeError] ?? x).join(" "));
    if (o.kind === "entry") return setServerError(e.entryError);
    setDuplicates(null);
    toast(o.receipt.status === "draft" ? e.savedDraft : transaction.mode === "link" ? e.duplicate.linked : e.saved);
    // UI-018: entered from an operation, back to it (its detail open, the register as it was)
    router.push(returnTo && transaction.mode === "link" ? returnTo : `/commerce/receipts/${o.receipt.id}`);
    router.refresh();
  }

  const productOptions = opts.products.map((p) => ({ key: p.id, label: p.barcodes[0] ? `${p.name} · ${p.barcodes[0]}` : p.name }));
  const storeOptions = opts.stores.map((s) => ({ key: s.id, label: merchantStoreLabel(s.merchant, s.name) ?? s.name }));
  const diff = decl === null ? null : decl - totals.total;

  return (
    <div className="ex-stack" style={{ gap: 14 }}>
      {notice ? <Alert severity="info">{notice}</Alert> : null}
      {source === "photo" ? <Alert severity="warning">{e.photoReview}</Alert> : null}

      <section className="ex-card">
        <div className="ex-card__head">
          <span className="ex-card__title">{e.sections.header}</span>
        </div>
        <div className="ex-card__body ex-stack">
          <Field label={e.kind}>
            <div className="cm-types" role="radiogroup" aria-label={e.kind}>
              {(["personal", "third_party", "external"] as const).map((k) => (
                <label key={k} className={`cm-typeopt ${kind === k ? "cm-typeopt--on" : ""}`}>
                  <input type="radio" name="receipt-kind" checked={kind === k} onChange={() => setKind(k)} disabled={!!initial} />
                  <span>
                    <b>{t.receipts.kinds[k]}</b>
                    <span className="ex-subtle" style={{ display: "block", fontSize: 12 }}>
                      {t.receipts.kindHelp[k]}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </Field>
          <div className="cm-form">
            <Field label={e.store} help={opts.stores.length ? e.storeHelp : e.noStores} error={tried && errors.includes("store") ? e.errors.store : null}>
              <Combo
                aria-label={e.store}
                value={storeText}
                placeholder={e.storePlaceholder}
                options={storeOptions}
                onChange={(v) => {
                  setStoreText(v);
                  if (storeId && v !== storeOptions.find((o) => o.key === storeId)?.label) setStoreId(null);
                }}
                onPick={(k) => {
                  setStoreId(k);
                  setStoreText(storeOptions.find((o) => o.key === k)?.label ?? "");
                  void autoMatch(rows, k);
                }}
              />
            </Field>
            <Field label={e.date} error={tried && errors.includes("date") ? e.errors.date : null}>
              <TextInput type="date" value={date} onChange={setDate} />
            </Field>
            {kind === "personal" ? (
              <Field label={e.payment}>
                <Select aria-label={e.payment} value={payment} onChange={setPayment} options={opts.payments.map((p) => ({ key: p.value, label: p.label }))} />
              </Field>
            ) : null}
            {kind === "personal" && payment && payment !== "cash" ? (
              <Field label={e.cashPart} optional={c.optional} help={e.cashPartHelp} error={cashPartInvalid ? e.cashPartError : null}>
                <TextInput value={cashPart} onChange={setCashPart} inputMode="decimal" aria-label={e.cashPart} />
              </Field>
            ) : null}
            {kind === "third_party" ? (
              <Field label={e.payer} error={tried && !payer.trim() ? e.entryError : null}>
                <TextInput value={payer} onChange={setPayer} placeholder={e.payerPlaceholder} />
              </Field>
            ) : null}
            {kind !== "external" ? (
              <Field label={e.defaultCategory} help={e.defaultCategoryHelp}>
                <Select aria-label={e.defaultCategory} value={defaultCategoryId ?? ""} onChange={(v) => setDefaultCategoryId(v || null)} options={opts.categories.map((x) => ({ key: x.id, label: x.label }))} />
              </Field>
            ) : null}
            {kind === "personal" && opts.envelopes.length ? (
              <Field label={e.envelope} optional={c.optional}>
                <Select
                  aria-label={e.envelope}
                  value={envelope ?? ""}
                  onChange={(v) => {
                    setEnvelopeTouched(true);
                    setEnvelopeId(v || null);
                  }}
                  options={[{ key: "", label: e.noEnvelope }, ...opts.envelopes.map((x) => ({ key: x.id, label: x.name }))]}
                />
              </Field>
            ) : null}
            <Field label={e.note} optional={c.optional}>
              <TextInput value={note} onChange={setNote} />
            </Field>
          </div>
        </div>
      </section>

      <section className="ex-card">
        <div className="ex-card__head">
          <span className="ex-card__title">{e.sections.lines}</span>
          <span className="cm-sect__tools">
            <Button size="sm" variant="secondary" icon={<ScanBarcode className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setScanning(true)}>
              {e.scan}
            </Button>
            <Button size="sm" variant="secondary" icon={<Camera className="ex-ic ex-ic--sm" aria-hidden />} disabled={reading} onClick={() => photoInput.current?.click()}>
              {reading ? e.photoReading : e.photo}
            </Button>
            <input
              ref={photoInput}
              type="file"
              accept="image/*"
              capture="environment"
              hidden
              onChange={(ev) => {
                const f = ev.target.files?.[0];
                ev.target.value = "";
                if (f) void onPhoto(f);
              }}
            />
          </span>
        </div>
        <div className="cm-lines">
          {rows.length === 0 ? <p className="ex-subtle" style={{ padding: 16 }}>{e.lines.empty}</p> : null}
          {rows.map((r, i) => {
            const { line, bad } = parsed[i]!;
            const unidentified = tried && r.kind === "item" && !r.productId && !r.createProduct;
            return (
              <div key={r.key} className={`cm-line ${r.uncertain ? "cm-line--low" : ""} ${tried && (bad.size || unidentified) ? "cm-line--err" : ""}`} data-testid="receipt-line">
                <div className="cm-line__prod">
                  {r.kind === "item" ? (
                    <>
                      <Combo
                        aria-label={e.lines.product}
                        value={r.productText}
                        placeholder={e.lines.productPlaceholder}
                        options={productOptions}
                        onChange={(v) => setRow(r.key, { productText: v, ...(r.productId ? { productId: null, matchedBy: null } : {}) })}
                        onPick={(k) => {
                          const p = productOf.get(k);
                          setRow(r.key, { productId: k, productText: p?.name ?? "", matchedBy: null, candidates: [], createProduct: false, label: r.label || p?.name || "", unit: p?.unit ?? r.unit });
                        }}
                      />
                      <TextInput value={r.label} onChange={(v) => setRow(r.key, { label: v })} placeholder={e.lines.label} invalid={tried && bad.has("label")} />
                      <div className="ex-row cm-review">
                        {r.productId && r.matchedBy ? <Badge tone="info">{e.lines.matched[r.matchedBy]}</Badge> : null}
                        {!r.productId && r.candidates.length ? (
                          <>
                            <Badge tone="warning">{e.lines.ambiguous}</Badge>
                            {r.candidates.map((id) => (
                              <Button
                                key={id}
                                size="sm"
                                variant="link"
                                onClick={() => {
                                  const p = productOf.get(id);
                                  setRow(r.key, { productId: id, productText: p?.name ?? "", candidates: [], matchedBy: null, createProduct: false, unit: p?.unit ?? r.unit });
                                }}
                              >
                                {productOf.get(id)?.name ?? id}
                              </Button>
                            ))}
                          </>
                        ) : null}
                        {!r.productId ? (
                          <Checkbox checked={r.createProduct} onChange={(v) => setRow(r.key, { createProduct: v })}>
                            {e.lines.createProduct}
                          </Checkbox>
                        ) : null}
                        {r.uncertain ? (
                          <>
                            <Badge tone="warning">{e.lines.uncertain}</Badge>
                            <Button size="sm" variant="link" onClick={() => setRow(r.key, { uncertain: false })}>
                              {e.lines.confirm}
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </>
                  ) : (
                    <>
                      <TextInput value={r.label} onChange={(v) => setRow(r.key, { label: v })} placeholder={e.lines.adjustmentLabel} invalid={tried && bad.has("label")} />
                      <span className="ex-subtle" style={{ fontSize: 12 }}>
                        {e.lines.adjustmentHelp}
                      </span>
                    </>
                  )}
                </div>
                <label className="cm-line__f">
                  {e.lines.quantity}
                  {r.kind === "item" ? <TextInput value={r.quantity} onChange={(v) => setRow(r.key, { quantity: v })} invalid={tried && bad.has("quantity")} inputMode="decimal" className="cm-in-sm" /> : <span>—</span>}
                </label>
                <label className="cm-line__f">
                  {e.lines.unit}
                  {r.kind === "item" ? (
                    <Select aria-label={e.lines.unit} value={r.unit} onChange={(v) => setRow(r.key, { unit: v as Row["unit"] })} options={[{ key: "unit", label: e.lines.units.unit }, { key: "kg", label: e.lines.units.kg }]} />
                  ) : (
                    <span>—</span>
                  )}
                </label>
                <label className="cm-line__f">
                  {r.kind === "item" ? e.lines.unitPrice : e.lines.adjustment}
                  <TextInput value={r.unitPrice} onChange={(v) => setRow(r.key, { unitPrice: v })} invalid={tried && bad.has("unitPrice")} inputMode="decimal" className="cm-in-sm" />
                </label>
                <label className="cm-line__f">
                  {e.lines.discount}
                  {r.kind === "item" ? <TextInput value={r.discount} onChange={(v) => setRow(r.key, { discount: v })} invalid={tried && bad.has("discount")} inputMode="decimal" className="cm-in-sm" /> : <span>—</span>}
                </label>
                <div className="cm-line__tot">
                  <span className="ex-subtle" style={{ fontSize: 11 }}>
                    {e.lines.total}
                  </span>
                  {line ? <Amount value={lineTotal(line)} t={fig} /> : <span className="ex-subtle">—</span>}
                </div>
                <div className="cm-line__act">
                  {r.kind === "item" ? (
                    <Button size="sm" variant="ghost" onClick={() => setRow(r.key, { open: !r.open })}>
                      {r.open ? e.lines.less : e.lines.more}
                    </Button>
                  ) : null}
                  <Button size="sm" variant="ghost" iconOnly label={e.lines.remove} icon={<Trash2 className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} />
                </div>
                {r.open && r.kind === "item" ? (
                  <div className="cm-newprod">
                    <div className="cm-form">
                      <Field label={e.lines.barcode} optional={c.optional}>
                        <TextInput value={r.barcode} onChange={(v) => setRow(r.key, { barcode: v.replace(/\D/g, "") })} inputMode="numeric" />
                      </Field>
                      <Field label={e.lines.deposit} optional={c.optional}>
                        <TextInput value={r.deposit} onChange={(v) => setRow(r.key, { deposit: v })} invalid={tried && bad.has("deposit")} inputMode="decimal" />
                      </Field>
                      <Field label={e.lines.category}>
                        <Select
                          aria-label={e.lines.category}
                          value={r.categoryId ?? ""}
                          onChange={(v) => setRow(r.key, { categoryId: v || null })}
                          options={[
                            { key: "", label: e.lines.categoryInherit(catLabel((r.productId && productOf.get(r.productId)?.defaultCategoryId) || defaultCategoryId)) },
                            ...opts.categories.map((x) => ({ key: x.id, label: x.label })),
                          ]}
                        />
                      </Field>
                      <Field label={e.lines.regularPrice} optional={c.optional} help={e.lines.regularHelp}>
                        <TextInput value={r.regularPrice} onChange={(v) => setRow(r.key, { regularPrice: v })} invalid={tried && bad.has("regularPrice")} inputMode="decimal" />
                      </Field>
                    </div>
                    <Checkbox checked={!!r.promo} onChange={(v) => setRow(r.key, { promo: v ? { note: "", condition: "unknown", min: "", end: "" } : null })}>
                      {e.lines.promo}
                    </Checkbox>
                    {r.promo ? (
                      <div className="cm-form">
                        <Field label={e.lines.promoNote} error={tried && bad.has("promo") ? e.lines.promoNote : null}>
                          <TextInput value={r.promo.note} onChange={(v) => setRow(r.key, { promo: { ...r.promo!, note: v } })} />
                        </Field>
                        <Field label={e.lines.promoCondition}>
                          <Select
                            aria-label={e.lines.promoCondition}
                            value={r.promo.condition}
                            onChange={(v) => setRow(r.key, { promo: { ...r.promo!, condition: v as "none" | "min_quantity" | "unknown" } })}
                            options={(["unknown", "none", "min_quantity"] as const).map((k) => ({ key: k, label: e.lines.conditions[k] }))}
                          />
                        </Field>
                        {r.promo.condition === "min_quantity" ? (
                          <Field label={e.lines.promoMin}>
                            <TextInput value={r.promo.min} onChange={(v) => setRow(r.key, { promo: { ...r.promo!, min: v } })} inputMode="decimal" />
                          </Field>
                        ) : null}
                        <Field label={e.lines.promoEnd} optional={c.optional}>
                          <TextInput type="date" value={r.promo.end} onChange={(v) => setRow(r.key, { promo: { ...r.promo!, end: v } })} />
                        </Field>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
        <div className="cm-sectfoot">
          <Button size="sm" variant="secondary" icon={<Plus className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setRows((rs) => [...rs, emptyRow()])}>
            {e.lines.add}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setRows((rs) => [...rs, { ...emptyRow("adjustment"), label: e.lines.adjustmentLabel }])}>
            {e.lines.addAdjustment}
          </Button>
        </div>
      </section>

      <div className="cm-grid">
        <section className="ex-card">
          <div className="ex-card__head">
            <span className="ex-card__title">{e.sections.totals}</span>
          </div>
          <div className="ex-card__body ex-stack">
            <div className="cm-form">
              <Field label={e.totals.globalDiscount} optional={c.optional}>
                <TextInput value={globalDiscount} onChange={setGlobalDiscount} invalid={gd === null} inputMode="decimal" />
              </Field>
              <Field label={e.totals.declared} optional={c.optional} help={e.totals.declaredHelp}>
                <TextInput value={declared} onChange={setDeclared} invalid={declared.trim() !== "" && decl === null} inputMode="decimal" />
              </Field>
            </div>
            <dl className="ov-dl">
              <dt>{e.totals.items}</dt>
              <dd>
                <Amount value={totals.itemsTotal} t={fig} />
              </dd>
              {lineDiscounts ? (
                <>
                  <dt className="ex-subtle">{e.totals.lineDiscounts}</dt>
                  <dd>
                    <Amount value={-lineDiscounts} t={fig} />
                  </dd>
                </>
              ) : null}
              {draft.globalDiscount ? (
                <>
                  <dt>{e.totals.globalDiscount}</dt>
                  <dd>
                    <Amount value={-draft.globalDiscount} t={fig} />
                  </dd>
                </>
              ) : null}
              {totals.adjustments ? (
                <>
                  <dt>{e.totals.adjustments}</dt>
                  <dd>
                    <Amount value={totals.adjustments} t={fig} sign="always" />
                  </dd>
                </>
              ) : null}
              <dt>
                <b>{e.totals.total}</b>
              </dt>
              <dd>
                <b>
                  <Amount value={totals.total} t={fig} />
                </b>
              </dd>
              {kind === "personal" && payment === "cash" ? (
                <>
                  <dt>{e.totals.cashPaid}</dt>
                  <dd>
                    <Amount value={cashRound(totals.total)} t={fig} />
                  </dd>
                </>
              ) : null}
              {diff !== null ? (
                <>
                  <dt>{e.totals.difference}</dt>
                  <dd>{diff === 0 ? <Badge tone="success">{e.totals.match}</Badge> : <Amount value={diff} t={fig} sign="always" />}</dd>
                </>
              ) : null}
            </dl>
            {kind === "personal" && payment === "cash" ? <span className="ex-help">{e.totals.cashHelp}</span> : null}
            {diff !== null && diff !== 0 ? (
              <Alert severity="warning">
                <div className="ex-stack" style={{ gap: 6 }}>
                  <b>{e.totals.mismatch}</b>
                  <span>{e.totals.mismatchHelp}</span>
                  {Math.abs(diff) <= 100 ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setRows((rs) => [...rs, { ...emptyRow("adjustment"), label: e.lines.adjustmentLabel, unitPrice: diff < 0 ? `-${money(-diff)}` : money(diff) }])}
                    >
                      {e.totals.addRounding(toShekelsString(diff))}
                    </Button>
                  ) : null}
                </div>
              </Alert>
            ) : null}
          </div>
        </section>
        <section className="ex-card">
          <div className="ex-card__head">
            <span className="ex-card__title">{kind === "external" ? e.sections.effects : e.sections.allocation}</span>
          </div>
          <div className="ex-card__body ex-stack">
            {kind === "external" ? (
              <p className="ex-subtle">{e.allocationEmpty}</p>
            ) : (
              <dl className="ov-dl">
                {allocations.map((a) => (
                  <span key={a.categoryId ?? "none"} style={{ display: "contents" }}>
                    <dt>{catLabel(a.categoryId)}</dt>
                    <dd>
                      <Amount value={a.amount} t={fig} />
                    </dd>
                  </span>
                ))}
              </dl>
            )}
            <ul className="ex-stack" style={{ gap: 4, margin: 0, paddingInlineStart: 18, fontSize: 13 }}>
              {/* FIN-004: the effect in context — a new receipt creates its expense; one attached to an existing operation (or a finalised one being edited) keeps that operation, never a second one */}
              {(kind !== "external" && linkTo ? e.effectsLinked[kind] : kind !== "external" && initial?.status === "final" ? e.effectsUpdate[kind] : e.effects[kind]).map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </div>
        </section>
      </div>

      {tried && errors.length ? (
        <Alert severity="danger">
          <ul style={{ margin: 0, paddingInlineStart: 18 }}>
            {errors.map((x) => (
              <li key={x}>{e.errors[x]}</li>
            ))}
          </ul>
        </Alert>
      ) : null}
      {serverError ? <Alert severity="danger">{serverError}</Alert> : null}

      {linkTo ? (
        <Alert severity="info" data-testid="receipt-link-target">
          {e.linkTarget} <Amount value={linkTo.amount} t={fig} /> · {linkTo.date}
        </Alert>
      ) : null}
      {duplicates ? (
        <section className="ex-card" data-testid="receipt-duplicates">
          <div className="ex-card__head">
            <span className="ex-card__title">{e.duplicate.title}</span>
          </div>
          <div className="ex-card__body ex-stack">
            <p>{e.duplicate.text}</p>
            {duplicates.map((d) => (
              <div className="cm-cand ex-row" key={d.id} style={{ justifyContent: "space-between", gap: 10 }}>
                <span>
                  {d.date} · <Amount value={d.amount} t={fig} />
                </span>
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void save(true, { mode: "link", transactionId: d.id })}>
                  {e.duplicate.link}
                </Button>
              </div>
            ))}
            <Button variant="secondary" disabled={busy} onClick={() => void save(true, { mode: "new" })}>
              {e.duplicate.createNew}
            </Button>
          </div>
        </section>
      ) : null}

      <div className="cm-savebar">
        <span className="ex-subtle" style={{ fontSize: 12, flex: 1 }}>
          {e.draftNote}
        </span>
        {!initial || initial.status === "draft" ? (
          <Button variant="secondary" disabled={busy} onClick={() => void save(false)}>
            {e.saveDraft}
          </Button>
        ) : null}
        <Button variant="primary" disabled={busy} onClick={() => void save(true)}>
          {initial?.status === "final" ? e.saveChanges : e.finalize}
        </Button>
      </div>

      {scanning ? <BarcodeScanner continuous onDetect={onScan} onClose={() => setScanning(false)} t={e.scanTexts} /> : null}
    </div>
  );
}
