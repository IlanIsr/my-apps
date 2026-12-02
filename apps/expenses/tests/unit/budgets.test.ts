import { describe, expect, it } from "vitest";

import { type BudgetDef, IRREGULAR_MONTHS, budgetLines, budgetTotals, projectBudget, usableHistoryMonths } from "@/domain/budgets";

const cats = [
  { id: "food", parentId: null },
  { id: "super", parentId: "food" },
  { id: "market", parentId: "food" },
  { id: "home", parentId: null },
  { id: "energy", parentId: "home" },
  { id: "fun", parentId: null },
];
const def = (id: string, categoryId: string, versions: BudgetDef["versions"]): BudgetDef => ({ id, categoryId, versions });
const v = (effectiveMonth: string, amount: number | null, pace: "linear" | "scheduled" | "irregular" | "none" = "linear") => ({ effectiveMonth, amount, pace });

describe("budget versions and the category tree", () => {
  const defs = [
    def("b-food", "food", [v("2026-01", 200000), v("2026-11", 250000)]),
    def("b-super", "super", [v("2026-01", 150000)]),
    def("b-energy", "energy", [v("2026-01", 40000, "scheduled")]),
    def("b-fun", "fun", [v("2026-01", 50000, "irregular"), v("2026-10", null)]),
  ];
  const spent = new Map([
    ["food", 1000],
    ["super", 120000],
    ["market", 30000],
    ["energy", 41000],
    ["fun", 9000],
  ]);

  it("each month reads the version in force; a version without amount ends the budget; earlier months keep theirs", () => {
    const nov = budgetLines(defs, cats, "2026-11", spent);
    expect(nov.map((l) => [l.categoryId, l.amount])).toEqual([
      ["food", 250000],
      ["super", 150000],
      ["energy", 40000],
    ]);
    expect(budgetLines(defs, cats, "2026-09", spent).find((l) => l.categoryId === "food")!.amount).toBe(200000);
    expect(budgetLines(defs, cats, "2025-12", spent)).toEqual([]);
  });

  it("a parent budget counts its own and its children's spending; a child budget only its own", () => {
    const nov = budgetLines(defs, cats, "2026-11", spent);
    expect(nov.find((l) => l.categoryId === "food")).toMatchObject({ spent: 151000, children: ["b-super"], childrenOverParent: false });
    expect(nov.find((l) => l.categoryId === "super")).toMatchObject({ spent: 120000, parentBudgetId: "b-food" });
    expect(nov.find((l) => l.categoryId === "energy")).toMatchObject({ spent: 41000, parentBudgetId: null });
  });

  it("totals never count a child under a budgeted parent twice (budgeted and spent)", () => {
    const t = budgetTotals(budgetLines(defs, cats, "2026-11", spent));
    // food (incl. super and market) + energy (its parent home has no budget)
    expect(t).toEqual({ budgeted: 290000, spent: 192000, over: 1 });
  });

  it("children's budgets above their parent's are flagged", () => {
    const d = [def("p", "food", [v("2026-01", 100000)]), def("c1", "super", [v("2026-01", 80000)]), def("c2", "market", [v("2026-01", 30000)])];
    expect(budgetLines(d, cats, "2026-11", new Map()).find((l) => l.budgetId === "p")!.childrenOverParent).toBe(true);
  });
});

describe("pace and month-end projection", () => {
  const base = { amount: 100000, month: "2026-11", today: "2026-11-18", upcoming: { known: 0, estimated: 0 }, history: [] as { total: number; toDate: number }[] };

  it("linear: spent ÷ elapsed days × days of the month; pace marker; remaining per day; too early → no projection", () => {
    expect(projectBudget({ ...base, pace: "linear", spent: 60000 })).toEqual({ method: "linear", value: 100000, estimated: true, paceRatio: 0.6, perDay: 3076, final: false });
    expect(projectBudget({ ...base, pace: "linear", spent: 1000, today: "2026-11-02" })).toMatchObject({ method: "linear", value: null, reason: "too-early" });
    expect(projectBudget({ ...base, pace: "linear", spent: 120000 })).toMatchObject({ perDay: 0 });
  });

  it("scheduled: spent + known and estimated remaining bills, no pace marker", () => {
    expect(projectBudget({ ...base, pace: "scheduled", spent: 30000, upcoming: { known: 18000, estimated: 41000 } })).toEqual({
      method: "scheduled",
      value: 89000,
      estimated: true,
      paceRatio: null,
      perDay: null,
      final: false,
    });
    expect(projectBudget({ ...base, pace: "scheduled", spent: 30000, upcoming: { known: 18000, estimated: 0 } })).toMatchObject({ value: 48000, estimated: false });
  });

  it("irregular: spent + the average of what the last three months spent after the same day; too little history → none", () => {
    const history = [
      { total: 50000, toDate: 20000 },
      { total: 40000, toDate: 40000 },
      { total: 70000, toDate: 30000 },
    ];
    expect(projectBudget({ ...base, pace: "irregular", spent: 10000, history })).toMatchObject({ method: "irregular", value: 33333 });
    expect(projectBudget({ ...base, pace: "irregular", spent: 10000, history: history.slice(0, 2) })).toMatchObject({ method: "none", value: null, reason: "history" });
  });

  it("past months are final (what was spent); future months have no projection; « none » never projects", () => {
    expect(projectBudget({ ...base, pace: "linear", spent: 90000, month: "2026-10" })).toMatchObject({ method: "final", value: 90000, final: true });
    expect(projectBudget({ ...base, pace: "linear", spent: 0, month: "2026-12" })).toMatchObject({ value: null, reason: "future" });
    expect(projectBudget({ ...base, pace: "none", spent: 5000 })).toMatchObject({ method: "none", value: null });
  });
});

describe("usable history: coverage, not the mere existence of transactions (D-014)", () => {
  it("a month counts only when the tracked period covers it entirely", () => {
    expect(usableHistoryMonths("2026-11", "2026-08-01")).toEqual(["2026-10", "2026-09", "2026-08"]);
    // tracking started mid-August: August is partial
    expect(usableHistoryMonths("2026-11", "2026-08-12")).toEqual(["2026-10", "2026-09"]);
    expect(usableHistoryMonths("2026-11", null)).toEqual([]);
    expect(usableHistoryMonths("2026-11", "2025-01-01").length).toBe(IRREGULAR_MONTHS);
  });
});
