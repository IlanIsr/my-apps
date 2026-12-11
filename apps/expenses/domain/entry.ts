/**
 * Quick add (spec §25, design `txn-entry.js`): the entry form's draft for
 * each of the 14 operation types, turned into one transaction input for
 * the transaction service. Client-safe, pure, deterministic. The form shows
 * the same errors the server enforces (the service re-validates everything).
 *
 * Rules (approved decisions in DECISIONS.md):
 * - cash expenses are rounded to 10 agorot: the transaction amount is what
 *   was paid; `cashRounding` keeps the difference for display; allocations
 *   absorb it by largest remainder (C-02, D-011);
 * - litres × price per litre gives the amount, rounded once (`mulDiv`);
 * - detail lines and splits are one expense (allocation lines);
 * - a deferred card is debited on its day of the next month (clamped,
 *   D-010), expected until the statement; an immediate card, cash, Cibus or
 *   a custom method on the day (expected when the date is in the future);
 * - a refund is linked to its purchase and inherits its categories in
 *   proportion (D-001); an expected reimbursement stays pending, no cash;
 * - an instalment purchase is one expense with N expected debits keeping
 *   the first debit's day (P14); financing fees are a separate expense;
 * - a third-party purchase has no cash; an adjustment needs a reason.
 */

import { largestRemainder } from "./allocation";
import { deferredDebitDate } from "./cards";
import { type IsoDate, addMonthsClamped, compareDates, isIsoDate } from "./dates";
import { type Agorot, cashRound, mulDiv, parseShekels } from "./money";

export const ENTRY_KINDS = [
  "expense",
  "income",
  "transfer",
  "refund",
  "reimbursement",
  "loan_in",
  "loan_pay",
  "debt_in",
  "debt_pay",
  "lent",
  "recv_pay",
  "installment",
  "thirdparty",
  "adjust",
] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

/** The three main types shown as a segmented control; the others sit under « Autre… ». */
export const MAIN_ENTRY_KINDS = ["expense", "income", "transfer"] as const satisfies readonly EntryKind[];

export type Direction = "in" | "out" | "neutral" | "none";

/** Which way money moves for an entry type (an adjustment: by its sign). */
export function entryDirection(kind: EntryKind, sign: number): Direction {
  switch (kind) {
    case "income":
    case "refund":
    case "reimbursement":
    case "loan_in":
    case "debt_in":
    case "recv_pay":
      return "in";
    case "transfer":
      return "neutral";
    case "thirdparty":
      return "none";
    case "adjust":
      return sign < 0 ? "out" : "in";
    default:
      return "out";
  }
}

/** Kinds that pay with a payment source (cash, card, Cibus, custom method); the others name an account. */
const PAID_WITH_SOURCE: readonly EntryKind[] = ["expense", "refund", "installment"];

export interface EntryDraft {
  kind: EntryKind;
  /** Typed amount (shekels); signed for an adjustment. Ignored when litres or components give it. */
  amount: string;
  date: IsoDate;
  categoryId: string | null;
  merchantId: string | null;
  storeId: string | null;
  /** `cash` | `cibus` | `card:<id>` | `pm:<id>` | `bank:<account id>` (expense, refund, instalment purchase). */
  payment: string;
  /** Credited / debited account (income, transfer source, reimbursement, loans, debts, adjustment). */
  accountId: string | null;
  toAccountId: string | null;
  /**
   * A transfer whose money comes out through a card (D-047): cash withdrawn with that card. The source account is
   * the card's; the out leg follows the card's debit, the in leg is the day the cash was received.
   */
  viaCard?: string | null;
  /** Debit date typed by the user instead of the estimate. */
  settlementDate: IsoDate | null;
  liters: { quantity: string; pricePerLiter: string } | null;
  lines: { label: string; amount: string }[] | null;
  split: { categoryId: string | null; amount: string }[] | null;
  fixedVariable: "fixed" | "variable" | null;
  recurring: boolean;
  note: string;
  /** Refund / reimbursement: the original purchase. */
  linkedTo: string | null;
  /** Reimbursement still to receive. */
  expected: boolean;
  commitmentId: string | null;
  /** Person / payer / income source. */
  counterparty: string;
  components: { principal: string; interest: string; fees: string } | null;
  /**
   * A loan repayment whose split is not known yet (D-046): the typed amount is the confirmed payment, `components`
   * is null. Said explicitly — an empty split is otherwise an error, never read as « unknown ».
   */
  allocationUnknown?: boolean;
  installments: { count: string; first: IsoDate; fees: string } | null;
  /** The envelope funding the purchase (expense, refund); null = none. */
  envelopeId: string | null;
  /**
   * P-5: part of a purchase paid otherwise — in cash (the wallet) or with the meal card — the rest by `payment`.
   * One purchase, one receipt, two settlements; nothing else changes. null = paid entirely by `payment`.
   */
  otherPart?: { accountId: string; amount: string } | null;
}

