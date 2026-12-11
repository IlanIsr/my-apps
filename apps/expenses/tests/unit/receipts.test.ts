import { describe, expect, it } from "vitest";

import { validateOperation } from "@/domain/accounting";
import {
  type ReceiptDraft,
  type ReceiptLine,
  attachDeposits,
  combineLines,
  finalizeErrors,
  lineTotal,
  priceObservations,
  receiptAllocations,
  receiptTotals,
  receiptTransaction,
} from "@/domain/receipts";

const line = (over: Partial<ReceiptLine> = {}): ReceiptLine => ({
  kind: "item",
  productId: "p",
  barcode: null,
  label: "Lait",
  unit: "unit",
  quantityMilli: 1000,
  unitPrice: 590,
  discount: 0,
  deposit: 0,
  categoryId: null,
  regularPrice: null,
  promo: null,
  uncertain: false,
  ...over,
});
const receipt = (over: Partial<ReceiptDraft> = {}): ReceiptDraft => ({
  kind: "personal",
  storeId: "s1",
  date: "2026-11-10",
  declaredTotal: null,
  globalDiscount: 0,
  defaultCategoryId: "groceries",
  payment: { method: "card" },
  lines: [line()],
  ...over,
});

describe("line and receipt totals (exact integers)", () => {
  it("line total = round(quantity × unit price) − discount + deposit; a weighed item rounds once", () => {
    expect(lineTotal(line({ quantityMilli: 3000, unitPrice: 590, discount: 200, deposit: 90 }))).toBe(1660);
    expect(lineTotal(line({ unit: "kg", quantityMilli: 334, unitPrice: 390 }))).toBe(130);
    expect(lineTotal(line({ kind: "adjustment", productId: null, quantityMilli: 1000, unitPrice: -3 }))).toBe(-3);
  });

  it("a global discount is spread over the items by largest remainder, deterministically", () => {
    const t = receiptTotals([line({ unitPrice: 1000 }), line({ unitPrice: 1000 }), line({ unitPrice: 1000 })], 100);
    expect(t).toEqual({ itemsTotal: 3000, adjustments: 0, total: 2900, discountShares: [34, 33, 33] });
  });

  it("deposits and repeated lines from the legacy app are kept", () => {
    const lines = attachDeposits([line({ label: "Coca 1.5" }), line({ label: "פיקדון", productId: null, unitPrice: 30 }), line({ label: "Coca 1.5" })]);
    expect(lines.map((l) => [l.label, l.deposit])).toEqual([
      ["Coca 1.5", 30],
      ["Coca 1.5", 0],
    ]);
    expect(combineLines(lines).map((l) => [l.label, l.quantityMilli, l.deposit])).toEqual([["Coca 1.5", 2000, 30]]);
  });
});

describe("finalizing a receipt", () => {
  it("a final receipt needs a store, lines, identified products and a total that matches the printed one", () => {
    expect(finalizeErrors(receipt())).toEqual([]);
    expect(finalizeErrors(receipt({ storeId: null }))).toEqual(["store"]);
    expect(finalizeErrors(receipt({ lines: [] }))).toEqual(["lines"]);
    expect(finalizeErrors(receipt({ lines: [line({ productId: null })] }))).toEqual(["unidentified"]);
    expect(finalizeErrors(receipt({ declaredTotal: 600 }))).toEqual(["total"]);
    expect(finalizeErrors(receipt({ date: null }))).toEqual(["date"]);
    // a line read from a photo must be confirmed first
    expect(finalizeErrors(receipt({ lines: [line({ uncertain: true })] }))).toEqual(["uncertain"]);
    expect(finalizeErrors(receipt({ lines: [line({ discount: 900 })] }))).toEqual(["negative"]);
    // an explicit adjustment line reconciles it
    expect(finalizeErrors(receipt({ declaredTotal: 600, lines: [line(), line({ kind: "adjustment", productId: null, label: "Arrondi caisse", unitPrice: 10 })] }))).toEqual([]);
  });
});

describe("allocations and the financial transaction", () => {
  const r = receipt({
    globalDiscount: 50,
    lines: [line({ unitPrice: 1000, categoryId: "groceries" }), line({ unitPrice: 500, categoryId: "hygiene" }), line({ unitPrice: 300, productId: "p3" })],
  });
  const defaults = new Map([["p3", "baby"]]);

  it("each line's category: its own, else the product's default, else the receipt's; the total reconciles exactly", () => {
    const a = receiptAllocations(r, defaults);
    expect(a).toEqual([
      { categoryId: "groceries", amount: 972 },
      { categoryId: "hygiene", amount: 486 },
      { categoryId: "baby", amount: 292 },
    ]);
    expect(a.reduce((s, x) => s + x.amount, 0)).toBe(receiptTotals(r.lines, 50).total);
  });

  it("personal: an expense of the user; cash: the amount paid, rounding spread on the allocations (D-012)", () => {
    const t = receiptTransaction({ ...r, payment: { method: "cash" } }, defaults)!;
    expect(t).toMatchObject({ kind: "expense", funding: "personal", amount: 1750, cashRounding: 0 });
    const odd = receiptTransaction({ ...r, globalDiscount: 47, payment: { method: "cash" } }, defaults)!;
    expect(odd).toMatchObject({ amount: 1750, cashRounding: -3 });
    expect(odd.allocations.reduce((s, x) => s + x.amount, 0)).toBe(1750);
    expect(() => validateOperation({ id: "x", kind: "expense", amount: odd.amount, date: r.date!, funding: "personal", status: "confirmed", allocations: odd.allocations, settlements: [] })).not.toThrow();
  });

  it("paid by a third party: consumption only (funding third_party); external: no transaction at all", () => {
    expect(receiptTransaction({ ...r, kind: "third_party" }, defaults)).toMatchObject({ kind: "expense", funding: "third_party", amount: 1750 });
    expect(receiptTransaction({ ...r, kind: "external" }, defaults)).toBeNull();
  });
});

describe("price observations", () => {
  it("one per identified item: printed price, regular price when known, effective paid price per unit — never the cash rounding", () => {
    const r = receipt({
      kind: "external",
      globalDiscount: 30,
      payment: { method: "cash" },
      lines: [
        line({ productId: "milk", quantityMilli: 2000, unitPrice: 590, discount: 100 }),
        line({ productId: "cheese", unit: "kg", quantityMilli: 500, unitPrice: 4990, regularPrice: 5990, promo: { note: "2e à -50 %", condition: "min_quantity", minQuantityMilli: 2000, endDate: "2026-11-30" } }),
        line({ kind: "adjustment", productId: null, label: "Arrondi", unitPrice: 5 }),
      ],
    });
    const obs = priceObservations(r);
    expect(obs.map((o) => [o.productId, o.listedPrice, o.regularPrice, o.effectivePrice, o.promo?.endDate ?? null, o.kind])).toEqual([
      // milk: 2 × 5.90 − 1.00 − 0.09 (its share of the 0.30 global discount) = 10.71 → 5.36 each
      ["milk", 590, 590, 536, null, "external"],
      // cheese: 0.5 kg × 49.90 − 0.21 = 24.74 → 49.48 / kg; the 0.05 adjustment line is never a price
      ["cheese", 4990, 5990, 4948, "2026-11-30", "external"],
    ]);
  });

  it("a promotional line without a known regular price leaves the regular price unknown (never inferred)", () => {
    const o = priceObservations(receipt({ lines: [line({ promo: { note: "Mivtsa", condition: "unknown", minQuantityMilli: null, endDate: null } })] }))[0]!;
    expect(o.regularPrice).toBeNull();
  });
});
