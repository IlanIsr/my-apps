import { describe, expect, it } from "vitest";

import { personalInflation, productFigures } from "@/domain/stats/products";

describe("product analytics (ST-TR-02/03)", () => {
  it("average paid price per unit, units never mixed", () => {
    const f = productFigures(
      [
        { productId: "milk", date: "2026-11-02", unit: "unit", quantityMilli: 2000, paid: 1200 },
        { productId: "milk", date: "2026-11-09", unit: "unit", quantityMilli: 1000, paid: 690 },
        { productId: "apples", date: "2026-11-09", unit: "kg", quantityMilli: 1500, paid: 1485 },
        { productId: "milk", date: "2026-10-30", unit: "unit", quantityMilli: 1000, paid: 500 },
      ],
      "2026-11-01",
      "2026-11-30",
    );
    expect(f.map((p) => [p.productId, p.quantityMilli, p.paid, p.averagePrice])).toEqual([
      ["milk", 3000, 1890, 630],
      ["apples", 1500, 1485, 990],
    ]);
  });

  it("personal inflation on the common basket (current quantities), others left out; none in common → unknown", () => {
    const cur = productFigures([{ productId: "milk", date: "2026-11-02", unit: "unit", quantityMilli: 4000, paid: 2640 }, { productId: "bread", date: "2026-11-02", unit: "unit", quantityMilli: 1000, paid: 900 }], "2026-11-01", "2026-11-30");
    const base = productFigures([{ productId: "milk", date: "2025-11-02", unit: "unit", quantityMilli: 1000, paid: 600 }, { productId: "eggs", date: "2025-11-02", unit: "unit", quantityMilli: 1000, paid: 1500 }], "2025-11-01", "2025-11-30");
    const i = personalInflation(cur, base);
    expect(i).toMatchObject({ common: 1, excluded: 2, current: 2640, base: 2400 });
    expect(i.rate).toBeCloseTo(0.1);
    // one product of two, 2640 of 3540 paid: shown with its share, never as representative
    expect(i.share).toBeCloseTo(2640 / 3540);
    expect(i.representative).toBe(false);
    expect(personalInflation(cur, []).rate).toBeNull();
  });
});