export function emptyDraft(kind: EntryKind, today: IsoDate, payment: string): EntryDraft {
  return {
    kind,
    amount: "",
    date: today,
    categoryId: null,
    merchantId: null,
    storeId: null,
    payment,
    accountId: null,
    toAccountId: null,
    settlementDate: null,
    liters: null,
    lines: null,
    split: null,
    fixedVariable: null,
    recurring: false,
    note: "",
    linkedTo: null,
    expected: false,
    commitmentId: null,
    counterparty: "",
    components: null,
    installments: null,
    envelopeId: null,
  };
}

export interface EntryContext {
  today: IsoDate;
  /** Active cards with the debit configuration in force for the entry's month. */
  cards: { id: string; accountId: string; debitType: "immediate" | "deferred"; debitDay: number | null }[];
  methods: { id: string; accountId: string }[];
  cashAccountId: string | null;
  cibusAccountId: string | null;
  /** Active accounts an expense can be debited from directly (direct debit, transfer). */
  bankAccountIds?: readonly string[];
  /** The purchase a refund / reimbursement is linked to. */
  original: { id: string; amount: Agorot; allocations: { categoryId: string | null; amount: Agorot }[] } | null;
  /** « Intérêts & frais financiers »: repayment interest and fees, instalment financing fees. */
  feesCategoryId: string | null;
  /** Personal debt / receivable being repaid: what is outstanding at the entry date (null = unknown). */
  outstanding?: Agorot | null;
}

export type EntryError =
  | "amount"
  | "date"
  | "liters"
  | "lines"
  | "split"
  | "category"
  | "accounts"
  | "original"
  | "refundTooLarge"
  | "counterparty"
  | "reason"
  | "installments"
  | "payment"
  | "commitment"
  | "components"
  | "exceedsOutstanding";

export interface TransactionDraft {
  kind: "income" | "expense" | "refund" | "reimbursement" | "transfer" | "borrowing" | "repayment" | "lending" | "collection" | "adjustment";
  date: IsoDate;
  amount: Agorot;
  funding: "personal" | "third_party";
  status: "confirmed" | "pending";
  method: "cash" | "card" | "bank" | "cibus" | "other" | null;
  merchantId: string | null;
  storeId: string | null;
  accountId: string | null;
  counterAccountId: string | null;
  cardId: string | null;
  paymentMethodId: string | null;
  commitmentId: string | null;
  components: { principal: Agorot; interest: Agorot; fees: Agorot } | null;
  direction: "in" | "out" | null;
  scheduleComplete: boolean;
  fixedVariable: "fixed" | "variable" | null;
  recurring: boolean;
  note: string | null;
  counterparty: string | null;
  litersMilli: number | null;
  pricePerLiter: Agorot | null;
  cashRounding: Agorot;
  allocations: { categoryId: string | null; amount: Agorot; label: string | null }[];
  settlements: { date: IsoDate | null; amount: Agorot; status: "confirmed" | "expected"; accountId: string | null }[];
  linkedTo: string | null;
  envelopeId: string | null;
}

export interface BuiltEntry {
  transaction: TransactionDraft;
  /** Instalment financing fees: a separate expense. */
  fees: TransactionDraft | null;
  /** A commitment to create with the transaction (none chosen). */
  commitment: { type: "loan" | "debt" | "receivable" | "installment"; name: string | null; counterparty: string | null } | null;
}

export type EntryResult = { ok: true; value: BuiltEntry } | { ok: false; errors: EntryError[] };

/** "32,4" litres → 32 400 millilitres (three decimals at most). */
export function parseQuantityMilli(input: string): number | null {
  const s = input.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,3})?$/.test(s)) return null;
  const [int, frac = ""] = s.split(".");
  const n = Number(int) * 1000 + Number(frac.padEnd(3, "0"));
  return Number.isSafeInteger(n) ? n : null;
}

export interface FuelAmount {
  litersMilli: number;
  pricePerLiter: Agorot;
  /** Quantity × unit price, rounded to the agora (half away from zero). */
  gross: Agorot;
  /** What is paid: the gross amount, or rounded to 10 agorot in cash. */
  paid: Agorot;
  /** paid − gross (cash only). */
  rounding: Agorot;
}

