/**
 * Receipts (spec §17, DECISIONS D-016). Client-safe, pure, exact integers.
 *
 * - Three business types: `personal` (an expense of the user), `third_party`
 *   (the user's purchase paid by someone else: consumption, never a personal
 *   outflow) and `external` (someone else's receipt: prices only, never a
 *   transaction). Drafts create nothing.
 * - Money in agorot, quantities in milli-units. A line's total is
 *   `round(q × unit price / 1000) − discount + deposit`, rounded once.
 * - A global discount is spread over the item lines by largest remainder
 *   (C-02); explicit `adjustment` lines (cash-register rounding, a printed
 *   correction) reconcile a total with the printed one and never become
 *   prices.
 * - Cash rounding of a personal cash payment changes what was paid (the
 *   expense, D-012), never a price observation.
 */

import type { Allocation, Funding } from "./accounting";
import { largestRemainder } from "./allocation";
import type { IsoDate } from "./dates";
import { type Agorot, cashRound, mulDiv } from "./money";
import { nameKey } from "./references";

export const RECEIPT_KINDS = ["personal", "third_party", "external"] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];

export const RECEIPT_STATUSES = ["draft", "final"] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

/** `unit` = sold by the piece, `kg` = weighed (price per kg). */
export const LINE_UNITS = ["unit", "kg"] as const;
export type LineUnit = (typeof LINE_UNITS)[number];

/** What is known of a promotion — nothing is ever invented (spec §18.3). */
export interface Promo {
  /** The condition as printed or typed ("2 pour 20 ₪"). */
  note: string;
  /**
   * What the condition is known to be: `none` = no condition, `min_quantity`
   * = at least `minQuantityMilli`, `unknown` = not verifiable (never used by
   * the shopping optimiser).
   */
  condition: "none" | "min_quantity" | "unknown";
  /** Minimum quantity (milli-units) when `condition` is `min_quantity`. */
  minQuantityMilli: number | null;
  /** Last day of validity, when known. */
  endDate: IsoDate | null;
}

export interface ReceiptLine {
  /** `item` = a product bought; `adjustment` = an explicit rounding / correction line. */
  kind: "item" | "adjustment";
  /** null = not identified yet (blocks finalisation of an item). */
  productId: string | null;
  barcode: string | null;
  /** The label exactly as printed. */
  label: string;
  unit: LineUnit;
  quantityMilli: number;
  /** Printed price per piece / kg (signed only for an adjustment). */
  unitPrice: Agorot;
  /** Discount on this line (positive). */
  discount: Agorot;
  /** Bottle / can deposit charged with it (whole line). */
  deposit: Agorot;
  /** Expense category of this line; null = the product's default, else the receipt's. */
  categoryId: string | null;
  /** Regular (non-promotional) price per piece / kg when printed or known. */
  regularPrice: Agorot | null;
  promo: Promo | null;
  /** Read from a photo and not confirmed by the user yet. */
  uncertain: boolean;
}

export interface ReceiptPayment {
  /** Cash is always rounded to 10 agorot by the till (D-012, legacy `payable`). */
  method: "cash" | "card" | "bank" | "cibus" | "other";
}

export interface ReceiptDraft {
  kind: ReceiptKind;
  /** A final receipt always names a real store (spec §17.3). */
  storeId: string | null;
  date: IsoDate | null;
  /** The total printed on the receipt; null = not read. */
  declaredTotal: Agorot | null;
  /** Discount on the whole receipt (positive). */
  globalDiscount: Agorot;
  /** Category of lines whose product has no default. */
  defaultCategoryId: string | null;
  payment: ReceiptPayment;
  lines: ReceiptLine[];
}

export const lineTotal = (l: Pick<ReceiptLine, "quantityMilli" | "unitPrice" | "discount" | "deposit">): Agorot =>
  mulDiv(l.unitPrice, l.quantityMilli, 1000) - l.discount + l.deposit;

