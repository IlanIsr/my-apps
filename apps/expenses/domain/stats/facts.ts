/**
 * Analytic facts (spec §22, ACCOUNTING.md). Client-safe, pure.
 *
 * Every statistic about income and expenses (KPIs, breakdowns, trends,
 * custom analysis, report pages, exports, CLI) is a sum of **facts**. A fact
 * is one allocation line of one operation, signed for the measure it feeds,
 * with the attributes analyses group by. Facts follow the accounting model
 * exactly (tested against `postingsOf` / `totals`):
 * - an expense's allocations are `+` expense facts (personal funding), or
 *   consumption-only facts when a third party paid (`personal: false`);
 * - a refund's allocations are `−` expense facts in the month it is received
 *   (D-001), in the original's categories;
 * - a reimbursement is one `−` expense fact without category (it reduces net
 *   expenses, never a category's budget nor consumption);
 * - a repayment contributes only its interest + fees (principal is debt);
 * - income allocations are `+` income facts;
 * - transfers, loans received or given, collections, card bills and
 *   adjustments are not income or expenses: no fact;
 * - pending refunds / reimbursements are not confirmed: no fact (they have
 *   their own indicator).
 * Consumption = purchases (whoever paid) net of refunds; loan interest and
 * fees are expenses but not consumption.
 *
 * Each fact carries both dates: the purchase (recognition) date and the
 * settlement date of its share of the money — an operation paid in several
 * settlements is split in proportion (largest remainder, exact agorot); the
 * part with no settlement yet has an unknown settlement date (never invented).
 * A fact with no money at all (third-party purchase, refund cancelling
 * instalments) is dated at its recognition date in both perspectives.
 */

import { type Operation, type OperationKind, validateOperation } from "../accounting";
import { largestRemainder } from "../allocation";
import { type IsoDate, compareDates } from "../dates";
import type { Agorot } from "../money";
import type { Perspective } from "./periods";

export interface FactAttrs {
  merchantId: string | null;
  storeId: string | null;
  /** `cash` | `cibus` | `bank` | `card:<id>` | `pm:<id>` | null */
  payment: string | null;
  accountId: string | null;
  cardId: string | null;
  fixedVariable: "fixed" | "variable" | null;
  recurring: boolean;
}

export interface Fact extends FactAttrs {
  txId: string;
  measure: "expense" | "income";
  /** Signed agorot: + adds to the measure (refunds and reimbursements are −). */
  amount: Agorot;
  kind: OperationKind;
  /** false = a purchase paid by someone else: consumption only, never a personal expense. */
  personal: boolean;
  categoryId: string | null;
  /** A reimbursement: reduces net expenses only (no category, no budget, no consumption). */
  reimbursement: boolean;
  purchaseDate: IsoDate;
  /** null = unknown (no settlement date yet). */
  settlementDate: IsoDate | null;
  certainty: "confirmed" | "expected" | "unknown";
}

interface Part {
  weight: number;
  date: IsoDate | null;
  certainty: Fact["certainty"];
}

/** The settlement shares of an operation's money (the unscheduled rest has an unknown date). */
function parts(op: Operation): Part[] | null {
  if (op.funding === "third_party" || op.cancelsInstallments) return null;
  const ps: Part[] = op.settlements.map((s) => ({ weight: s.amount, date: s.date, certainty: s.date === null ? "unknown" : s.status }));
  const scheduled = op.settlements.reduce((a, s) => a + s.amount, 0) + (op.cancelledInstallments ?? 0);
  if (op.amount > scheduled) ps.push({ weight: op.amount - scheduled, date: null, certainty: "unknown" });
  return ps.length ? ps : null;
}

function split(amount: Agorot, ps: Part[] | null, base: Omit<Fact, "amount" | "settlementDate" | "certainty">): Fact[] {
  if (!ps) return [{ ...base, amount, settlementDate: base.purchaseDate, certainty: "confirmed" }];
  const shares = largestRemainder(Math.abs(amount), ps.map((p) => p.weight));
  const sign = amount < 0 ? -1 : 1;
  return ps
    .map((p, i) => ({ ...base, amount: sign * shares[i]!, settlementDate: p.date, certainty: p.certainty }))
    .filter((f) => f.amount !== 0);
}