/**
 * FIN-005 — the amount of a purchase entered by the litre, from the quantity
 * and the unit price only (point or comma decimals): never from any other
 * field of the form, so it is shown as soon as both are valid. Null when
 * either is missing or invalid — never a stale amount.
 */
export function fuelAmount(liters: { quantity: string; pricePerLiter: string }, cash: boolean): FuelAmount | null {
  const litersMilli = parseQuantityMilli(liters.quantity);
  const pricePerLiter = positive(liters.pricePerLiter);
  if (!litersMilli || !pricePerLiter) return null;
  const gross = mulDiv(litersMilli, pricePerLiter, 1000);
  const paid = cash ? cashRound(gross) : gross;
  return { litersMilli, pricePerLiter, gross, paid, rounding: paid - gross };
}

const positive = (s: string): Agorot | null => {
  const v = parseShekels(s);
  return v !== null && v > 0 ? v : null;
};
const nonNegative = (s: string): Agorot | null => {
  if (s.trim() === "") return 0;
  const v = parseShekels(s);
  return v !== null && v >= 0 ? v : null;
};

type Paid = Pick<TransactionDraft, "method" | "cardId" | "paymentMethodId" | "accountId"> & {
  settle: (amount: Agorot, date: IsoDate, override: IsoDate | null) => TransactionDraft["settlements"][number];
  card: EntryContext["cards"][number] | null;
};

function paymentOf(payment: string, ctx: EntryContext): Paid | null {
  const onDay = (accountId: string | null) => (amount: Agorot, date: IsoDate, override: IsoDate | null) => {
    const d = override ?? date;
    return { date: d, amount, status: override || compareDates(d, ctx.today) > 0 ? ("expected" as const) : ("confirmed" as const), accountId };
  };
  if (payment === "cash") return { method: "cash", cardId: null, paymentMethodId: null, accountId: ctx.cashAccountId, settle: onDay(ctx.cashAccountId), card: null };
  if (payment === "cibus") return { method: "cibus", cardId: null, paymentMethodId: null, accountId: ctx.cibusAccountId, settle: onDay(ctx.cibusAccountId), card: null };
  if (payment.startsWith("bank:")) {
    const id = payment.slice(5);
    return ctx.bankAccountIds?.includes(id) ? { method: "bank", cardId: null, paymentMethodId: null, accountId: id, settle: onDay(id), card: null } : null;
  }
  if (payment.startsWith("pm:")) {
    const m = ctx.methods.find((x) => x.id === payment.slice(3));
    return m ? { method: "bank", cardId: null, paymentMethodId: m.id, accountId: m.accountId, settle: onDay(m.accountId), card: null } : null;
  }
  if (payment.startsWith("card:")) {
    const c = ctx.cards.find((x) => x.id === payment.slice(5));
    if (!c) return null;
    const settle =
      c.debitType === "deferred" && c.debitDay !== null
        ? (amount: Agorot, date: IsoDate, override: IsoDate | null) => ({
            date: override ?? deferredDebitDate(date, c.debitDay!),
            amount,
            status: "expected" as const,
            accountId: c.accountId,
          })
        : onDay(c.accountId);
    return { method: "card", cardId: c.id, paymentMethodId: null, accountId: c.accountId, settle, card: c };
  }
  return null;
}

const COMMITMENT_KIND: Partial<Record<EntryKind, { kind: TransactionDraft["kind"]; type: "loan" | "debt" | "receivable" }>> = {
  loan_in: { kind: "borrowing", type: "loan" },
  loan_pay: { kind: "repayment", type: "loan" },
  debt_in: { kind: "borrowing", type: "debt" },
  debt_pay: { kind: "repayment", type: "debt" },
  lent: { kind: "lending", type: "receivable" },
  recv_pay: { kind: "collection", type: "receivable" },
};
/** Kinds that create their commitment from the person's name when none is chosen. */
const CREATES_COMMITMENT: readonly EntryKind[] = ["debt_in", "lent"];