export interface ReceiptTotals {
  /** Sum of the item lines. */
  itemsTotal: Agorot;
  /** Sum of the explicit adjustment lines (signed). */
  adjustments: Agorot;
  /** What the receipt adds up to: items + adjustments − global discount. */
  total: Agorot;
  /** The global discount's share of each line (0 on adjustments), by largest remainder. */
  discountShares: Agorot[];
}

export function receiptTotals(lines: readonly ReceiptLine[], globalDiscount: Agorot): ReceiptTotals {
  const totals = lines.map(lineTotal);
  const weights = lines.map((l, i) => (l.kind === "item" ? Math.max(0, totals[i]!) : 0));
  const itemsTotal = totals.reduce((s, t, i) => s + (lines[i]!.kind === "item" ? t : 0), 0);
  const adjustments = totals.reduce((s, t, i) => s + (lines[i]!.kind === "adjustment" ? t : 0), 0);
  const shares = globalDiscount !== 0 && weights.some((w) => w > 0) ? largestRemainder(globalDiscount, weights) : lines.map(() => 0);
  return { itemsTotal, adjustments, total: itemsTotal + adjustments - globalDiscount, discountShares: shares };
}

export type FinalizeError = "store" | "date" | "lines" | "unidentified" | "uncertain" | "negative" | "total";

/**
 * Why a receipt cannot be finalised yet (empty = it can). A draft keeps
 * everything typed; only a final receipt creates prices and money.
 */
export function finalizeErrors(r: ReceiptDraft): FinalizeError[] {
  const out: FinalizeError[] = [];
  if (!r.storeId) out.push("store");
  if (!r.date) out.push("date");
  const items = r.lines.filter((l) => l.kind === "item");
  if (items.length === 0) out.push("lines");
  if (items.some((l) => !l.productId)) out.push("unidentified");
  if (r.lines.some((l) => l.uncertain)) out.push("uncertain");
  const t = receiptTotals(r.lines, r.globalDiscount);
  if (items.length && (t.total < 0 || items.some((l) => l.quantityMilli <= 0 || l.unitPrice < 0 || lineTotal(l) < 0))) out.push("negative");
  // a printed total that does not match is never silently finalised (spec §17.4)
  if (r.declaredTotal !== null && items.length && t.total !== r.declaredTotal) out.push("total");
  return out;
}

/**
 * Each line's category (its own, else its product's default, else the
 * receipt's), and the receipt total spread over the item lines by largest
 * remainder, then summed per category (first appearance order).
 * `productDefaults` = product id → default expense category at save time:
 * the result is stored, so a later change of a product's default never
 * reclassifies this purchase (spec §17.5).
 */
export function receiptAllocations(r: ReceiptDraft, productDefaults: ReadonlyMap<string, string | null>, amount?: Agorot): Allocation[] {
  const { total } = receiptTotals(r.lines, r.globalDiscount);
  const target = amount ?? total;
  const items = r.lines.filter((l) => l.kind === "item");
  if (items.length === 0) return [{ categoryId: r.defaultCategoryId, amount: target }];
  const weights = items.map((l) => Math.max(0, lineTotal(l)));
  const shares = weights.some((w) => w > 0) ? largestRemainder(target, weights) : items.map((_, i) => (i === 0 ? target : 0));
  const byCat = new Map<string | null, Agorot>();
  items.forEach((l, i) => {
    const cat = l.categoryId ?? (l.productId ? productDefaults.get(l.productId) : null) ?? r.defaultCategoryId;
    byCat.set(cat, (byCat.get(cat) ?? 0) + shares[i]!);
  });
  return [...byCat.entries()].filter(([, a]) => a !== 0).map(([categoryId, a]) => ({ categoryId, amount: a }));
}

export interface ReceiptTransaction {
  kind: "expense";
  funding: Funding;
  /** What was paid (personal cash: rounded to 10 agorot). */
  amount: Agorot;
  /** amount − receipt total (cash rounding, D-012); 0 otherwise. */
  cashRounding: Agorot;
  allocations: Allocation[];
}

/**
 * The financial transaction a final receipt stands for: an expense of the
 * user (personal), a consumption funded by someone else (third_party) —
 * and nothing at all for an external receipt (spec §17.1).
 */