/** The facts of one operation (throws on an invalid operation, like `postingsOf`). */
export function factsOf(op: Operation, attrs: FactAttrs): Fact[] {
  validateOperation(op);
  if (op.status === "pending") return [];
  const ps = parts(op);
  const common = { txId: op.id, kind: op.kind, purchaseDate: op.date, personal: op.funding === "personal", reimbursement: false, ...attrs };
  const lines = (base: number) => (op.allocations.length ? op.allocations : [{ categoryId: null, amount: base }]);
  const out: Fact[] = [];
  switch (op.kind) {
    case "expense":
      for (const a of lines(op.amount)) out.push(...split(a.amount, ps, { ...common, measure: "expense", categoryId: a.categoryId }));
      break;
    case "refund":
      for (const a of lines(op.amount)) out.push(...split(-a.amount, ps, { ...common, measure: "expense", categoryId: a.categoryId }));
      break;
    case "reimbursement":
      out.push(...split(-op.amount, ps, { ...common, measure: "expense", categoryId: null, reimbursement: true }));
      break;
    case "repayment": {
      // a payment whose split is not known yet (D-046) recognises no expense: nothing is derived from an unknown
      const c = op.components;
      const expense = c ? c.interest + c.fees : 0;
      if (expense > 0) {
        // the payment's settlements carry principal too: the expense share follows them in proportion
        for (const a of lines(expense)) out.push(...split(a.amount, ps, { ...common, measure: "expense", categoryId: a.categoryId }));
      }
      break;
    }
    case "income":
      for (const a of lines(op.amount)) out.push(...split(a.amount, ps, { ...common, measure: "income", categoryId: a.categoryId }));
      break;
    default:
      break;
  }
  return out;
}

/** The fact's date in a perspective (null = unknown settlement date). */
export function factDate(f: Fact, perspective: Perspective): IsoDate | null {
  return perspective === "purchase" ? f.purchaseDate : f.settlementDate;
}

export function inRange(d: IsoDate | null, from: IsoDate, to: IsoDate): boolean {
  return d !== null && compareDates(d, from) >= 0 && compareDates(d, to) <= 0;
}

/** Facts of a period in a perspective; `unknown` = settlement perspective facts purchased in the period with no known settlement date. */
export function periodFacts(facts: readonly Fact[], perspective: Perspective, from: IsoDate, to: IsoDate): { facts: Fact[]; unknown: Fact[] } {
  const inside: Fact[] = [];
  const unknown: Fact[] = [];
  for (const f of facts) {
    const d = factDate(f, perspective);
    if (inRange(d, from, to)) inside.push(f);
    else if (d === null && inRange(f.purchaseDate, from, to)) unknown.push(f);
  }
  return { facts: inside, unknown };
}

export interface Figures {
  income: Agorot;
  /** Personal purchases (and loan interest / fees) before refunds. */
  grossExpense: Agorot;
  refunds: Agorot;
  reimbursements: Agorot;
  /** gross − refunds − reimbursements (may be negative). */
  netExpense: Agorot;
  /** What was consumed: personal purchases and third-party-paid ones, net of refunds (reimbursements excluded). */
  consumption: Agorot;
  /** Consumption paid by someone else (never a personal expense). */
  thirdParty: Agorot;
  /** Distinct personal purchases (expense operations) — for averages. */
  purchases: number;
  /** Settlement perspective: part of the net expense on expected (not yet confirmed) settlements. */
  expectedExpense: Agorot;
  /** Settlement perspective: purchases of the period with no known settlement date (listed apart, never 0). */
  unknownSettlement: { amount: Agorot; transactions: number };
}

/** The canonical figures of a set of facts (one place where the formulas live). */
export function figures(inside: readonly Fact[], unknown: readonly Fact[] = []): Figures {
  let income = 0;
  let gross = 0;
  let refunds = 0;
  let reimbursements = 0;
  let consumption = 0;
  let thirdParty = 0;
  let expected = 0;
  const purchases = new Set<string>();
  for (const f of inside) {
    if (f.measure === "income") {
      income += f.amount;
      continue;
    }
    if (!f.personal) {
      thirdParty += f.amount;
      consumption += f.amount;
      continue;
    }
    if (f.reimbursement) reimbursements -= f.amount;
    else {
      // loan interest and fees are expenses, not consumption
      if (f.kind !== "repayment") consumption += f.amount;
      if (f.kind === "refund") refunds -= f.amount;
      else gross += f.amount;
    }
    if (f.kind === "expense") purchases.add(f.txId);
    if (f.certainty === "expected") expected += f.amount;
  }
  const u = unknown.filter((f) => f.measure === "expense" && f.personal);
  return {
    income,
    grossExpense: gross,
    refunds,
    reimbursements,
    netExpense: gross - refunds - reimbursements,
    consumption,
    thirdParty,
    purchases: purchases.size,
    expectedExpense: expected,
    unknownSettlement: { amount: u.reduce((s, f) => s + f.amount, 0), transactions: new Set(u.map((f) => f.txId)).size },
  };
}