export function buildEntry(d: EntryDraft, ctx: EntryContext): EntryResult {
  const errs = new Set<EntryError>();
  const k = d.kind;
  if (!isIsoDate(d.date)) errs.add("date");

  // ── the amount ──
  let gross: Agorot | null = null;
  let litersMilli: number | null = null;
  let pricePerLiter: Agorot | null = null;
  let components: TransactionDraft["components"] = null;
  let direction: TransactionDraft["direction"] = null;
  if (d.liters && (k === "expense" || k === "thirdparty")) {
    const fuel = fuelAmount(d.liters, false);
    if (!fuel) errs.add("liters");
    else ({ litersMilli, pricePerLiter, gross } = fuel);
  } else if (k === "loan_pay" && d.allocationUnknown) {
    // the payment is known, its split is not: nothing is derived from it
    gross = positive(d.amount);
    if (gross === null) errs.add("amount");
    if (d.components) errs.add("components");
  } else if (k === "loan_pay") {
    const c = d.components;
    const p = c ? nonNegative(c.principal) : null;
    const i = c ? nonNegative(c.interest) : null;
    const f = c ? nonNegative(c.fees) : null;
    // the amount field, when typed, is the amount debited: the split must add up to it
    const debited = d.amount.trim() ? parseShekels(d.amount) : null;
    if (p === null || i === null || f === null || p + i + f <= 0) errs.add("components");
    else if (d.amount.trim() && debited !== p + i + f) errs.add("components");
    else {
      components = { principal: p, interest: i, fees: f };
      gross = p + i + f;
    }
  } else if (k === "adjust") {
    const v = parseShekels(d.amount);
    if (v === null || v === 0) errs.add("amount");
    else {
      gross = Math.abs(v);
      direction = v < 0 ? "out" : "in";
    }
  } else {
    gross = positive(d.amount);
    if (gross === null) errs.add("amount");
  }

  // ── payment ──
  const usesSource = PAID_WITH_SOURCE.includes(k);
  const paid = usesSource ? paymentOf(d.payment, ctx) : null;
  if (usesSource && !paid) errs.add("payment");
  // cash withdrawn with a card: the transfer's source is the card (its account, its debit day)
  const withdrawn = k === "transfer" && d.viaCard ? paymentOf(`card:${d.viaCard}`, ctx) : null;
  if (k === "transfer" && d.viaCard && !withdrawn?.card) errs.add("payment");
  const fromAccountId = withdrawn ? withdrawn.accountId : d.accountId;
  if (k === "installment" && paid && !paid.card) errs.add("payment");

  // P-5: a part paid otherwise — with the wallet or the meal card, beside another source; never the whole purchase
  const otherAmount = d.otherPart ? parseShekels(d.otherPart.amount) : null;
  if (d.otherPart) {
    const wallet = d.otherPart.accountId === ctx.cashAccountId || d.otherPart.accountId === ctx.cibusAccountId;
    if (k !== "expense" || !wallet || !paid || paid.accountId === d.otherPart.accountId || paid.method === "cash" || paid.method === "cibus") errs.add("payment");
    if (otherAmount === null || otherAmount <= 0) errs.add("amount");
  }

  // cash rounding: what was paid in coins is the expense
  const amount = gross === null ? null : k === "expense" && paid?.method === "cash" ? cashRound(gross) : gross;
  if (amount !== null && otherAmount !== null && otherAmount >= amount) errs.add("amount");
  const cashRounding = gross !== null && amount !== null ? amount - gross : 0;
  // a cash amount under 5 agorot rounds to nothing paid: not an operation
  if (amount !== null && amount <= 0) errs.add("amount");

  // ── categories ──
  let allocations: TransactionDraft["allocations"] = [];
  const spread = (weights: number[]) => (amount !== null ? largestRemainder(amount, weights) : weights);
  const categorised = k === "expense" || k === "thirdparty" || k === "installment" || k === "income";
  if (categorised) {
    if (d.split && d.split.length > 0) {
      const parts = d.split.map((s) => positive(s.amount));
      if (d.split.length < 2 || parts.some((p) => p === null) || (gross !== null && parts.reduce<number>((s, p) => s + (p ?? 0), 0) !== gross)) errs.add("split");
      else allocations = spread(parts as number[]).map((a, i) => ({ categoryId: d.split![i]!.categoryId, amount: a, label: null }));
    } else if (d.lines && d.lines.length > 0) {
      const parts = d.lines.map((l) => positive(l.amount));
      if (parts.some((p) => p === null) || d.lines.some((l) => !l.label.trim()) || (gross !== null && parts.reduce<number>((s, p) => s + (p ?? 0), 0) !== gross)) errs.add("lines");
      if (!d.categoryId) errs.add("category");
      else if (!errs.has("lines")) allocations = spread(parts as number[]).map((a, i) => ({ categoryId: d.categoryId, amount: a, label: d.lines![i]!.label.trim() }));
    } else if (!d.categoryId) errs.add("category");
    else if (amount !== null) allocations = [{ categoryId: d.categoryId, amount, label: null }];
  }

  // ── links and counterparties ──
  if (k === "refund" && !d.linkedTo) errs.add("original");
  const original = d.linkedTo && ctx.original?.id === d.linkedTo ? ctx.original : null;
  if (k === "refund" && d.linkedTo && !original) errs.add("original");
  if (k === "refund" && original && amount !== null && amount > original.amount) errs.add("refundTooLarge");
  if ((k === "refund" || k === "reimbursement") && original && amount !== null && !errs.has("refundTooLarge")) {
    const weights = original.allocations.length ? original.allocations : [{ categoryId: null, amount: original.amount }];
    allocations = largestRemainder(amount, weights.map((a) => a.amount)).map((a, i) => ({ categoryId: weights[i]!.categoryId, amount: a, label: null }));
  } else if (k === "reimbursement" && d.categoryId && amount !== null) {
    allocations = [{ categoryId: d.categoryId, amount, label: null }];
  }
  const counterparty = d.counterparty.trim() || null;
  if (k === "thirdparty" && !counterparty) errs.add("counterparty");
  const ck = COMMITMENT_KIND[k];
  if (ck && !d.commitmentId) {
    if (CREATES_COMMITMENT.includes(k)) {
      if (!counterparty) errs.add("counterparty");
    } else errs.add("commitment");
  }
  if (k === "adjust" && !d.note.trim()) errs.add("reason");
  // a person is never repaid more than what is outstanding (when it is known)
  if ((k === "debt_pay" || k === "recv_pay") && amount !== null && ctx.outstanding != null && amount > ctx.outstanding) errs.add("exceedsOutstanding");

  // ── accounts ──
  const needsAccount = ["income", "transfer", "loan_in", "loan_pay", "debt_in", "debt_pay", "lent", "recv_pay", "adjust"].includes(k) || (k === "reimbursement" && !d.expected);
  if (needsAccount && !fromAccountId) errs.add("accounts");
  if (k === "transfer" && (!d.toAccountId || d.toAccountId === fromAccountId)) errs.add("accounts");

  // ── instalments ──
  let schedule: { date: IsoDate; amount: Agorot }[] = [];
  let fees: Agorot = 0;
  if (k === "installment") {
    const n = Number(d.installments?.count ?? "");
    const first = d.installments?.first ?? "";
    const f = d.installments ? nonNegative(d.installments.fees) : 0;
    if (!Number.isInteger(n) || n < 2 || n > 120 || !isIsoDate(first) || f === null) errs.add("installments");
    else {
      fees = f;
      if (amount !== null) {
        const parts = largestRemainder(amount, Array.from({ length: n }, () => 1));
        schedule = parts.map((a, i) => ({ date: addMonthsClamped(first, i), amount: a }));
      }
    }
  }

  if (errs.size > 0 || amount === null) {
    const order: EntryError[] = ["amount", "date", "liters", "lines", "split", "category", "accounts", "original", "refundTooLarge", "counterparty", "reason", "installments", "payment", "commitment", "components", "exceedsOutstanding"];
    return { ok: false, errors: order.filter((e) => errs.has(e)) };
  }

  // ── settlements ──
  const onAccount = (accountId: string | null) => ({ date: d.date, amount, status: compareDates(d.date, ctx.today) > 0 ? ("expected" as const) : ("confirmed" as const), accountId });
  let settlements: TransactionDraft["settlements"] = [];
  if (k === "expense" && d.otherPart && otherAmount !== null)
    settlements = [paid!.settle(amount - otherAmount, d.date, d.settlementDate), { date: d.date, amount: otherAmount, status: compareDates(d.date, ctx.today) > 0 ? ("expected" as const) : ("confirmed" as const), accountId: d.otherPart.accountId }];
  else if (k === "expense" || k === "refund") settlements = [paid!.settle(amount, d.date, d.settlementDate)];
  else if (k === "installment") settlements = schedule.map((s) => ({ date: s.date, amount: s.amount, status: "expected" as const, accountId: paid!.accountId }));
  else if (k === "transfer") settlements = [withdrawn ? withdrawn.settle(amount, d.date, d.settlementDate) : onAccount(d.accountId), onAccount(d.toAccountId)];
  else if (k === "reimbursement") settlements = d.expected ? [] : [onAccount(d.accountId)];
  else if (k !== "thirdparty" && k !== "adjust") settlements = [onAccount(d.accountId)];

  if (k === "loan_pay" && components && components.interest + components.fees > 0) {
    allocations = ctx.feesCategoryId ? [{ categoryId: ctx.feesCategoryId, amount: components.interest + components.fees, label: null }] : [];
  }
  if (k === "debt_pay") components = { principal: amount, interest: 0, fees: 0 };

  const kind: TransactionDraft["kind"] =
    k === "installment" || k === "thirdparty" ? "expense" : k === "adjust" ? "adjustment" : (ck?.kind ?? (k as TransactionDraft["kind"]));
  const sourced = paid && (k === "expense" || k === "refund" || k === "installment");
  const transaction: TransactionDraft = {
    kind,
    date: d.date,
    amount,
    funding: k === "thirdparty" ? "third_party" : "personal",
    status: k === "reimbursement" && d.expected ? "pending" : "confirmed",
    method: sourced ? paid.method : withdrawn ? "card" : null,
    merchantId: d.merchantId,
    storeId: d.merchantId ? d.storeId : null,
    accountId: sourced ? paid.accountId : k === "thirdparty" ? null : fromAccountId,
    counterAccountId: k === "transfer" ? d.toAccountId : null,
    cardId: sourced ? paid.cardId : (withdrawn?.cardId ?? null),
    paymentMethodId: sourced ? paid.paymentMethodId : null,
    commitmentId: d.commitmentId,
    components,
    direction,
    scheduleComplete: k === "installment",
    fixedVariable: d.fixedVariable,
    recurring: d.recurring,
    note: d.note.trim() || null,
    counterparty: k === "income" || k === "reimbursement" || k === "thirdparty" ? counterparty : null,
    litersMilli,
    pricePerLiter,
    cashRounding,
    allocations,
    settlements,
    linkedTo: k === "refund" || k === "reimbursement" ? d.linkedTo : null,
    // an envelope funds the user's own purchases (and their refunds), never a third party's
    envelopeId: k === "expense" || k === "refund" ? d.envelopeId : null,
  };

  const feeTx: TransactionDraft | null =
    k === "installment" && fees > 0
      ? {
          ...transaction,
          amount: fees,
          commitmentId: null,
          scheduleComplete: false,
          cashRounding: 0,
          litersMilli: null,
          pricePerLiter: null,
          allocations: [{ categoryId: ctx.feesCategoryId, amount: fees, label: null }],
          settlements: [paid!.settle(fees, d.date, null)],
          note: null,
        }
      : null;

  const commitment: BuiltEntry["commitment"] =
    k === "installment"
      ? { type: "installment", name: null, counterparty: null }
      : ck && !d.commitmentId
        ? { type: ck.type, name: counterparty, counterparty }
        : null;

  return { ok: true, value: { transaction, fees: feeTx, commitment } };
}

