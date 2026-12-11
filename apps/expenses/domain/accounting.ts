/**
 * The accounting model (spec §8). Client-safe, pure.
 *
 * Every financial operation is turned into **postings**: signed amounts on a
 * named measure, dated, with a certainty. Every KPI, budget, report, export
 * and CLI figure is a sum of postings: no other code decides what an
 * operation "counts as". See docs/v1/ACCOUNTING.md.
 *
 * Direction (money in / out) and nature (income, expense, refund…) are
 * different things: an incoming movement is not necessarily income and an
 * outgoing one not necessarily an expense.
 *
 * Kinds (one per accounting nature — no overlapping types):
 * - `income`: recognised income.
 * - `expense`: a purchase. `funding: "third_party"` = a personal purchase paid
 *   by someone else (consumption only). An instalment purchase is an expense
 *   with several settlements and a `commitmentId` (P14): one expense on the
 *   purchase date, each instalment a cash settlement on its own date.
 * - `refund`: money back on a purchase; reduces net expense, the original
 *   categories' budget and consumption, on its own date (DECISIONS D-001).
 *   A refund of an instalment purchase may instead *cancel future
 *   instalments* (`cancelsInstallments`): no cash, the commitment shrinks.
 * - `reimbursement`: expense reimbursement (professional, shared); reduces
 *   net expense only.
 * - `transfer`: between two of the user's accounts; each leg is dated by its
 *   own settlement. Cash withdrawn with a card (D-047) is a transfer to the
 *   wallet whose out leg is paid through the card's debit (`viaCardBill`):
 *   the wallet receives the cash on the withdrawal's day, the bank account
 *   moves once, on the debit's day, carried by that debit — never an expense.
 * - `borrowing`: loan disbursement or personal debt received (debt up).
 * - `repayment`: loan / personal debt payment, split principal + interest +
 *   fees; only interest and fees are expenses. A confirmed payment whose
 *   split is not known yet has no `components` (D-046): it moves the cash —
 *   once — and nothing else: no expense, no principal repaid. The unknown is
 *   never read as zero: callers flag such payments (`allocationUnknown`).
 * - `lending`: money lent to someone (receivable up).
 * - `collection`: a receivable being paid back (receivable down).
 * - `card_settlement`: the bank debit paying a deferred card's bill. It moves
 *   the bank account. The consolidated outflow is carried by the linked
 *   operations' own settlements (`viaCardBill`); only the part of the debit
 *   not yet explained by linked operations (`linkedNet`) is posted by the
 *   bill itself, flagged `unreconciled`, so the known debit is neither
 *   understated nor counted twice. The linked operations are passed in by the
 *   service from stored reconciliation links (`postingsOf(bill, { cardBillOps })`);
 *   no caller can hand in a net figure.
 * - `adjustment`: an explicit account correction (never income/expense).
 *
 * All sums go through `MoneySum` (BigInt, guarded) — no unchecked `number`
 * arithmetic on money.
 */

import type { IsoDate } from "./dates";
import { type Agorot, MoneySum } from "./money";

export type OperationKind =
  | "income"
  | "expense"
  | "refund"
  | "reimbursement"
  | "transfer"
  | "borrowing"
  | "repayment"
  | "lending"
  | "collection"
  | "card_settlement"
  | "adjustment";

export type Funding = "personal" | "third_party";

export type Certainty = "confirmed" | "expected" | "unknown";

export interface Allocation {
  categoryId: string | null;
  amount: Agorot;
}

export interface Settlement {
  /** null = the settlement date is not known (never replaced by the recognition date). */
  date: IsoDate | null;
  amount: Agorot;
  status: "confirmed" | "expected";
  /**
   * Account the money moved on; null when unknown or carried by a card bill.
   * For a transfer it names the leg: `accountId` = out, `counterAccountId` = in.
   */
  accountId: string | null;
  /** Set when this settlement is paid through a deferred card's bank debit. */
  viaCardBill?: string;
}

