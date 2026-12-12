/**
 * V1.1 L1 — register and monthly review (pure rules). Invented data.
 * - zG0aiFZ7: the « none » category token filters operations without a category, alone or with categories.
 * - 6U0gbsud: every grouping × sort gives one group per key, its lines contiguous; the lines loaded page by page are
 *   grouped by key in the server's group order (never a repeated group, whatever their arrival order).
 * - FUgEGtBb / zG0aiFZ7: a category's drill-down (or « none ») lists every kind its figure sums.
 */
import { describe, expect, it } from "vitest";

import { EMPTY_FILTERS, type GroupBy, type RegisterLine, type SortKey, UNCATEGORIZED, buildRegister, groupKeyOf, groupLoadedLines, matches } from "@/domain/register";
import { CATEGORY_EXPENSE_KINDS, drillOfGroup, registerHref, registerKinds } from "@/domain/stats/drill";

let n = 0;
const line = (over: Partial<RegisterLine>): RegisterLine => {
  const id = over.id ?? `t${++n}`;
  return {
    id,
    key: over.key ?? id,
    date: "2031-03-10",
    amount: 1000,
    kind: "expense",
    direction: "out",
    status: "confirmed",
    categoryIds: ["food"],
    primaryCategoryId: "food",
    merchantId: null,
    storeId: null,
    payment: "cash",
    accountIds: ["wallet"],
    cardId: null,
    fixedVariable: null,
    recurring: false,
    settlement: "confirmed",
    reconciliation: null,
    text: "",
    ...over,
  };
};

describe("zG0aiFZ7 — the uncategorised filter", () => {
  const none = line({ categoryIds: [null], primaryCategoryId: null });
  const food = line({});
  const split = line({ categoryIds: ["home", null], primaryCategoryId: "home" });
  it("« none » keeps the operations with a line without category, and only them", () => {
    const f = { ...EMPTY_FILTERS, categoryIds: [UNCATEGORIZED] };
    expect([none, food, split].map((l) => matches(l, f))).toEqual([true, false, true]);
  });
  it("combines with categories (either)", () => {
    const f = { ...EMPTY_FILTERS, categoryIds: [UNCATEGORIZED, "food"] };
    expect([none, food, split].map((l) => matches(l, f))).toEqual([true, true, true]);
    expect(matches(line({ categoryIds: ["home"], primaryCategoryId: "home" }), f)).toBe(false);
  });
  it("a category filter alone never matches an uncategorised line (unchanged behaviour)", () => {
    expect(matches(none, { ...EMPTY_FILTERS, categoryIds: ["food"] })).toBe(false);
  });
});