// ── back to the form: edit, duplicate, favourites ─────────────────────────────

/** The stored transaction fields the form needs (a subset of the service's view). */
export interface StoredTransaction {
  kind: TransactionDraft["kind"] | "card_settlement";
  date: IsoDate;
  amount: Agorot;
  funding: "personal" | "third_party";
  status: "confirmed" | "pending";
  method: TransactionDraft["method"];
  merchantId: string | null;
  storeId: string | null;
  accountId: string | null;
  counterAccountId: string | null;
  cardId: string | null;
  paymentMethodId: string | null;
  commitmentId: string | null;
  commitmentType: string | null;
  components: { principal: Agorot; interest: Agorot; fees: Agorot } | null;
  direction: "in" | "out" | null;
  fixedVariable: "fixed" | "variable" | null;
  recurring: boolean;
  note: string | null;
  counterparty: string | null;
  litersMilli: number | null;
  pricePerLiter: Agorot | null;
  cashRounding: Agorot;
  allocations: { categoryId: string | null; amount: Agorot; label: string | null }[];
  settlements: { date: IsoDate | null; amount: Agorot; status: "confirmed" | "expected"; viaCardBill: boolean; accountId?: string | null }[];
  linkedTo: string | null;
  envelopeId?: string | null;
}

/** Shekels as the form shows them ("12,30"; "-12,40"). */
export function formatInput(a: Agorot): string {
  const neg = a < 0;
  const v = Math.abs(a);
  return `${neg ? "-" : ""}${Math.floor(v / 100)},${String(v % 100).padStart(2, "0")}`;
}
const formatMilli = (m: number) => {
  const int = Math.floor(m / 1000);
  const frac = String(m % 1000).padStart(3, "0").replace(/0+$/, "");
  return frac ? `${int},${frac}` : String(int);
};