export interface Operation {
  id: string;
  kind: OperationKind;
  /** Positive amount in agorot. */
  amount: Agorot;
  /** Recognition date (purchase date for a purchase). */
  date: IsoDate;
  funding: Funding;
  /** `pending` = an expected refund / reimbursement not received yet. */
  status: "confirmed" | "pending";
  allocations: Allocation[];
  settlements: Settlement[];
  /**
   * true = the settlement schedule is declared complete: settlements (plus
   * cancelled instalments) must add up exactly to the amount. Otherwise a
   * shortfall is an explicit *unscheduled* outstanding amount.
   */
  scheduleComplete?: boolean;
  /** Instalment purchase: part of the schedule cancelled by refunds. */
  cancelledInstallments?: Agorot;
  /** Refund of an instalment purchase that cancels future instalments (no cash). */
  cancelsInstallments?: boolean;
  accountId?: string;
  counterAccountId?: string;
  cardId?: string;
  commitmentId?: string;
  linkedTo?: string;
  components?: { principal: Agorot; interest: Agorot; fees: Agorot };
  /** Only for `adjustment`: which way the correction goes. */
  direction?: "in" | "out";
}

export type Measure =
  | "income"
  | "gross_expense"
  | "refund"
  | "reimbursement"
  | "pending_refund"
  | "pending_reimbursement"
  | "budget"
  | "consumption"
  | "external_cash"
  | "account_cash"
  | "debt"
  | "receivable"
  | "installment_debt";

export interface Posting {
  measure: Measure;
  /** Signed agorot. Cash: + in, − out. Debt/receivable/instalments: + increase. */
  amount: Agorot;
  /** null = unknown date (only for cash postings of unknown settlements). */
  date: IsoDate | null;
  certainty: Certainty;
  sourceId: string;
  categoryId?: string | null;
  accountId?: string | null;
  commitmentId?: string;
  /** Cash posting of the part of an amount that has no settlement yet. */
  unscheduled?: boolean;
  /** Card-bill debit not yet explained by linked operations. */
  unreconciled?: boolean;
}

export class AccountingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountingError";
  }
}

function positive(n: number, what: string) {
  if (!Number.isSafeInteger(n) || n <= 0) throw new AccountingError(`${what} must be a positive integer`);
}

function nonNegative(n: number, what: string) {
  if (!Number.isSafeInteger(n) || n < 0) throw new AccountingError(`${what} must be a non-negative integer`);
}

function sumOf(amounts: Iterable<Agorot>): Agorot {
  const s = new MoneySum();
  for (const a of amounts) s.add(a);
  return s.value();
}

/** The amount whose category split matters (expense part of a repayment). */
function categorisable(op: Operation): Agorot {
  if (op.kind === "repayment") return sumOf([op.components?.interest ?? 0, op.components?.fees ?? 0]);
  return op.amount;
}

/** Settlements of one transfer leg (or all settlements for other kinds). */
function legSettlements(op: Operation, leg?: "out" | "in"): Settlement[] {
  if (op.kind !== "transfer" || !leg) return op.settlements;
  // the out leg: on the source account, or paid through its card's debit (D-047); the in leg: on the other account
  return op.settlements.filter((s) => (leg === "out" ? s.accountId === op.accountId || !!s.viaCardBill : s.accountId === op.counterAccountId && !s.viaCardBill));
}

/**
 * The amount of an operation not covered by any settlement (nor cancelled
 * instalments) yet. For a transfer, per leg.
 */
export function unscheduledAmount(op: Operation, leg?: "out" | "in"): Agorot {
  const s = new MoneySum().add(op.amount);
  for (const x of legSettlements(op, op.kind === "transfer" ? (leg ?? "out") : undefined)) s.sub(x.amount);
  s.sub(op.cancelledInstallments ?? 0);
  return s.value();
}

function checkSchedule(op: Operation, leg?: "out" | "in") {
  const shortfall = unscheduledAmount(op, leg);
  if (shortfall < 0) throw new AccountingError("settlements exceed the amount");
  if (op.scheduleComplete && shortfall !== 0) {
    throw new AccountingError("a complete settlement schedule must add up to the amount");
  }
}

