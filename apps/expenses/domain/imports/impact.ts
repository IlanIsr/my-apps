/**
 * The decisions on a planned statement and their financial impact (spec
 * §20.2 steps 9–10). Client-safe, pure: the review screen and the server
 * read the same rules.
 *
 * Only created transactions add income, expenses, refunds or transfers.
 * A match only enriches an existing transaction (its settlement confirmed),
 * a card bill — matched or new — adds no expense: its purchases are counted
 * once, on their own dates (DECISIONS D-018).
 */

import { type IsoMonth, monthOf } from "../dates";
import { type Agorot } from "../money";
import type { StatementLine } from "./parse";
import type { LineKind, PlannedLine } from "./plan";

export type Decision =
  | { action: "match"; transactionId: string; settlementId: string | null; manual?: boolean; reject?: string[] }
  | {
      action: "create";
      kind: LineKind;
      categoryId: string | null;
      merchantName: string | null;
      merchantId: string | null;
      counterAccountId: string | null;
      /** Refund: the original purchase (existing transaction, or another line of this statement). */
      linkedTo?: string | null;
      linkedToRow?: number | null;
      /** `loan`: the loan the movement belongs to; a debit is a repayment and needs its confirmed split (REAL-036). */
      commitmentId?: string | null;
      components?: { principal: Agorot; interest: Agorot; fees: Agorot } | null;
      /** A loan repayment recorded as the confirmed payment it is, its split not known yet (D-046). */
      allocationUnknown?: boolean;
      reject?: string[];
    }
  | { action: "occurrence"; ruleId: string; dueDate: string; components: { principal: Agorot; interest: Agorot; fees: Agorot } | null; reject?: string[] }
  | { action: "bill"; transactionId: string; settlementId: string; manual?: boolean }
  | { action: "bill-new"; cardId: string; attach: string[] }
  /** A possible duplicate the user identifies as the line already imported: nothing applied. */
  | { action: "skip" }
  | { action: "ignore"; reject?: string[] }
  | { action: "later"; reject?: string[] };

/** Kinds a new transaction can be created as, by the line's direction and source. */
export function creatableKinds(line: Pick<StatementLine, "amount">, source: "bank" | "card"): LineKind[] {
  // a card debit is a purchase or — cash withdrawn with the card (D-047) — a transfer to the wallet
  if (source === "card") return line.amount < 0 ? ["purchase", "transfer"] : ["refund"];
  // `loan`: a debit is a repayment of one of the user's loans, a credit its proceeds
  return line.amount < 0 ? ["expense", "fee", "transfer", "loan"] : ["income", "refund", "reimbursement", "transfer", "loan"];
}

/** Kinds that need an expense / income category to be created. */
export const NEEDS_CATEGORY: ReadonlySet<LineKind> = new Set(["purchase", "expense", "fee", "income", "reimbursement"]);

/** The decision a planned line starts with (nothing is chosen for an ambiguous or review line). */
export function proposedDecision(p: PlannedLine): Decision | null {
  switch (p.status) {
    case "match":
      return { action: "match", transactionId: p.proposal.transactionId!, settlementId: p.proposal.settlementId ?? null };
    case "bill":
      return { action: "bill", transactionId: p.proposal.transactionId!, settlementId: p.proposal.settlementId! };
    case "bill-new":
      return { action: "bill-new", cardId: p.proposal.cardId!, attach: p.proposal.attach ?? [] };
    case "occurrence":
      return { action: "occurrence", ruleId: p.proposal.occurrence!.ruleId, dueDate: p.proposal.occurrence!.dueDate, components: null };
    case "new":
      return {
        action: "create",
        kind: p.kind,
        categoryId: p.categoryId,
        merchantName: null,
        merchantId: p.merchantId,
        counterAccountId: null,
        linkedTo: p.proposal.linkedTo ?? null,
        linkedToRow: p.proposal.linkedToRow ?? null,
      };
    default:
      return null;
  }
}

export interface MonthImpact {
  month: IsoMonth;
  expenses: Agorot;
  incomes: Agorot;
  refunds: Agorot;
  transfers: Agorot;
  /** Card bills debited (no expense: purchases counted once). */
  bills: Agorot;
  /** Existing transactions confirmed by the statement. */
  matched: number;
}

export interface ImportImpact {
  counts: { matched: number; created: number; bills: number; billsNew: number; occurrences: number; ignored: number; later: number; already: number; undecided: number };
  months: MonthImpact[];
  /** Rows still without a decision (ambiguous or to review): the import cannot be applied. */
  undecided: number[];
}

export function importImpact(lines: readonly PlannedLine[], decisions: ReadonlyMap<number, Decision | null>): ImportImpact {
  const counts = { matched: 0, created: 0, bills: 0, billsNew: 0, occurrences: 0, ignored: 0, later: 0, already: 0, undecided: 0 };
  const byMonth = new Map<IsoMonth, MonthImpact>();
  const m = (month: IsoMonth) => {
    let x = byMonth.get(month);
    if (!x) byMonth.set(month, (x = { month, expenses: 0, incomes: 0, refunds: 0, transfers: 0, bills: 0, matched: 0 }));
    return x;
  };
  const undecided: number[] = [];
  for (const p of lines) {
    if (p.status === "already") {
      counts.already++;
      continue;
    }
    if (decisions.get(p.line.row)?.action === "skip") {
      counts.already++;
      continue;
    }
    const d = decisions.get(p.line.row) ?? null;
    if (!d) {
      counts.undecided++;
      undecided.push(p.line.row);
      continue;
    }
    const abs = Math.abs(p.line.amount);
    const month = monthOf(p.line.date);
    switch (d.action) {
      case "match":
        counts.matched++;
        m(month).matched++;
        break;
      case "bill":
      case "bill-new":
        if (d.action === "bill") counts.bills++;
        else counts.billsNew++;
        m(month).bills += abs;
        break;
      case "occurrence":
      case "create": {
        if (d.action === "occurrence") counts.occurrences++;
        else counts.created++;
        const kind = d.action === "create" ? d.kind : p.line.amount < 0 ? "expense" : "income";
        const x = m(month);
        if (kind === "transfer") x.transfers += abs;
        else if (kind === "income") x.incomes += abs;
        else if (kind === "refund" || kind === "reimbursement") x.refunds += abs;
        else x.expenses += abs;
        break;
      }
      case "ignore":
        counts.ignored++;
        break;
      case "later":
        counts.later++;
        break;
    }
  }
  return { counts, months: [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month)), undecided };
}
