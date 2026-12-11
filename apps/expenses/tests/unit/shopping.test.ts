import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { Observation } from "@/domain/prices";
import { type OptimizeInput, compareOnCommon, optimize, quoteItem, storeBaskets } from "@/domain/shopping";

const today = "2026-11-30";
const cfg = { ref: "regular" as const, maxAgeDays: 90, usePromos: true, today };

/** cost[item][store] in agorot, null = no usable price. */
const input = (cost: (number | null)[][], over: Partial<OptimizeInput> = {}): OptimizeInput => ({
  stores: cost[0]?.map((_, j) => `s${j}`) ?? [],
  quotes: cost.map((row) => row.map((c) => (c === null ? null : { cost: c }))),
  mode: "balanced",
  maxStores: 2,
  minSaving: 1500,
  favorites: [],
  ...over,
});

describe("optimisation modes (spec §19.1)", () => {
  const cost = [
    [1000, 1200, 900],
    [500, 300, 600],
    [2000, 2100, 1000],
  ];
  it("single store: the cheapest complete store", () => {
    expect(optimize(input(cost, { mode: "single" }))).toMatchObject({ stores: ["s2"], total: 2500, complete: true, missing: [] });
  });
  it("lowest: every item at its cheapest store, no store limit", () => {
    expect(optimize(input(cost, { mode: "lowest" }))).toMatchObject({ stores: ["s1", "s2"], total: 2200, assignment: ["s2", "s1", "s2"] });
  });
  it("balanced: another store only when it saves at least the minimum", () => {
    // s2 + s1 saves 3.00 over s2 alone: under the 15.00 minimum → one store
    expect(optimize(input(cost))).toMatchObject({ stores: ["s2"], total: 2500 });
    expect(optimize(input(cost, { minSaving: 200 }))).toMatchObject({ stores: ["s1", "s2"], total: 2200 });
    expect(optimize(input(cost, { minSaving: 200, maxStores: 1 }))).toMatchObject({ stores: ["s2"] });
  });
  it("ties are broken deterministically: fewer stores, then favourites, then store order", () => {
    const tie = [[1000, 1000]];
    expect(optimize(input(tie, { mode: "single" })).stores).toEqual(["s0"]);
    expect(optimize(input(tie, { mode: "single", favorites: ["s1"] })).stores).toEqual(["s1"]);
  });
});

describe("missing prices are never zero (spec §19.3)", () => {
  it("an incomplete basket says what is missing, its known subtotal and its coverage", () => {
    const p = optimize(input([[1000, null], [null, null], [300, 200]], { mode: "single" }));
    expect(p).toMatchObject({ complete: false, missing: [1], total: 1300, covered: 2, stores: ["s0"] });
  });
  it("a more complete basket beats a cheaper incomplete one", () => {
    const b = storeBaskets(input([[1000, null], [500, 100]]));
    expect(b.map((x) => [x.storeId, x.complete, x.total, x.missing])).toEqual([
      ["s0", true, 1500, []],
      ["s1", false, 100, [0]],
    ]);
  });
  it("plans are compared on the items they all price, identified", () => {
    const i = input([[1000, null], [500, 100], [null, 700], [300, null]]);
    // single store s0 cannot price item 2; lowest prices everything: compared on items 0, 1 and 3 only
    const c = compareOnCommon([optimize({ ...i, mode: "single" }), optimize({ ...i, mode: "lowest" })]);
    expect(c.common).toEqual([0, 1, 3]);
    expect(c.costs).toEqual([1800, 1400]);
  });
});