/** A confirmed loan payment whose principal / interest / fees split is not known yet (D-046). */
export const allocationUnknown = (op: Pick<Operation, "kind" | "components">): boolean => op.kind === "repayment" && !op.components;

/** Throws `AccountingError` when an operation breaks an accounting rule. */
export function validateOperation(op: Operation): void {
  positive(op.amount, "amount");
  if (op.funding === "third_party" && op.kind !== "expense") {
    throw new AccountingError("only a purchase can be paid by a third party");
  }
  if (op.kind === "repayment" && op.components) {
    const c = op.components;
    nonNegative(c.principal, "principal");
    nonNegative(c.interest, "interest");
    nonNegative(c.fees, "fees");
    if (sumOf([c.principal, c.interest, c.fees]) !== op.amount) {
      throw new AccountingError("principal + interest + fees must equal the payment");
    }
  }
  if (op.kind === "transfer") {
    if (!op.accountId || !op.counterAccountId || op.accountId === op.counterAccountId) {
      throw new AccountingError("a transfer needs two different accounts");
    }
    const foreign = op.settlements.some((s) => !s.viaCardBill && s.accountId !== op.accountId && s.accountId !== op.counterAccountId);
    if (foreign) throw new AccountingError("a transfer settlement must belong to one of its two accounts");
  }
  if (op.kind === "adjustment" && (!op.accountId || !op.direction)) {
    throw new AccountingError("an adjustment needs an account and a direction");
  }
  if (op.kind === "card_settlement") {
    if (!op.accountId) throw new AccountingError("a card settlement needs the debited account");
    if (op.settlements.length > 1) throw new AccountingError("a card bill is debited once");
  }
  if (op.cancelledInstallments !== undefined) {
    nonNegative(op.cancelledInstallments, "cancelled instalments");
    if (op.kind !== "expense" || !op.commitmentId) {
      throw new AccountingError("only an instalment purchase can have cancelled instalments");
    }
  }
  if (op.cancelsInstallments) {
    if (op.kind !== "refund" || !op.commitmentId) {
      throw new AccountingError("only a refund of an instalment purchase can cancel instalments");
    }
    if (op.settlements.length > 0) {
      throw new AccountingError("a refund that cancels instalments returns no cash");
    }
  }
  for (const s of op.settlements) positive(s.amount, "settlement amount");
  if (op.kind === "transfer") {
    checkSchedule(op, "out");
    checkSchedule(op, "in");
  } else if (!op.cancelsInstallments && op.kind !== "card_settlement" && op.kind !== "adjustment") {
    checkSchedule(op);
  }
  for (const a of op.allocations) positive(a.amount, "allocation amount");
  const base = categorisable(op);
  if (op.allocations.length > 0 && sumOf(op.allocations.map((a) => a.amount)) !== base) {
    throw new AccountingError("allocations must add up to the categorisable amount");
  }
}

function allocationsOrUncategorised(op: Operation): Allocation[] {
  const base = categorisable(op);
  if (base === 0) return [];
  return op.allocations.length > 0 ? op.allocations : [{ categoryId: null, amount: base }];
}

const certaintyOf = (s: Settlement): Certainty => (s.date === null ? "unknown" : s.status);

/**
 * Cash postings from settlements, in the operation's direction (+1 in, −1 out).
 * `external`: consolidated cash flow; `account`: individual account movement.
 */
function cashPostings(
  op: Operation,
  sign: 1 | -1,
  opts: { external: boolean; account: boolean; leg?: "out" | "in" },
): Posting[] {
  const out: Posting[] = [];
  const settlements = legSettlements(op, opts.leg);
  for (const s of settlements) {
    const certainty = certaintyOf(s);
    if (opts.external) {
      out.push({ measure: "external_cash", amount: sign * s.amount, date: s.date, certainty, sourceId: op.id });
    }
    if (opts.account && !s.viaCardBill) {
      out.push({
        measure: "account_cash",
        amount: sign * s.amount,
        date: s.date,
        certainty,
        sourceId: op.id,
        accountId: s.accountId,
      });
    }
  }
  const rest = unscheduledAmount(op, opts.leg);
  if (rest > 0) {
    if (opts.external) {
      out.push({ measure: "external_cash", amount: sign * rest, date: null, certainty: "unknown", sourceId: op.id, unscheduled: true });
    }
    if (opts.account && opts.leg) {
      const accountId = opts.leg === "out" ? op.accountId : op.counterAccountId;
      out.push({
        measure: "account_cash",
        amount: sign * rest,
        date: null,
        certainty: "unknown",
        sourceId: op.id,
        accountId,
        unscheduled: true,
      });
    }
  }
  return out;
}