/** The entry type of a stored transaction (card bills are not entered by hand). */
export function entryKindOf(t: Pick<StoredTransaction, "kind" | "funding" | "commitmentType">): EntryKind | null {
  switch (t.kind) {
    case "expense":
      return t.funding === "third_party" ? "thirdparty" : t.commitmentType === "installment" ? "installment" : "expense";
    case "adjustment":
      return "adjust";
    case "borrowing":
      return t.commitmentType === "loan" ? "loan_in" : "debt_in";
    case "repayment":
      return t.commitmentType === "loan" ? "loan_pay" : "debt_pay";
    case "lending":
      return "lent";
    case "collection":
      return "recv_pay";
    case "card_settlement":
      return null;
    default:
      return t.kind;
  }
}

function paymentOfStored(t: StoredTransaction): string {
  if (t.cardId) return `card:${t.cardId}`;
  if (t.paymentMethodId) return `pm:${t.paymentMethodId}`;
  if (t.method === "cibus") return "cibus";
  if (t.method === "bank" && t.accountId && (t.kind === "expense" || t.kind === "refund")) return `bank:${t.accountId}`;
  return "cash";
}

/**
 * The form for a stored transaction: `mode = "edit"` keeps everything; a
 * duplicate starts from today and never carries a debit date, a receipt or a
 * reconciliation (spec §25).
 */
