import { describe, expect, it } from "vitest";

import { allocatedAt, allocatedSavings, cashSavingsGoal, debtGoalProgress, savingsIndicators, spendingGoalProgress } from "@/domain/savings";

describe("general savings: three distinct indicators", () => {
  it("allocated savings: virtual allocations up to a month (envelope surpluses − deductions + manual), never mixed with the others", () => {
    const entries = [
      { month: "2026-09", amount: 20000 },
      { month: "2026-10", amount: -5000 },
      { month: "2026-10", amount: 10000 },
      { month: "2026-11", amount: 3000 },
    ];
    expect(allocatedSavings(entries, "2026-10")).toBe(25000);
    expect(allocatedSavings(entries, "2026-08")).toBe(0);
  });

  it("potential = income − net expenses (may be negative); actual = declared savings accounts or unknown; nothing is added up", () => {
    expect(savingsIndicators({ income: 1740000, netExpense: 1500000, allocated: 25000, actual: 4260000 })).toEqual({ potential: 240000, allocated: 25000, actual: 4260000 });
    expect(savingsIndicators({ income: 100000, netExpense: 150000, allocated: 0, actual: null })).toEqual({ potential: -50000, allocated: 0, actual: null });
  });
});

describe("the legacy derived cash savings goal, kept", () => {
  // cash goal 3 000, category budgets 1 200 + 400 + 300; spent in cash 1 500; still to spend 300; card purchases to return 120
  const input = {
    cashGoal: 300000,
    budgets: [
      { amount: 120000, spent: 100000 },
      { amount: 40000, spent: 40000 },
      { amount: 30000, spent: 10000 },
    ],
    cashSpent: 150000,
    toReturn: 12000,
    past: false,
  };
  it("target = cash goal − budgets; saved = cash goal − cash spent − what budgets still leave − cash to return", () => {
    expect(cashSavingsGoal(input)).toEqual({ cash: 300000, planned: 190000, target: 110000, saved: 300000 - 150000 - 40000 - 12000, toReturn: 12000 });
  });
  it("a past month: the unspent budget is saved", () => {
    expect(cashSavingsGoal({ ...input, past: true })!.saved).toBe(300000 - 150000 - 12000);
  });
  it("no cash goal → no derived goal", () => {
    expect(cashSavingsGoal({ ...input, cashGoal: null })).toBeNull();
  });
});

describe("goals", () => {
  it("monthly spending goal (total or payment method): remaining, per day, linear month-end projection, state", () => {
    expect(spendingGoalProgress({ amount: 300000, spent: 180000, month: "2026-11", today: "2026-11-18" })).toEqual({
      spent: 180000,
      remaining: 120000,
      daysLeft: 13,
      perDay: 9230,
      projection: 300000,
      state: "ok",
    });
    expect(spendingGoalProgress({ amount: 300000, spent: 310000, month: "2026-10", today: "2026-11-18" })).toMatchObject({ remaining: -10000, perDay: null, projection: null, state: "over" });
  });

  it("debt goal: progress from the starting outstanding to the target; unknown outstanding → no progress", () => {
    expect(debtGoalProgress({ start: 100000, current: 40000, target: 0 })).toBe(0.6);
    expect(debtGoalProgress({ start: 100000, current: null, target: 0 })).toBeNull();
    expect(debtGoalProgress({ start: 100000, current: 120000, target: 0 })).toBe(0);
  });
});

describe("REAL-010 / REAL-021 — allocated savings: nothing recorded is neither unknown nor zero", () => {
  const entries = [
    { month: "2031-03", amount: 40000 },
    { month: "2031-05", amount: -40000 },
  ];
  it("before the first allocation: nothing recorded (null); from it on: the balance, which may be a real zero", () => {
    expect(allocatedAt(entries, "2031-02")).toBeNull();
    expect(allocatedAt(entries, "2031-03")).toBe(40000);
    expect(allocatedAt(entries, "2031-04")).toBe(40000);
    // everything was released in May: a known zero, not « nothing recorded »
    expect(allocatedAt(entries, "2031-06")).toBe(0);
    expect(allocatedAt([], "2031-06")).toBeNull();
  });
});