export interface PostingContext {
  /**
   * For a `card_settlement`: the operations linked to this bill by stored
   * reconciliation relationships (loaded by the service). Required.
   */
  cardBillOps?: readonly Operation[];
}

/** The postings of one operation. Throws `AccountingError` on an invalid one. */
export function postingsOf(op: Operation, ctx: PostingContext = {}): Posting[] {
  validateOperation(op);
  const ps: Posting[] = [];
  const at = (measure: Measure, amount: Agorot, extra: Partial<Posting> = {}): Posting => ({
    measure,
    amount,
    date: op.date,
    certainty: "confirmed",
    sourceId: op.id,
    ...extra,
  });
  const commitment = op.commitmentId ? { commitmentId: op.commitmentId } : {};

  if (op.status === "pending") {
    if (op.kind === "refund") return [at("pending_refund", op.amount, { certainty: "expected" })];
    if (op.kind === "reimbursement") return [at("pending_reimbursement", op.amount, { certainty: "expected" })];
    throw new AccountingError("only a refund or a reimbursement can be pending");
  }

  switch (op.kind) {
    case "income":
      ps.push(at("income", op.amount));
      ps.push(...cashPostings(op, 1, { external: true, account: true }));
      break;

    case "expense": {
      const lines = allocationsOrUncategorised(op);
      for (const a of lines) ps.push(at("consumption", a.amount, { categoryId: a.categoryId }));
      if (op.funding === "third_party") break; // no expense, no budget, no cash
      ps.push(at("gross_expense", op.amount));
      for (const a of lines) ps.push(at("budget", a.amount, { categoryId: a.categoryId }));
      ps.push(...cashPostings(op, -1, { external: true, account: true }));
      if (op.commitmentId) {
        // instalment purchase: opened by the purchase, reduced by each confirmed instalment
        ps.push(at("installment_debt", op.amount, commitment));
        for (const s of op.settlements) {
          if (s.status === "confirmed" && s.date) {
            ps.push({ measure: "installment_debt", amount: -s.amount, date: s.date, certainty: "confirmed", sourceId: op.id, ...commitment });
          }
        }
      }
      break;
    }

    case "refund": {
      ps.push(at("refund", op.amount));
      for (const a of allocationsOrUncategorised(op)) {
        ps.push(at("budget", -a.amount, { categoryId: a.categoryId }));
        ps.push(at("consumption", -a.amount, { categoryId: a.categoryId }));
      }
      if (op.cancelsInstallments) {
        // no money comes back: the remaining instalments are cancelled instead
        ps.push(at("installment_debt", -op.amount, commitment));
      } else {
        ps.push(...cashPostings(op, 1, { external: true, account: true }));
      }
      break;
    }

    case "reimbursement":
      ps.push(at("reimbursement", op.amount));
      ps.push(...cashPostings(op, 1, { external: true, account: true }));
      break;

    case "transfer":
      ps.push(...cashPostings(op, -1, { external: false, account: true, leg: "out" }));
      ps.push(...cashPostings(op, 1, { external: false, account: true, leg: "in" }));
      break;

    case "borrowing":
      ps.push(at("debt", op.amount, commitment));
      ps.push(...cashPostings(op, 1, { external: true, account: true }));
      break;

    case "repayment": {
      // without its split (D-046): the cash below, and nothing recognised from an allocation nobody knows
      const c = op.components;
      if (c && c.principal > 0) ps.push(at("debt", -c.principal, commitment));
      const expense = c ? sumOf([c.interest, c.fees]) : 0;
      if (expense > 0) {
        ps.push(at("gross_expense", expense));
        for (const a of allocationsOrUncategorised(op)) ps.push(at("budget", a.amount, { categoryId: a.categoryId }));
      }
      ps.push(...cashPostings(op, -1, { external: true, account: true }));
      break;
    }

    case "lending":
      ps.push(at("receivable", op.amount, commitment));
      ps.push(...cashPostings(op, -1, { external: true, account: true }));
      break;

    case "collection":
      ps.push(at("receivable", -op.amount, commitment));
      ps.push(...cashPostings(op, 1, { external: true, account: true }));
      break;

    case "card_settlement": {
      // The bank account moves on the bill's own settlement dates (unknown if not settled yet).
      const settled = op.settlements.length > 0 ? op.settlements : [];
      const s = new MoneySum();
      for (const x of settled) {
        s.add(x.amount);
        ps.push({
          measure: "account_cash",
          amount: -x.amount,
          date: x.date,
          certainty: certaintyOf(x),
          sourceId: op.id,
          accountId: x.accountId ?? op.accountId,
        });
      }
      const missing = new MoneySum().add(op.amount).sub(s.value()).value();
      if (missing > 0) {
        ps.push({ measure: "account_cash", amount: -missing, date: null, certainty: "unknown", sourceId: op.id, accountId: op.accountId, unscheduled: true });
      }
      // Consolidated: only the part of the debit not explained by linked operations.
      if (!ctx.cardBillOps) throw new AccountingError("a card settlement needs its linked operations");
      const residual = cardBillDifference(op, ctx.cardBillOps);
      if (residual !== 0) {
        const debit = settled[0];
        ps.push({
          measure: "external_cash",
          amount: -residual,
          date: debit?.date ?? null,
          certainty: debit ? certaintyOf(debit) : "unknown",
          sourceId: op.id,
          unreconciled: true,
        });
      }
      break;
    }

    case "adjustment":
      ps.push(at("account_cash", op.direction === "in" ? op.amount : -op.amount, { accountId: op.accountId }));
      break;
  }
  return ps;
}

