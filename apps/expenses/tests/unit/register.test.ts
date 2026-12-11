import { describe, expect, it } from "vitest";

import { EMPTY_FILTERS, type RegisterLine, activeFilterCount, buildRegister, isVisible, matches, subtotals, weekStart } from "@/domain/register";

let n = 0;
const line = (over: Partial<RegisterLine>): RegisterLine => {
  const id = over.id ?? `t${++n}`;
  return {
    id,
    key: over.key ?? id,
    date: "2026-11-10",
    amount: 1000,
    kind: "expense",
    direction: "out",
    status: "confirmed",
    categoryIds: ["groceries"],
    primaryCategoryId: "groceries",
    merchantId: null,
    storeId: null,
    payment: "cash",
    accountIds: ["wallet"],
    cardId: null,
    fixedVariable: null,
    recurring: false,
    settlement: "confirmed",
    reconciliation: "unreconciled",
    text: "",
    ...over,
  };
};
const rank = (order: string[]) => (id: string | null) => (id === null ? 9999 : order.indexOf(id) === -1 ? 999 : order.indexOf(id));
const base = { filters: EMPTY_FILTERS, options: { showIncoming: false, showNonBudgetary: false }, sort: "date_desc" as const, group: "day" as const, offset: 0, limit: 50, categoryRank: rank(["groceries", "restaurant"]), merchantRank: rank(["m1", "m2"]) };

describe("visibility (spec §24 defaults)", () => {
  const o = { showIncoming: false, showNonBudgetary: false };
  it("expenses shown; incoming hidden until « Afficher les entrées »; transfers and other non-budgetary behind their own toggle", () => {
    expect(isVisible(line({}), o, [])).toBe(true);
    expect(isVisible(line({ kind: "income", direction: "in" }), o, [])).toBe(false);
    expect(isVisible(line({ kind: "refund", direction: "in" }), { ...o, showIncoming: true }, [])).toBe(true);
    for (const kind of ["transfer", "loan_pay", "lent", "card_bill", "adjust", "thirdparty"] as const) {
      expect(isVisible(line({ kind }), o, [])).toBe(false);
      expect(isVisible(line({ kind }), { ...o, showNonBudgetary: true }, [])).toBe(true);
    }
  });
  it("an explicit type filter shows exactly those types (refunds stay reachable)", () => {
    expect(isVisible(line({ kind: "refund", direction: "in" }), o, ["refund"])).toBe(true);
    expect(isVisible(line({}), o, ["refund"])).toBe(false);
  });
});

describe("filters", () => {
  it("each filter narrows; text matches names and the amount", () => {
    const l = line({ date: "2026-11-10", amount: 4250, merchantId: "m1", storeId: "s1", payment: "card:v", cardId: "v", fixedVariable: "fixed", text: "rami levy talpiot supermarché" });
    const f = (over: Partial<typeof EMPTY_FILTERS>) => matches(l, { ...EMPTY_FILTERS, ...over });
    expect(f({})).toBe(true);
    expect([f({ from: "2026-11-11" }), f({ to: "2026-11-09" }), f({ min: 5000 }), f({ max: 4000 })]).toEqual([false, false, false, false]);
    expect([f({ categoryIds: ["groceries"] }), f({ categoryIds: ["restaurant"] })]).toEqual([true, false]);
    expect([f({ merchantIds: ["m1"] }), f({ store: "s1" }), f({ store: "none" })]).toEqual([true, true, false]);
    expect([f({ payments: ["card:v"] }), f({ cardIds: ["x"] }), f({ accountIds: ["wallet"] })]).toEqual([true, false, true]);
    expect([f({ nature: "variable" }), f({ recurring: "yes" }), f({ settlement: "expected" }), f({ reconciliation: "unreconciled" })]).toEqual([false, false, false, true]);
    expect([f({ q: "Talpiot" }), f({ q: "42,5" }), f({ q: "42.50" }), f({ q: "shufersal" })]).toEqual([true, true, true, false]);
  });
  it("an unknown debit date never falls inside a date range", () => {
    expect(matches(line({ date: null }), { ...EMPTY_FILTERS, from: "2026-01-01" })).toBe(false);
  });
  it("counts active filters", () => {
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
    expect(activeFilterCount({ ...EMPTY_FILTERS, from: "2026-11-01", to: "2026-11-30", q: "x", categoryIds: ["a"] })).toBe(3);
  });
});