export function receiptTransaction(r: ReceiptDraft, productDefaults: ReadonlyMap<string, string | null>): ReceiptTransaction | null {
  if (r.kind === "external") return null;
  const { total } = receiptTotals(r.lines, r.globalDiscount);
  const rounded = r.kind === "personal" && r.payment.method === "cash";
  const amount = rounded ? cashRound(total) : total;
  return {
    kind: "expense",
    funding: r.kind === "personal" ? "personal" : "third_party",
    amount,
    cashRounding: amount - total,
    allocations: receiptAllocations(r, productDefaults, amount),
  };
}

export interface PriceObservation {
  productId: string;
  storeId: string | null;
  date: IsoDate | null;
  kind: ReceiptKind;
  unit: LineUnit;
  quantityMilli: number;
  /** Printed price per piece / kg. */
  listedPrice: Agorot;
  /** Regular (non-promotional) price per piece / kg; null = unknown, never inferred from a promotion. */
  regularPrice: Agorot | null;
  /** What one piece / kg actually cost: line + global discounts and deposit included, cash rounding and adjustments excluded. */
  effectivePrice: Agorot;
  /** What was paid for the line (global discount share included). */
  paid: Agorot;
  promo: Promo | null;
}

/**
 * One observation per identified item line. External and personal receipts
 * give observations of exactly the same shape and weight (spec §18.1); the
 * receipt kind is provenance only.
 */
export function priceObservations(r: ReceiptDraft): PriceObservation[] {
  const { discountShares } = receiptTotals(r.lines, r.globalDiscount);
  const out: PriceObservation[] = [];
  r.lines.forEach((l, i) => {
    if (l.kind !== "item" || !l.productId || l.quantityMilli <= 0) return;
    const paid = lineTotal(l) - discountShares[i]!;
    out.push({
      productId: l.productId,
      storeId: r.storeId,
      date: r.date,
      kind: r.kind,
      unit: l.unit,
      quantityMilli: l.quantityMilli,
      listedPrice: l.unitPrice,
      // a printed price with a line discount below it is the regular price; a promotional shelf price is not
      regularPrice: l.regularPrice ?? (l.promo ? null : l.unitPrice),
      effectivePrice: mulDiv(paid, 1000, l.quantityMilli),
      paid,
      promo: l.promo,
    });
  });
  return out;
}

// ── capture helpers kept from the legacy app (lib/grocery-logic.ts) ──

/** Labels of a bottle / can deposit line: a charge on the item above, not an item. */
const DEPOSIT = /מיחזור|פיקדון|פקדון|deposit|consigne/i;
export const isDepositLine = (l: Pick<ReceiptLine, "label">) => DEPOSIT.test(l.label);

/** Each deposit line folded into the item above it (its total becomes that item's deposit). */
export function attachDeposits<L extends ReceiptLine>(lines: readonly L[]): L[] {
  const out: L[] = [];
  for (const l of lines) {
    const prev = out.at(-1);
    if (prev && l.kind === "item" && isDepositLine(l) && !isDepositLine(prev)) prev.deposit += Math.max(0, lineTotal(l));
    else out.push({ ...l });
  }
  return out;
}

const lineKey = (l: ReceiptLine) => [l.kind, l.productId ?? l.barcode ?? nameKey(l.label), l.unit, l.unitPrice, l.regularPrice ?? "", l.promo?.note ?? ""].join("|");

/** The same item printed several times becomes one line (quantities, discounts, deposits added). */
export function combineLines<L extends ReceiptLine>(lines: readonly L[]): L[] {
  const by = new Map<string, L>();
  const out: L[] = [];
  for (const l of lines) {
    if (l.kind !== "item") {
      out.push({ ...l });
      continue;
    }
    const k = lineKey(l);
    const first = by.get(k);
    if (first) {
      first.quantityMilli += l.quantityMilli;
      first.discount += l.discount;
      first.deposit += l.deposit;
      first.uncertain = first.uncertain || l.uncertain;
    } else {
      const copy = { ...l };
      by.set(k, copy);
      out.push(copy);
    }
  }
  return out;
}