export function draftFromTransaction(t: StoredTransaction, mode: "edit" | "duplicate", today: IsoDate): EntryDraft | null {
  const kind = entryKindOf(t);
  if (!kind) return null;
  const d = emptyDraft(kind, mode === "edit" ? t.date : today, paymentOfStored(t));
  const gross = t.amount - t.cashRounding;
  const cats = [...new Set(t.allocations.map((a) => a.categoryId))];
  const labelled = t.allocations.length > 0 && t.allocations.every((a) => a.label);
  d.amount = kind === "adjust" ? formatInput(t.direction === "out" ? -t.amount : t.amount) : formatInput(gross);
  d.categoryId = cats.length === 1 ? (cats[0] ?? null) : null;
  // lines typed before cash rounding: give the rounding back in proportion (exact inverse of the build)
  const typed =
    t.cashRounding !== 0 && t.allocations.length > 1 ? largestRemainder(gross, t.allocations.map((a) => a.amount)) : t.allocations.map((a) => a.amount);
  if (cats.length > 1) d.split = t.allocations.map((a, i) => ({ categoryId: a.categoryId, amount: formatInput(typed[i]!) }));
  else if (labelled) d.lines = t.allocations.map((a, i) => ({ label: a.label!, amount: formatInput(typed[i]!) }));
  if (t.litersMilli && t.pricePerLiter) d.liters = { quantity: formatMilli(t.litersMilli), pricePerLiter: formatInput(t.pricePerLiter) };
  d.merchantId = t.merchantId;
  d.storeId = t.storeId;
  d.accountId = t.accountId;
  d.toAccountId = t.counterAccountId;
  if (t.kind === "transfer" && t.cardId) d.viaCard = t.cardId;
  // P-5: a settlement on another account than the purchase's source is the part paid otherwise
  const other = t.kind === "expense" ? t.settlements.find((s) => !s.viaCardBill && s.accountId && t.accountId && s.accountId !== t.accountId) : undefined;
  if (other?.accountId) d.otherPart = { accountId: other.accountId, amount: formatInput(other.amount) };
  d.fixedVariable = t.fixedVariable;
  d.recurring = t.recurring;
  d.note = t.note ?? "";
  d.counterparty = t.counterparty ?? "";
  d.envelopeId = t.envelopeId ?? null;
  d.linkedTo = mode === "edit" ? t.linkedTo : null;
  d.expected = t.status === "pending";
  d.commitmentId = kind === "installment" && mode === "duplicate" ? null : t.commitmentId;
  if (t.components && kind === "loan_pay") d.components = { principal: formatInput(t.components.principal), interest: formatInput(t.components.interest), fees: formatInput(t.components.fees) };
  if (!t.components && kind === "loan_pay") d.allocationUnknown = true;
  if (kind === "installment") {
    d.installments = { count: String(t.settlements.length), first: mode === "edit" ? (t.settlements[0]?.date ?? t.date) : today, fees: "" };
  }
  // an edited expense keeps a typed debit date only when it differs from the estimate (the form shows it)
  if (mode === "edit" && (kind === "expense" || kind === "refund") && t.settlements.length === 1 && t.settlements[0]!.status === "expected") {
    d.settlementDate = t.settlements[0]!.date;
  }
  return d;
}

/** Fields a favourite may retain (never a date, a debit, a receipt or a reconciliation). */
export const FAVORITE_FIELDS = ["amount", "category", "merchant", "payment", "accounts", "counterparty", "nature", "envelope", "note"] as const;
export type FavoriteField = (typeof FAVORITE_FIELDS)[number];

export interface FavoriteTemplate {
  kind: EntryKind;
  amount: string | null;
  categoryId: string | null;
  merchantId: string | null;
  storeId: string | null;
  payment: string | null;
  accountId: string | null;
  toAccountId: string | null;
  counterparty: string | null;
  fixedVariable: "fixed" | "variable" | null;
  recurring: boolean;
  note: string | null;
  envelopeId?: string | null;
}