describe("grouping, sorting, subtotals and pagination", () => {
  it("subtotals never mix directions", () => {
    expect(subtotals([line({ amount: 1000 }), line({ kind: "refund", direction: "in", amount: 300 }), line({ kind: "transfer", direction: "neutral", amount: 5000 }), line({ kind: "thirdparty", direction: "none", amount: 70 })])).toEqual({
      count: 4,
      out: 1000,
      in: 300,
      neutral: 5000,
      expense: 0,
      expenseUnknown: { count: 0, amount: 0 },
    });
  });

  it("QA-FINAL-05 — beside the gross amounts, the lines' contribution to net expenses; an unknown one is counted apart, never 0", () => {
    const t = subtotals([
      line({ amount: 1000, expense: 1000 }),
      line({ kind: "refund", direction: "in", amount: 300, expense: -300 }),
      line({ kind: "loan_pay", amount: 6000, expense: 1600 }),
      line({ kind: "loan_pay", amount: 6000, expense: null }),
    ]);
    expect(t.out).toBe(13000);
    expect(t.expense).toBe(2300);
    expect(t.expenseUnknown).toEqual({ count: 1, amount: 6000 });
  });

  it("by day, newest first; within a day by the chosen sort; group totals cover the whole group, not the page", () => {
    const lines = [
      line({ id: "a", date: "2026-11-10", amount: 100 }),
      line({ id: "b", date: "2026-11-12", amount: 300 }),
      line({ id: "c", date: "2026-11-10", amount: 500 }),
      line({ id: "d", date: "2026-11-11", amount: 200 }),
    ];
    const p = buildRegister(lines, { ...base, sort: "amount_desc", limit: 2 });
    expect(p.groups.map((g) => [g.key, g.count, g.out])).toEqual([
      ["2026-11-12", 1, 300],
      ["2026-11-11", 1, 200],
      ["2026-11-10", 2, 600],
    ]);
    // amount sort with day groups: groups stay newest first, lines sorted inside
    const all = buildRegister(lines, { ...base, sort: "amount_desc" });
    expect(all.lines.map((l) => l.id)).toEqual(["b", "d", "c", "a"]);
    expect(p.lines.map((l) => l.id)).toEqual(["b", "d"]);
    expect(p.hasMore).toBe(true);
    expect(buildRegister(lines, { ...base, sort: "amount_desc", limit: 2, offset: 2 }).lines.map((l) => l.id)).toEqual(["c", "a"]);
    expect(p.total).toMatchObject({ count: 4, out: 1100 });
  });

  it("week (Monday) and month groups; date ascending reverses time groups; unknown dates last", () => {
    expect(weekStart("2026-11-18")).toBe("2026-11-16");
    expect(weekStart("2026-11-16")).toBe("2026-11-16");
    const lines = [line({ date: "2026-11-16" }), line({ date: "2026-11-22" }), line({ date: "2026-11-23" }), line({ date: null, key: "s1" })];
    expect(buildRegister(lines, { ...base, group: "week" }).groups.map((g) => g.key)).toEqual(["2026-11-23", "2026-11-16", "unknown"]);
    expect(buildRegister(lines, { ...base, group: "week", sort: "date_asc" }).groups.map((g) => g.key)).toEqual(["2026-11-16", "2026-11-23", "unknown"]);
    expect(buildRegister(lines, { ...base, group: "month" }).groups.map((g) => [g.key, g.count])).toEqual([
      ["2026-11", 3],
      ["unknown", 1],
    ]);
  });

  it("category and merchant groups follow their display order; uncategorised / no merchant last", () => {
    const lines = [line({ primaryCategoryId: "restaurant", categoryIds: ["restaurant"] }), line({ primaryCategoryId: null, categoryIds: [null] }), line({}), line({ merchantId: "m2" })];
    expect(buildRegister(lines, { ...base, group: "category" }).groups.map((g) => g.key)).toEqual(["groceries", "restaurant", "none"]);
    expect(buildRegister(lines, { ...base, group: "merchant" }).groups.map((g) => g.key)).toEqual(["m2", "none"]);
    expect(buildRegister(lines, { ...base, group: "none" }).groups.map((g) => [g.key, g.count])).toEqual([["all", 4]]);
  });

  it("sorting is total and deterministic (ties by date then key)", () => {
    const lines = [line({ id: "z", amount: 100 }), line({ id: "a", amount: 100 }), line({ id: "m", amount: 100, date: "2026-11-11" })];
    expect(buildRegister(lines, { ...base, group: "none", sort: "amount_asc" }).lines.map((l) => l.id)).toEqual(["m", "a", "z"]);
    expect(buildRegister(lines, { ...base, group: "none", sort: "category_asc" }).lines.map((l) => l.id)).toEqual(["m", "a", "z"]);
  });
});