describe("against a brute-force reference (small baskets)", () => {
  /** Every assignment of items to stores (or none): max coverage, then min cost + minSaving × (stores − 1). */
  function brute(cost: (number | null)[][], maxStores: number, minSaving: number) {
    let best: { covered: number; objective: number } | null = null;
    const n = cost.length;
    const walk = (i: number, used: Set<number>, covered: number, sum: number) => {
      if (used.size > maxStores) return;
      if (i === n) {
        const objective = sum + minSaving * Math.max(0, used.size - 1);
        if (!best || covered > best.covered || (covered === best.covered && objective < best.objective)) best = { covered, objective };
        return;
      }
      walk(i + 1, used, covered, sum);
      cost[i]!.forEach((c, j) => {
        if (c === null) return;
        walk(i + 1, new Set([...used, j]), covered + 1, sum + c);
      });
    };
    walk(0, new Set(), 0, 0);
    return best!;
  }

  it("the optimiser finds the optimum of every small basket (balanced and single)", () => {
    const priceArb = fc.option(fc.integer({ min: 1, max: 5000 }), { nil: null, freq: 4 });
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }).chain((stores) => fc.array(fc.array(priceArb, { minLength: stores, maxLength: stores }), { minLength: 1, maxLength: 5 })),
        fc.integer({ min: 1, max: 3 }),
        fc.integer({ min: 0, max: 2000 }),
        (cost, maxStores, minSaving) => {
          for (const mode of ["balanced", "single"] as const) {
            const k = mode === "single" ? 1 : maxStores;
            const p = optimize(input(cost, { mode, maxStores, minSaving }));
            const ref = brute(cost, k, mode === "single" ? 0 : minSaving);
            expect(p.covered).toBe(ref.covered);
            if (p.covered > 0) expect(p.total + (mode === "single" ? 0 : minSaving) * (p.stores.length - 1)).toBe(ref.objective);
            expect(p.stores.length).toBeLessThanOrEqual(k);
            // the plan is what it says: each assigned item priced at its store, the total adds up
            expect(p.assignment.reduce((s, st, i) => s + (st === null ? 0 : cost[i]![Number(st.slice(1))]!), 0)).toBe(p.total);
          }
        },
      ),
      { numRuns: 400 },
    );
  });
});

describe("quoting an item: packages, equivalents, promotions", () => {
  const obs = (productId: string, effectivePrice: number, over: Partial<Observation> = {}): Observation => ({
    productId,
    storeId: "s1",
    receiptId: `r-${productId}`,
    date: "2026-11-20",
    kind: "external",
    unit: "unit",
    quantityMilli: 1000,
    listedPrice: effectivePrice,
    regularPrice: effectivePrice,
    effectivePrice,
    paid: effectivePrice,
    promo: null,
    ...over,
  });
  const products = new Map([
    ["milk1", { unit: "unit" as const, contentMilli: 1000, contentUnit: "l" as const }],
    ["milk3", { unit: "unit" as const, contentMilli: 3000, contentUnit: "l" as const }],
    ["rice", { unit: "kg" as const, contentMilli: null, contentUnit: null }],
  ]);

  it("a group of equivalents needing 4 L: 4 × 1 L (24.00) beats 2 × 3 L (2 × 15.00) — the cheapest per litre is not always the cheapest basket", () => {
    const q = quoteItem({ kind: "group", productIds: ["milk1", "milk3"], per: "l", quantityMilli: 4000 }, [obs("milk1", 600), obs("milk3", 1500)], products, cfg);
    expect(q).toMatchObject({ cost: 2400, productId: "milk1", packages: 4 });
  });

  it("a weighed product costs its price × weight; a product sold nowhere fresh is missing with its reason", () => {
    expect(quoteItem({ kind: "product", productId: "rice", quantityMilli: 1500 }, [obs("rice", 1200, { unit: "kg" })], products, cfg)).toMatchObject({ cost: 1800 });
    expect(quoteItem({ kind: "product", productId: "rice", quantityMilli: 1500 }, [obs("rice", 1200, { unit: "kg", date: "2026-01-01" })], products, cfg)).toEqual({ cost: null, reasons: { rice: "stale" } });
  });

  it("an eligible promotion counts for the intended quantity only", () => {
    const promo = obs("milk1", 450, { regularPrice: null, receiptId: "rp", promo: { note: "3 pour 13.50", condition: "min_quantity", minQuantityMilli: 3000, endDate: "2026-12-10" } });
    expect(quoteItem({ kind: "product", productId: "milk1", quantityMilli: 3000 }, [promo, obs("milk1", 600)], products, cfg)).toMatchObject({ cost: 1350, source: "promo" });
    expect(quoteItem({ kind: "product", productId: "milk1", quantityMilli: 2000 }, [promo, obs("milk1", 600)], products, cfg)).toMatchObject({ cost: 1200, source: "regular", promoSkipped: "min-quantity" });
  });
});