/** A favourite from a form: only the chosen fields; the amount is left out unless asked. */
export function favoriteFromDraft(d: EntryDraft, keep: readonly FavoriteField[]): FavoriteTemplate {
  const k = new Set(keep);
  return {
    kind: d.kind,
    amount: k.has("amount") && d.amount.trim() ? d.amount.trim() : null,
    categoryId: k.has("category") ? d.categoryId : null,
    merchantId: k.has("merchant") ? d.merchantId : null,
    storeId: k.has("merchant") ? d.storeId : null,
    payment: k.has("payment") ? d.payment : null,
    accountId: k.has("accounts") ? d.accountId : null,
    toAccountId: k.has("accounts") ? d.toAccountId : null,
    counterparty: k.has("counterparty") && d.counterparty.trim() ? d.counterparty.trim() : null,
    fixedVariable: k.has("nature") ? d.fixedVariable : null,
    recurring: k.has("nature") ? d.recurring : false,
    note: k.has("note") && d.note.trim() ? d.note.trim() : null,
    envelopeId: k.has("envelope") ? d.envelopeId : null,
  };
}

/** The form a favourite opens: today, the default payment when none is kept — always confirmed by the user. */
export function draftFromFavorite(f: FavoriteTemplate, today: IsoDate, defaultPayment: string): EntryDraft {
  const d = emptyDraft(f.kind, today, f.payment ?? defaultPayment);
  d.amount = f.amount ?? "";
  d.categoryId = f.categoryId;
  d.merchantId = f.merchantId;
  d.storeId = f.storeId;
  d.accountId = f.accountId;
  d.toAccountId = f.toAccountId;
  d.counterparty = f.counterparty ?? "";
  d.fixedVariable = f.fixedVariable;
  d.recurring = f.recurring;
  d.note = f.note ?? "";
  d.envelopeId = f.envelopeId ?? null;
  return d;
}

/**
 * UI-031 — the debit date to show for an operation being entered, from its
 * date and payment method only (never from the rest of the form): a manual
 * date, a deferred card's estimated date (its debit day of the next month), the
 * purchase day for an immediate payment, or nothing for a purchase paid by
 * someone else.
 */
export function debitDateOf(
  d: Pick<EntryDraft, "kind" | "date" | "payment" | "settlementDate"> & { installments?: EntryDraft["installments"] },
  cards: readonly { id: string; debitType: "immediate" | "deferred"; debitDay: number | null }[],
): { kind: "manual" | "estimated" | "immediate" | "not_applicable" | "schedule"; date: IsoDate | null; count?: number | null } {
  if (d.kind === "thirdparty") return { kind: "not_applicable", date: null };
  // QA11-12: an instalment purchase is debited by its own schedule (first instalment, count) — never the card's ordinary debit day
  if (d.kind === "installment") {
    const n = Number(d.installments?.count);
    return { kind: "schedule", date: d.installments?.first && isIsoDate(d.installments.first) ? d.installments.first : null, count: Number.isInteger(n) && n > 0 ? n : null };
  }
  if (d.settlementDate) return { kind: "manual", date: d.settlementDate };
  if (!isIsoDate(d.date)) return { kind: "immediate", date: null };
  const card = d.payment.startsWith("card:") ? cards.find((c) => c.id === d.payment.slice(5)) : null;
  if (card?.debitType === "deferred" && card.debitDay !== null) return { kind: "estimated", date: deferredDebitDate(d.date, card.debitDay) };
  return { kind: "immediate", date: d.date };
}

/**
 * UI-032 / UI-034 / UI-035 — the state of a split (categories) or of detail
 * lines against the total, worded with positive amounts: what remains to
 * allocate, what exceeds the total, a total fully allocated whose lines still
 * lack a category, or complete. Unparsable lines count as 0; no total, no state.
 */
export function allocationState(
  total: string,
  rows: readonly { amount: string; categoryId?: string | null }[],
  opts: { categories: boolean },
): { state: "no_total" | "remaining" | "excess" | "missing_categories" | "complete"; amount: Agorot } {
  const tot = parseShekels(total);
  if (tot === null || tot <= 0) return { state: "no_total", amount: 0 };
  const sum = rows.reduce((s, r) => s + (parseShekels(r.amount) ?? 0), 0);
  if (sum < tot) return { state: "remaining", amount: tot - sum };
  if (sum > tot) return { state: "excess", amount: sum - tot };
  if (opts.categories && rows.some((r) => !r.categoryId)) return { state: "missing_categories", amount: 0 };
  return { state: "complete", amount: 0 };
}
