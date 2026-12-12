/**
 * Drill-down links (ST-EX-10): every KPI and every segment opens its source
 * records in the transaction register with the active period, perspective
 * and filters. Client-safe, pure — the register reads the same parameters.
 */

import type { IsoDate } from "../dates";
import type { Perspective } from "./periods";

export interface RegisterDrill {
  from: IsoDate;
  to: IsoDate;
  perspective: Perspective;
  /** A category id, or `none` (operations without a category). */
  category?: string;
  merchant?: string;
  store?: string;
  /** `cash` | `cibus` | `bank` | `card:<id>` | `pm:<id>` */
  payment?: string;
  account?: string;
  card?: string;
  /** Register line kinds (`expense`, `refund`, `income` …), comma-separated in the URL. */
  kinds?: string[];
  nature?: "fixed" | "variable";
  recurring?: "yes" | "no";
  settlement?: "confirmed" | "expected" | "unknown";
}

/** Register line kinds of each accounting kind (the register lists entries, not operation kinds). */
export const REGISTER_KINDS: Record<string, string[]> = {
  expense: ["expense", "installment"],
  refund: ["refund"],
  reimbursement: ["reimbursement"],
  repayment: ["loan_pay", "debt_pay"],
  income: ["income"],
  borrowing: ["loan_in", "debt_in"],
  lending: ["lent"],
  collection: ["recv_pay"],
  card_settlement: ["card_bill"],
};

/** Register kinds of several accounting kinds. */
export function registerKinds(kinds: readonly string[]): string[] {
  return [...new Set(kinds.flatMap((k) => REGISTER_KINDS[k] ?? []))];
}

/**
 * L1 (FUgEGtBb) — the register kinds whose lines can carry a category's personal expense, the breakdown's own facts:
 * purchases and instalment purchases, refunds (negative), and loan and debt payments (their interest and fees only).
 * Explicit, so that refunds (incoming) and payments (non-budgetary) are listed instead of hidden by default.
 */
export const CATEGORY_EXPENSE_KINDS: readonly string[] = registerKinds(["expense", "refund", "repayment"]);

/** `/transactions?…` with the drill's filters. */
export function registerHref(d: RegisterDrill): string {
  const q = new URLSearchParams();
  q.set("from", d.from);
  q.set("to", d.to);
  q.set("perspective", d.perspective);
  for (const k of ["category", "merchant", "store", "payment", "account", "card", "nature", "recurring", "settlement"] as const) {
    const v = d[k];
    if (v) q.set(k, v);
  }
  if (d.kinds?.length) q.set("kinds", d.kinds.join(","));
  return `/transactions?${q.toString()}`;
}

/**
 * The link to ONE operation (REAL-029): the register opens its detail (`open`), optionally filtered to its context so
 * that the list behind the panel shows it — a non-budgetary operation (a card settlement, a transfer) is only listed
 * when its nature is asked for. Every screen uses this; the register still reads the older `tx` parameter.
 */
export function operationHref(id: string, context?: RegisterDrill): string {
  if (!context) return `/transactions?open=${id}`;
  return `${registerHref(context)}&open=${id}`;
}

/** The register filter of an analysis group key (see `groupKey`), or null when it has none (week, weekday, type of a non-register kind). */
export function drillOfGroup(key: string, base: RegisterDrill): RegisterDrill | null {
  const [prefix, ...rest] = key.split(":");
  const value = rest.join(":");
  switch (prefix) {
    case "cat":
      // a category or « none » (zG0aiFZ7): the register filters on it and lists every kind its figure sums
      return { ...base, category: value, kinds: [...CATEGORY_EXPENSE_KINDS] };
    case "reimbursement":
      return { ...base, kinds: registerKinds(["reimbursement"]) };
    case "merchant":
      return { ...base, merchant: value };
    case "store":
      return { ...base, store: value };
    case "pay":
      return { ...base, payment: value };
    case "account":
      return { ...base, account: value };
    case "card":
      return { ...base, card: value };
    case "type":
      return { ...base, kinds: registerKinds([value]) };
    case "nature":
      return value === "none" ? base : { ...base, nature: value as "fixed" | "variable" };
    case "rec":
      return { ...base, recurring: value as "yes" | "no" };
    case "week":
      return { ...base, from: value, to: addSix(value) < base.to ? addSix(value) : base.to };
    default:
      return null;
  }
}

function addSix(d: IsoDate): IsoDate {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 6);
  return t.toISOString().slice(0, 10);
}
