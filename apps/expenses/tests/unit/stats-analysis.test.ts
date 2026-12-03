import { describe, expect, it } from "vitest";

import { analyse, dailyNet, effectiveVisual, topWithOthers, visualAllowed } from "@/domain/stats/analysis";
import type { Fact } from "@/domain/stats/facts";

let n = 0;
const fact = (over: Partial<Fact>): Fact => ({
  txId: `t${++n}`,
  measure: "expense",
  amount: 1000,
  kind: "expense",
  personal: true,
  categoryId: "food",
  reimbursement: false,
  purchaseDate: "2026-11-02",
  settlementDate: "2026-11-02",
  certainty: "confirmed",
  merchantId: "m1",
  storeId: null,
  payment: "cash",
  accountId: null,
  cardId: null,
  fixedVariable: null,
  recurring: false,
  ...over,
});
const tree = { parentOf: (id: string) => ({ bakery: "food", cafe: "out" })[id] ?? null };
const cfg = { from: "2026-11-01", to: "2026-11-30", perspective: "purchase" as const, dimension: "category" as const, measure: "sum" as const, filters: { categories: [], payments: [] } };

describe("custom analysis (O-002)", () => {
  it("the visual compatibility rule of the design", () => {
    expect(visualAllowed("category", "sum", "donut")).toBe(true);
    expect(visualAllowed("category", "avg", "donut")).toBe(false);
    expect(visualAllowed("category", "sum", "line")).toBe(false);
    expect(visualAllowed("week", "sum", "line")).toBe(true);
    expect(visualAllowed("weekday", "pct", "donut")).toBe(false);
    expect(effectiveVisual("category", "evo", "bar")).toEqual({ visual: "line", replaced: false });
    expect(effectiveVisual("merchant", "sum", "line")).toEqual({ visual: "bar", replaced: true });
  });

  it("categories roll sub-categories up; refunds net; reimbursements apart; third-party and income never counted", () => {
    const facts = [
      fact({ categoryId: "food", amount: 5000 }),
      fact({ categoryId: "bakery", amount: 2000 }),
      fact({ categoryId: "bakery", amount: -500, kind: "refund" }),
      fact({ categoryId: null, amount: -300, reimbursement: true, kind: "reimbursement" }),
      fact({ categoryId: "food", amount: 9999, personal: false }),
      fact({ categoryId: "salary", amount: 99999, measure: "income" }),
      fact({ categoryId: "cafe", amount: 1200 }),
    ];
    const r = analyse(facts, cfg, tree);
    expect(r.groups.map((g) => [g.key, g.value])).toEqual([
      ["cat:food", 6500],
      ["cat:out", 1200],
      ["reimbursement", -300],
    ]);
    expect(r.total).toBe(7400);
    const sub = analyse(facts, { ...cfg, dimension: "subcategory" }, tree);
    expect(sub.groups.find((g) => g.key === "cat:bakery")!.value).toBe(1500);
    // a filter on a parent keeps its sub-categories
    expect(analyse(facts, { ...cfg, filters: { categories: ["food"], payments: [] } }, tree).total).toBe(6500);
  });

  it("measures: average per transaction, count, share of the total; evo is weekly and chronological", () => {
    const facts = [fact({ amount: 1000, purchaseDate: "2026-11-02" }), fact({ amount: 3000, purchaseDate: "2026-11-10", merchantId: "m2" }), fact({ amount: 2000, purchaseDate: "2026-11-11", merchantId: "m2" })];
    const avg = analyse(facts, { ...cfg, dimension: "merchant", measure: "avg" }, tree);
    expect(avg.groups.map((g) => [g.key, g.value, g.count])).toEqual([
      ["merchant:m2", 2500, 2],
      ["merchant:m1", 1000, 1],
    ]);
    expect(analyse(facts, { ...cfg, dimension: "merchant", measure: "pct" }, tree).groups[0]!.value).toBeCloseTo(5 / 6);
    const evo = analyse(facts, { ...cfg, dimension: "merchant", measure: "evo" }, tree);
    expect(evo.dimension).toBe("week");
    expect(evo.groups.map((g) => [g.key, g.value])).toEqual([
      ["week:2026-11-02", 1000],
      ["week:2026-11-09", 5000],
    ]);
    const wd = analyse(facts, { ...cfg, dimension: "weekday" }, tree);
    expect(wd.groups.map((g) => g.key)).toEqual(["wd:1", "wd:2", "wd:3"]);
  });

  it("settlement perspective: unknown debit dates are reported apart, never on a date", () => {
    const facts = [fact({ amount: 1000, settlementDate: null, certainty: "unknown" }), fact({ amount: 2000, settlementDate: "2026-12-10" }), fact({ amount: 500 })];
    const r = analyse(facts, { ...cfg, perspective: "settlement" }, tree);
    expect(r.total).toBe(500);
    expect(r.unknown).toEqual({ sum: 1000, transactions: 1 });
  });

  it("top n with an expandable « others »; the daily series keeps every day", () => {
    const groups = [5, 4, 3, 2, 1].map((v) => ({ key: `k${v}`, value: v, sum: v, count: 1 }));
    expect(topWithOthers(groups, 3).others).toMatchObject({ value: 3, count: 2 });
    expect(topWithOthers(groups, 5).others).toBeNull();
    const days = dailyNet([fact({ amount: 700, purchaseDate: "2026-11-03" })], "purchase", "2026-11-01", "2026-11-05");
    expect(days.map((d) => d.sum)).toEqual([0, 0, 700, 0, 0]);
  });
});