export interface Totals {
  income: Agorot;
  grossExpense: Agorot;
  refunds: Agorot;
  reimbursements: Agorot;
  /** gross − refunds − reimbursements (may be negative). */
  netExpense: Agorot;
  consumption: Agorot;
  /** Confirmed external cash only. */
  externalCash: Agorot;
  debt: Agorot;
  receivable: Agorot;
  installmentDebt: Agorot;
  /** Dedicated indicators — never part of the actual figures above. */
  pendingRefunds: Agorot;
  pendingReimbursements: Agorot;
  expectedExternalCash: Agorot;
  unknownExternalCash: Agorot;
}

const ACTUAL: Partial<Record<Measure, keyof Totals>> = {
  income: "income",
  gross_expense: "grossExpense",
  refund: "refunds",
  reimbursement: "reimbursements",
  consumption: "consumption",
  external_cash: "externalCash",
  debt: "debt",
  receivable: "receivable",
  installment_debt: "installmentDebt",
};

/**
 * Totals of postings (callers filter by date / category / commitment first).
 * Actual measures count **confirmed** postings only; pending refunds and
 * reimbursements and expected / unknown cash have their own indicators.
 */
export function totals(ps: readonly Posting[]): Totals {
  const acc = new Map<keyof Totals, MoneySum>();
  const add = (k: keyof Totals, n: Agorot) => {
    let s = acc.get(k);
    if (!s) acc.set(k, (s = new MoneySum()));
    s.add(n);
  };
  for (const p of ps) {
    if (p.measure === "pending_refund") add("pendingRefunds", p.amount);
    else if (p.measure === "pending_reimbursement") add("pendingReimbursements", p.amount);
    else if (p.certainty !== "confirmed") {
      if (p.measure === "external_cash") add(p.certainty === "expected" ? "expectedExternalCash" : "unknownExternalCash", p.amount);
    } else {
      const key = ACTUAL[p.measure];
      if (key) add(key, p.amount);
    }
  }
  const v = (k: keyof Totals) => acc.get(k)?.value() ?? 0;
  return {
    income: v("income"),
    grossExpense: v("grossExpense"),
    refunds: v("refunds"),
    reimbursements: v("reimbursements"),
    netExpense: new MoneySum().add(v("grossExpense")).sub(v("refunds")).sub(v("reimbursements")).value(),
    consumption: v("consumption"),
    externalCash: v("externalCash"),
    debt: v("debt"),
    receivable: v("receivable"),
    installmentDebt: v("installmentDebt"),
    pendingRefunds: v("pendingRefunds"),
    pendingReimbursements: v("pendingReimbursements"),
    expectedExternalCash: v("expectedExternalCash"),
    unknownExternalCash: v("unknownExternalCash"),
  };
}