describe("6U0gbsud — grouping and sorting", () => {
  const cats = ["food", "home", "health", null];
  const lines: RegisterLine[] = [];
  // interleaved categories, dates and amounts; a few undated lines and merchants
  for (let i = 0; i < 60; i++) {
    const c = cats[i % cats.length]!;
    lines.push(
      line({
        id: `l${i}`,
        date: i % 13 === 0 ? null : `2031-03-${String(1 + ((i * 7) % 28)).padStart(2, "0")}`,
        amount: 100 + ((i * 37) % 900),
        categoryIds: [c],
        primaryCategoryId: c,
        merchantId: i % 3 === 0 ? null : `m${i % 4}`,
      }),
    );
  }
  const rank = (order: (string | null)[]) => (id: string | null) => {
    const i = order.indexOf(id);
    return i === -1 ? 999 : i;
  };
  const opts = { filters: EMPTY_FILTERS, options: { showIncoming: false, showNonBudgetary: false }, offset: 0, limit: 500, categoryRank: rank(["food", "home", "health", null]), merchantRank: rank(["m1", "m2", "m3", "m0", null]) };
  const groups: GroupBy[] = ["day", "week", "month", "category", "merchant", "none"];
  const sorts: SortKey[] = ["date_desc", "date_asc", "amount_desc", "amount_asc", "category_asc", "category_desc"];

  for (const group of groups)
    for (const sort of sorts)
      it(`${group} × ${sort}: one group per key, lines contiguous, deterministic`, () => {
        const page = buildRegister(lines, { ...opts, group, sort });
        const keys = page.groups.map((g) => g.key);
        expect(new Set(keys).size).toBe(keys.length);
        // the lines follow the groups' order, each group in one run
        const runs = page.lines.map((l) => groupKeyOf(l, group)).filter((k, i, a) => i === 0 || a[i - 1] !== k);
        expect(runs).toEqual(keys);
        // per-group counts add up to every line
        expect(page.groups.reduce((s, g) => s + g.count, 0)).toBe(lines.length);
        // a second run gives the same order (total order: ties broken by date then key)
        expect(buildRegister([...lines].reverse(), { ...opts, group, sort }).lines.map((l) => l.key)).toEqual(page.lines.map((l) => l.key));
      });

  it("category sort without grouping orders by category rank, both directions, uncategorised last ascending", () => {
    const asc = buildRegister(lines, { ...opts, group: "none", sort: "category_asc" }).lines.map((l) => l.primaryCategoryId);
    const desc = buildRegister(lines, { ...opts, group: "none", sort: "category_desc" }).lines.map((l) => l.primaryCategoryId);
    const r = rank(["food", "home", "health", null]);
    expect(asc.map(r)).toEqual([...asc.map(r)].sort((a, b) => a - b));
    expect(desc.map(r)).toEqual([...desc.map(r)].sort((a, b) => b - a));
    expect(asc.at(-1)).toBeNull();
  });

  it("pages concatenated give the same groups as one load; a group split across pages is not repeated", () => {
    const one = buildRegister(lines, { ...opts, group: "category", sort: "date_desc" });
    const paged: RegisterLine[] = [];
    for (let offset = 0; offset < lines.length; offset += 7) paged.push(...buildRegister(lines, { ...opts, group: "category", sort: "date_desc", offset, limit: 7 }).lines);
    const shown = groupLoadedLines(paged, (l) => groupKeyOf(l, "category"), one.groups.map((g) => g.key));
    expect(shown.map((g) => g.key)).toEqual(one.groups.map((g) => g.key));
    expect(shown.map((g) => g.lines.length)).toEqual(one.groups.map((g) => g.count));
  });

  it("lines arriving out of the grouped order (a stale page, a local update) still give one group per key, in the server's order", () => {
    const byDate = buildRegister(lines, { ...opts, group: "day", sort: "date_desc" }).lines;
    const order = buildRegister(lines, { ...opts, group: "category", sort: "date_desc" }).groups.map((g) => g.key);
    const shown = groupLoadedLines(byDate, (l) => groupKeyOf(l, "category"), order);
    expect(shown.map((g) => g.key)).toEqual(order);
    expect(new Set(shown.map((g) => g.key)).size).toBe(shown.length);
    // inside a group the loaded order is kept
    for (const g of shown) expect(g.lines.map((l) => l.key)).toEqual(byDate.filter((l) => groupKeyOf(l, "category") === g.key).map((l) => l.key));
  });
});

describe("FUgEGtBb / zG0aiFZ7 — a category's drill-down lists what its figure sums", () => {
  const base = { from: "2031-03-01", to: "2031-03-31", perspective: "purchase" as const };
  it("purchases, instalment purchases, refunds and loan / debt payments (interest and fees)", () => {
    expect([...CATEGORY_EXPENSE_KINDS].sort()).toEqual(["debt_pay", "expense", "installment", "loan_pay", "refund"]);
    expect(CATEGORY_EXPENSE_KINDS).toEqual(registerKinds(["expense", "refund", "repayment"]));
  });
  it("a category keeps its id; « none » becomes the uncategorised filter; both carry the kinds, the period and the perspective", () => {
    expect(drillOfGroup("cat:c1", base)).toEqual({ ...base, category: "c1", kinds: [...CATEGORY_EXPENSE_KINDS] });
    expect(drillOfGroup("cat:none", base)).toEqual({ ...base, category: UNCATEGORIZED, kinds: [...CATEGORY_EXPENSE_KINDS] });
    const href = registerHref(drillOfGroup("cat:none", { ...base, perspective: "settlement" })!);
    expect(href).toContain("category=none");
    expect(href).toContain("perspective=settlement");
    expect(href).toContain("kinds=expense%2Cinstallment%2Crefund%2Cloan_pay%2Cdebt_pay");
  });
  it("other drills are unchanged", () => {
    expect(drillOfGroup("merchant:m1", base)).toEqual({ ...base, merchant: "m1" });
    expect(drillOfGroup("reimbursement:x", base)).toEqual({ ...base, kinds: ["reimbursement"] });
  });
});