/** Outflow sign of an operation's settlements as seen by a card bill (+ = adds to the bill). */
function billSign(op: Operation): 1 | -1 {
  switch (op.kind) {
    case "expense":
    case "repayment":
    case "lending":
    case "transfer": // cash withdrawn with the card (D-047): its out leg is part of the debit
      return 1;
    case "adjustment":
      return op.direction === "in" ? -1 : 1;
    default:
      return -1; // refunds, reimbursements, income, collections credit the card
  }
}

/**
 * Signed net of the settlements of `ops` that this card bill pays
 * (`viaCardBill === bill.id`): purchases add, refunds and other credits
 * subtract.
 *
 * Only settlements that share the bill's own certainty count:
 * - a **confirmed** bill (debit known) counts confirmed linked settlements
 *   only, and each must be dated on the debit date — otherwise the same
 *   money would leave on two dates (`AccountingError`). A linked settlement
 *   still marked expected does not reduce the bill's unreconciled part.
 * - an **expected** bill (upcoming debit) counts expected linked settlements
 *   only; a confirmed settlement on an unconfirmed bill is an error.
 */
export function cardBillLinkedNet(bill: Operation, ops: readonly Operation[]): Agorot {
  if (bill.kind !== "card_settlement") throw new AccountingError("not a card settlement");
  const debit = bill.settlements[0];
  const billConfirmed = !!debit && debit.status === "confirmed" && debit.date !== null;
  const s = new MoneySum();
  for (const op of ops) {
    if (op.status === "pending" || op.kind === "card_settlement") continue;
    for (const x of op.settlements) {
      if (x.viaCardBill !== bill.id) continue;
      const confirmed = x.status === "confirmed" && x.date !== null;
      if (confirmed && !billConfirmed) {
        throw new AccountingError("a settlement is confirmed through a card bill that is not debited yet");
      }
      if (confirmed && x.date !== debit!.date) {
        throw new AccountingError("a settlement paid through a card bill must be dated on the debit date");
      }
      if (confirmed !== billConfirmed) continue; // expected settlement on a confirmed bill: not counted
      if (billSign(op) === 1) s.add(x.amount);
      else s.sub(x.amount);
    }
  }
  return s.value();
}

/**
 * Debit − linked net. 0 = fully reconciled; > 0 = operations missing from
 * the bill; < 0 = more linked than debited (an inconsistency to review).
 */
export function cardBillDifference(bill: Operation, ops: readonly Operation[]): Agorot {
  return new MoneySum().add(bill.amount).sub(cardBillLinkedNet(bill, ops)).value();
}

/**
 * Instalments cancelled on a purchase vs the refunds that cancel them.
 * 0 = consistent. The outstanding commitment is reduced by the refunds'
 * postings only; the purchase's `cancelledInstallments` only shortens its
 * schedule, so nothing is deducted twice.
 */
export function installmentCancellationDifference(purchase: Operation, refunds: readonly Operation[]): Agorot {
  if (purchase.kind !== "expense" || !purchase.commitmentId) {
    throw new AccountingError("not an instalment purchase");
  }
  const s = new MoneySum().add(purchase.cancelledInstallments ?? 0);
  for (const r of refunds) {
    if (r.kind === "refund" && r.cancelsInstallments && r.commitmentId === purchase.commitmentId && r.status === "confirmed") {
      s.sub(r.amount);
    }
  }
  return s.value();
}
