import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { PROJECTION_DEFAULTS, type ProjectionSettings } from "@/domain/projection-settings";
import { type Flow, type ProjectionInput, applyLoanInterest, negativeOutlook, project, projectionMonths } from "@/domain/projection/engine";
import { variableBase } from "@/domain/projection/history";

const settings: ProjectionSettings = PROJECTION_DEFAULTS;
let n = 0;
const flow = (over: Partial<Flow>): Flow => ({ id: `f${++n}`, kind: "fixed", date: "2026-12-05", amount: -10000, certainty: "known", origin: "occurrence", accounting: { income: 0, expense: 10000 }, label: "x", ...over });
const input = (over: Partial<ProjectionInput> = {}): ProjectionInput => ({
  today: "2026-11-18",
  horizon: 3,
  settings,
  start: [{ accountId: "bank", name: "Bank", declared: { date: "2026-11-15", amount: 500000 }, estimated: 500000, freshness: { status: "recent", ageDays: 3 }, reliability: "complete" }],
  undeclared: [],
  flows: [],
  variable: { monthly: 300000, source: "history", months: ["2026-10", "2026-09", "2026-08"], method: "avg3", oneOffsExcluded: 0, usable: 3, minMonths: 2 },
  currentMonth: { income: 0, expense: 0 },
  undated: { count: 0, amount: 0 },
  probable: { count: 0, amount: 0 },
  commitments: [],
  thresholds: { attentionDays: 7, unreliableDays: 30 },
  ...over,
});

describe("projection months (boundaries, short months, leap years)", () => {
  it("the rest of the current month, then the horizon's calendar months; a month-end reference has no current row", () => {
    expect(projectionMonths("2026-11-18", 3).map((r) => [r.month, r.from, r.to, r.partial])).toEqual([
      ["2026-11", "2026-11-19", "2026-11-30", true],
      ["2026-12", "2026-12-01", "2026-12-31", false],
      ["2027-01", "2027-01-01", "2027-01-31", false],
      ["2027-02", "2027-02-01", "2027-02-28", false],
    ]);
    expect(projectionMonths("2026-11-30", 3).map((r) => r.month)).toEqual(["2026-12", "2027-01", "2027-02"]);
    expect(projectionMonths("2028-01-31", 1)).toEqual([{ month: "2028-02", from: "2028-02-01", to: "2028-02-29", partial: false }]);
  });

  it("variable expenses: the current month only for its remaining days; spread day by day in exact agorot (leap February)", () => {
    const r = project(input());
    expect(r.rows[0]!.variable).toBe(Math.round((300000 * 12) / 30));
    expect(r.rows[1]!.variable).toBe(300000);
    const leap = project(input({ today: "2028-01-31", horizon: 1, variable: { ...input().variable, monthly: 290001 } }));
    expect(leap.rows[0]!.variable).toBe(290001);
    expect(leap.rows[0]!.liquidityEnd).toBe(500000 - 290001);
  });
});

describe("start, dated flows, low point and negative periods", () => {
  it("starts from the liquid accounts' estimates; an undeclared account is listed, never 0; an unknown start leaves liquidity unknown", () => {
    const r = project(input({ undeclared: [{ accountId: "j", name: "Joint" }] }));
    expect(r.start.amount).toBe(500000);
    expect(r.missing).toContainEqual({ kind: "undeclared-account", name: "Joint" });
    expect(r.reliability).toBe("reduced");
    const u = project(input({ start: [{ ...input().start[0]!, declared: null, estimated: null, freshness: { status: "never", ageDays: null } }] }));
    expect(u.start.amount).toBeNull();
    expect(u.rows.every((x) => x.liquidityEnd === null)).toBe(true);
    expect(u.reliability).toBe("unreliable");
  });

  it("the low point comes from dated flows (rent before the salary), negative days are ranges, the first one is reported", () => {
    const r = project(
      input({
        start: [{ ...input().start[0]!, estimated: 100000 }],
        variable: { ...input().variable, monthly: 0 },
        flows: [flow({ date: "2026-12-01", amount: -400000, label: "rent" }), flow({ kind: "income", date: "2026-12-10", amount: 900000, accounting: { income: 900000, expense: 0 } })],
      }),
    );
    const dec = r.rows[1]!;
    expect(dec.low).toEqual({ amount: -300000, date: "2026-12-01" });
    expect(dec.negative).toEqual([{ from: "2026-12-01", to: "2026-12-09" }]);
    expect(r.firstNegative).toBe("2026-12-01");
    expect(dec.liquidityEnd).toBe(600000);
  });

  it("a deferred card debit falls in its debit month; a settlement moves cash but is not an expense again (accounting apart)", () => {
    const r = project(input({ variable: { ...input().variable, monthly: 0 }, flows: [flow({ kind: "card", origin: "settlement", accounting: null, date: "2026-12-10", amount: -45000 })] }));
    expect(r.rows[0]!.cards).toBe(0);
    expect(r.rows[1]!.cards).toBe(45000);
    expect(r.rows[1]!.liquidityEnd).toBe(455000);
    expect(r.rows[1]!.accounting).toEqual({ income: 0, expense: 0, potentialSavings: 0 });
  });
});

describe("scenarios adjust estimates only", () => {
  it("variable expenses −8 / 0 / +12 %, estimated income +2 / 0 / −5 %; known and recorded amounts never move", () => {
    const flows = [
      flow({ kind: "income", amount: 1000000, certainty: "known", date: "2026-12-10", accounting: { income: 1000000, expense: 0 } }),
      flow({ kind: "income", amount: 200000, certainty: "estimated", date: "2026-12-15", accounting: { income: 200000, expense: 0 } }),
      flow({ kind: "fixed", amount: -50000, certainty: "estimated", date: "2026-12-20" }),
      flow({ kind: "card", amount: -30000, certainty: "estimated", origin: "settlement", accounting: null, date: "2026-12-10" }),
    ];
    const at = (s: "optimistic" | "realistic" | "conservative") => project(input({ flows }), s).rows[1]!;
    expect(at("realistic")).toMatchObject({ variable: 300000, income: { known: 1000000, estimated: 200000 }, fixed: { estimated: 50000 }, cards: 30000 });
    expect(at("optimistic")).toMatchObject({ variable: 276000, income: { known: 1000000, estimated: 204000 }, fixed: { estimated: 46000 }, cards: 30000 });
    expect(at("conservative")).toMatchObject({ variable: 336000, income: { known: 1000000, estimated: 190000 }, fixed: { estimated: 56000 }, cards: 30000 });
    const r = project(input({ flows }));
    expect(r.scenarios.optimistic[1]!).toBeGreaterThan(r.scenarios.realistic[1]!);
    expect(r.scenarios.realistic[1]!).toBeGreaterThan(r.scenarios.conservative[1]!);
  });

  it("property: repeatable, conserving money, ordered optimistic ≥ realistic ≥ conservative", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ day: fc.integer({ min: 1, max: 90 }), amount: fc.integer({ min: -500000, max: 500000 }).filter((a) => a !== 0), estimated: fc.boolean() }), { maxLength: 25 }),
        fc.integer({ min: 0, max: 900000 }),
        (rows, variable) => {
          const flows = rows.map((x, i) => flow({ id: `p${i}`, kind: x.amount > 0 ? "income" : "fixed", amount: x.amount, certainty: x.estimated ? "estimated" : "known", date: new Date(Date.UTC(2026, 10, 18 + x.day)).toISOString().slice(0, 10), accounting: null }));
          const i = input({ flows, variable: { ...input().variable, monthly: variable } });
          const a = project(i);
          expect(project(i)).toEqual(a);
          const last = a.rows.at(-1)!;
          const total = a.rows.reduce((s, r) => s + r.datedNet - (r.variable ?? 0), 0);
          expect(last.liquidityEnd).toBe(500000 + total);
          const s = a.scenarios;
          for (let k = 0; k < s.realistic.length; k++) {
            expect(s.optimistic[k]!).toBeGreaterThanOrEqual(s.realistic[k]!);
            expect(s.realistic[k]!).toBeGreaterThanOrEqual(s.conservative[k]!);
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe("history estimate (usable coverage, fallbacks, refunds)", () => {
  const m = (month: string, variable: number, usable = true, oneOffs = 0) => ({ month, variable, usable, oneOffs });
  it("avg3 / avg6 / med3 on usable months only; one-offs kept unless the user turns the assumption on; refunds and negative months counted, the estimate never negative", () => {
    const h = [m("2026-10", 300000, true, 100000), m("2026-09", 200000), m("2026-08", 900000, false), m("2026-07", 100000), m("2026-06", -50000)];
    // off by default (D-022): nothing left out on its amount alone
    expect(settings.excludeOneOff).toBe(false);
    expect(variableBase(h, settings, null)).toMatchObject({ monthly: 200000, source: "history", months: ["2026-10", "2026-09", "2026-07"], oneOffsExcluded: 0 });
    const on = { ...settings, excludeOneOff: true };
    expect(variableBase(h, on, null)).toMatchObject({ monthly: 166667, oneOffsExcluded: 100000 });
    expect(variableBase(h, { ...on, method: "med3" }, null).monthly).toBe(200000);
    expect(variableBase(h, { ...on, method: "avg6" }, null).monthly).toBe(Math.round((300000 + 200000 + 100000 - 50000 - 100000) / 4));
    expect(variableBase([m("2026-10", -80000), m("2026-09", -20000)], settings, null).monthly).toBe(0);
  });

  it("too little usable history: budgets in force, else unknown — never 0", () => {
    const h = [m("2026-10", 300000), m("2026-09", 1, false)];
    expect(variableBase(h, settings, 250000)).toMatchObject({ monthly: 250000, source: "budget", usable: 1, minMonths: 2 });
    expect(variableBase(h, settings, null)).toMatchObject({ monthly: null, source: "none" });
    const r = project(input({ variable: variableBase(h, settings, null) }));
    expect(r.rows.every((x) => x.liquidityEnd === null && x.net === null)).toBe(true);
    expect(r.missing).toContainEqual({ kind: "history", usable: 1, minMonths: 2, fallback: "none" });
    // prorata: the running month scaled to a whole month
    expect(variableBase([m("2026-10", 300000)], { ...settings, history: { minMonths: 1, partial: "prorata" } }, null, { variable: 60000, elapsedDays: 6, days: 30 }).monthly).toBe(300000);
  });
});

describe("commitments: completion and debt path", () => {
  it("an ending loan frees its payment; the outstanding falls by the principal part of each projected payment", () => {
    const loanFlows = ["2026-12-10", "2027-01-10"].map((d) => flow({ kind: "loan", date: d, amount: -100000, commitmentId: "L", accounting: { income: 0, expense: 3000 } }));
    const r = project(
      input({
        flows: loanFlows,
        commitments: [
          { id: "L", name: "Loan", type: "loan", endDate: "2027-01-10", monthly: 100000, outstanding: 600000, rateAt: () => 60000, interestOf: (o) => Math.round(o * 0.005) },
          { id: "M", name: "Mortgage", type: "loan", endDate: "2046-03-10", monthly: 412000, outstanding: null, rateAt: null },
        ],
      }),
    );
    expect(r.endings.map((e) => [e.id, e.within])).toEqual([
      ["L", true],
      ["M", false],
    ]);
    // 600 000 − (100 000 − 3 000) = 503 000; then − (100 000 − 2 515) = 405 515
    expect(r.debt.find((d) => d.id === "L")!.values).toEqual([600000, 503000, 405515, 405515]);
    expect(r.debt.find((d) => d.id === "M")!.values).toEqual([null, null, null, null]);
    expect(r.rows[2]!.loans).toBe(100000);
    expect(r.rows[3]!.loans).toBe(0);
  });

  it("REAL-016 — a loan whose rate is unknown: the payments are still cash, but their principal part is unknown — never the whole payment", () => {
    const pays = ["2026-12-10", "2027-01-10"].map((d) => flow({ kind: "loan", date: d, amount: -100000, commitmentId: "V", origin: "commitment", accounting: { income: 0, expense: 0 } }));
    const r = project(
      input({
        flows: applyLoanInterest(pays, [{ id: "V", name: "Variable loan", type: "loan", endDate: null, monthly: 100000, outstanding: 900000, rateAt: () => null, interestOf: (o) => Math.round(o * 0.005) }]),
        commitments: [
          { id: "V", name: "Variable loan", type: "loan", endDate: null, monthly: 100000, outstanding: 900000, rateAt: () => null, interestOf: (o) => Math.round(o * 0.005) },
          // a personal debt bears no interest: its payments are principal
          { id: "D", name: "Friend", type: "debt", endDate: null, monthly: null, outstanding: 50000, rateAt: null },
        ],
      }),
    );
    // known until the first payment whose split cannot be estimated, unknown after — not 800 000 then 700 000
    expect(r.debt.find((d) => d.id === "V")!.values).toEqual([900000, null, null, null]);
    expect(r.debt.find((d) => d.id === "D")!.values).toEqual([50000, 50000, 50000, 50000]);
    // the contractual cash payments do not depend on the estimate
    expect(r.rows[1]!.loans + r.rows[2]!.loans).toBe(200000);
    expect(r.missing).toContainEqual({ kind: "loan-rate-unknown", name: "Variable loan" });
    expect(r.reliability).not.toBe("reliable");
  });

  it("REAL-016 — when the rate becomes known later, only the payments before it leave the principal unknown", () => {
    const c = { id: "V", name: "Variable loan", type: "loan" as const, endDate: null, monthly: 100000, outstanding: 900000, rateAt: (d: string) => (d < "2027-01-01" ? null : 60000), interestOf: (o: number) => Math.round(o * 0.005) };
    const pays = ["2026-12-10", "2027-01-10"].map((d) => flow({ kind: "loan", date: d, amount: -100000, commitmentId: "V", origin: "commitment", accounting: { income: 0, expense: 0 } }));
    const split = applyLoanInterest(pays, [c]);
    // unknown split: no interest is asserted; and nothing can be estimated on an unknown remaining principal afterwards
    expect(split.map((f) => f.accounting?.expense)).toEqual([0, 0]);
    expect(project(input({ flows: split, commitments: [c] })).debt[0]!.values).toEqual([900000, null, null, null]);
  });
});

describe("D-022 clarifications", () => {
  it("known liquidity vs complete total: an undeclared account leaves the total unknown, never 0", () => {
    const r = project(input({ undeclared: [{ accountId: "j", name: "Joint" }] }));
    expect(r.start).toMatchObject({ amount: 500000, complete: null });
    expect(project(input()).start).toMatchObject({ amount: 500000, complete: 500000 });
  });

  it("overdue planned operations stay visible as exposure, with their impact when calculable", () => {
    const r = project(
      input({
        awaiting: {
          count: 2,
          amount: 650000,
          items: [
            { id: "a", name: "Loyer", dueDate: "2026-11-01", cash: -600000, href: "/transactions/planned" },
            { id: "b", name: "Gaz", dueDate: "2026-11-05", cash: null, href: "/transactions/planned" },
          ],
        },
      }),
    );
    expect(r.exposure).toMatchObject({ count: 2, calculable: -600000, uncalculable: 1 });
    expect(r.rows[1]!.liquidityIfSettled).toBe(r.rows[1]!.liquidityEnd! - 600000);
    expect(r.reliability).toBe("reduced");
    expect(r.missing).toContainEqual({ kind: "awaiting", count: 2, amount: 650000 });
  });

  it("budget fallback per month (already net of planned expenses) is used as is, adjusted only by the scenario", () => {
    const v = { ...input().variable, source: "budget" as const, monthly: 100000, byMonth: { "2026-11": 20000, "2026-12": 100000, "2027-01": 60000, "2027-02": 100000 } };
    const r = project(input({ variable: v }));
    expect(r.rows.map((x) => x.variable)).toEqual([20000, 100000, 60000, 100000]);
    expect(project(input({ variable: v }), "conservative").rows[2]!.variable).toBe(67200);
  });

  it("interest on the projected remaining principal at each payment; planned payments only, recorded splits kept", () => {
    const flows = ["2026-12-10", "2027-01-10", "2027-02-10"].map((d) => flow({ id: `L${d}`, kind: "loan", date: d, amount: -100000, origin: "commitment", commitmentId: "L", accounting: { income: 0, expense: 0 } }));
    const recorded = flow({ id: "rec", kind: "loan", date: "2026-11-25", amount: -100000, origin: "settlement", commitmentId: "L", accounting: { income: 0, expense: 7777 } });
    const out = applyLoanInterest([...flows, recorded], [{ id: "L", name: "L", type: "loan", endDate: null, monthly: 100000, outstanding: 1000000, rateAt: () => 1, interestOf: (o) => Math.round(o / 100) }]);
    // recorded 25 Nov: 1 000 000 − (100 000 − 10 000) = 910 000; then 9 100, 8 191, 7 273 on the remaining principal
    expect(out.find((f) => f.id === "rec")!.accounting).toEqual({ income: 0, expense: 7777 });
    expect(flows.map((f) => out.find((x) => x.id === f.id)!.accounting!.expense)).toEqual([9100, 8191, 7273]);
  });
});


describe("negative periods: known, unknown, partly known (D-027, FIN-003)", () => {
  it("known: every month computed, none negative → « none »", () => {
    const r = project(input({ start: [{ ...input().start[0]!, estimated: 5000000 }] }));
    expect(r.rows.every((x) => x.negativeKnown)).toBe(true);
    expect(r.outlook).toEqual({ status: "none", first: null, months: [], unknownMonths: [] });
  });

  it("unknown start: no month computed → « unknown », never « none »", () => {
    const r = project(input({ start: [{ ...input().start[0]!, declared: null, estimated: null, freshness: { status: "never", ageDays: null } }] }));
    expect(r.rows.every((x) => !x.negativeKnown && x.negative.length === 0 && x.liquidityEnd === null)).toBe(true);
    expect(r.outlook.status).toBe("unknown");
    expect(r.outlook.unknownMonths).toEqual(r.rows.map((x) => x.month));
  });

  it("unknown variable expenses (no history, no budget) → « unknown »", () => {
    const r = project(input({ variable: { ...input().variable, monthly: null, source: "none" } }));
    expect(r.outlook.status).toBe("unknown");
  });

  it("partly known: a month that cannot be computed leaves every later month unknown (the balance is not carried over as if nothing were spent)", () => {
    const v = { ...input().variable, source: "budget" as const, monthly: 100000, byMonth: { "2026-11": 20000, "2026-12": 100000, "2027-02": 100000 } };
    const r = project(input({ variable: v }));
    expect(r.rows.map((x) => x.liquidityEnd === null)).toEqual([false, false, true, true]);
    expect(r.rows.map((x) => x.negativeKnown)).toEqual([true, true, false, false]);
    expect(r.outlook).toEqual({ status: "partial", first: null, months: [], unknownMonths: ["2027-01", "2027-02"] });
  });

  it("a negative month stays reported even when later months are unknown", () => {
    const v = { ...input().variable, source: "budget" as const, monthly: 0, byMonth: { "2026-11": 0, "2026-12": 0, "2027-02": 0 } };
    const r = project(input({ start: [{ ...input().start[0]!, estimated: 100000 }], variable: v, flows: [flow({ date: "2026-12-03", amount: -400000 })] }));
    expect(r.outlook.status).toBe("some");
    expect(r.outlook.months).toEqual(["2026-12"]);
    expect(r.outlook.first).toBe("2026-12-03");
    expect(r.outlook.unknownMonths).toEqual(["2027-01", "2027-02"]);
  });

  it("no rows → unknown", () => {
    expect(negativeOutlook([]).status).toBe("unknown");
  });
});

describe("REAL-015 — no planned income is not an expectation of zero income", () => {
  it("income was recorded recently and nothing is planned: said plainly, the projection is less reliable, and no income is invented", () => {
    const r = project(input({ flows: [], recentIncome: true }));
    expect(r.incomePlanned).toBe(false);
    expect(r.missing).toContainEqual({ kind: "no-planned-income", recentIncome: true });
    expect(r.reliability).toBe("reduced");
    expect(r.rows.every((x) => x.income.known === 0 && x.income.estimated === 0)).toBe(true);
  });

  it("no income in the history either: still listed, without lowering the reliability; a planned income removes the notice", () => {
    const none = project(input({ flows: [], recentIncome: false }));
    expect(none.missing).toContainEqual({ kind: "no-planned-income", recentIncome: false });
    expect(none.reliability).toBe("reliable");
    const planned = project(input({ flows: [flow({ kind: "income", date: "2026-12-10", amount: 1500000, origin: "occurrence", accounting: { income: 1500000, expense: 0 } })], recentIncome: true }));
    expect(planned.incomePlanned).toBe(true);
    expect(planned.missing.some((m) => m.kind === "no-planned-income")).toBe(false);
  });
});

describe("REAL-018 — the variable estimate and the card debits say what they are made of", () => {
  it("the estimate lists each month it used, its amount and whether its statements are established", () => {
    const h = [
      { month: "2026-10", usable: true, variable: 300000, oneOffs: 0, coverage: "complete" as const },
      { month: "2026-09", usable: true, variable: 500000, oneOffs: 0, coverage: "undetermined" as const },
      { month: "2026-08", usable: false, variable: 900000, oneOffs: 0, coverage: "incomplete" as const },
      { month: "2026-07", usable: true, variable: 100000, oneOffs: 0, coverage: "complete" as const },
    ];
    const b = variableBase(h, settings, null);
    expect(b.monthly).toBe(300000);
    expect(b.detail).toEqual([
      { month: "2026-10", amount: 300000, coverage: "complete" },
      { month: "2026-09", amount: 500000, coverage: "undetermined" },
      { month: "2026-07", amount: 100000, coverage: "complete" },
    ]);
  });

  it("a card debit no imported statement confirms stays in the projection, flagged and listed — never silently counted as documented", () => {
    const bill = flow({ id: "bill", kind: "card", date: "2026-12-10", amount: -500000 });
    const stray = flow({ id: "stray", kind: "card", date: "2026-12-10", amount: -120000, unverified: true });
    const r = project(input({ flows: [bill, stray] }));
    expect(r.rows[1]!.cards).toBe(620000);
    expect(r.missing).toContainEqual({ kind: "unverified-card-debits", count: 1, amount: 120000 });
    expect(r.reliability).toBe("reduced");
    expect(project(input({ flows: [bill] })).missing.some((m) => m.kind === "unverified-card-debits")).toBe(false);
  });
});

describe("QA-FINAL-01 — expected movements due today or overdue stay in the projection", () => {
  it("a card debit due today and one overdue are carried into the rest of the month — counted once, dates and marks kept", () => {
    const due = flow({ id: "bill-today", kind: "card", date: "2026-11-18", amount: -40000, origin: "settlement", accounting: null, due: "today" });
    const late = flow({ id: "bill-late", kind: "card", date: "2026-11-16", amount: -5000, origin: "settlement", accounting: null, due: "overdue" });
    const later = flow({ id: "rent", kind: "fixed", date: "2026-11-25", amount: -100000 });
    const r = project(input({ flows: [due, late, later] }));
    expect(r.rows[0]!.cards).toBe(45000);
    expect(r.rows[0]!.sources.cards.sort()).toEqual(["bill-late", "bill-today"]);
    // the balance takes them from the first projected day; the variable expenses of 12 days too
    expect(r.rows[0]!.liquidityEnd).toBe(500000 - 45000 - 100000 - Math.round((300000 * 12) / 30));
    expect(r.carried).toEqual({ count: 2, amount: -45000, overdue: 1, items: ["bill-late", "bill-today"] });
    expect(r.missing).toContainEqual({ kind: "overdue-movements", count: 1, amount: 5000 });
    expect(r.reliability).toBe("reduced");
    // never placed again after today
    expect(r.rows.slice(1).every((x) => x.cards === 0)).toBe(true);
  });

  it("an overdue movement from the previous month keeps its date and is carried into the current one; a month-end reference carries into the next month", () => {
    const late = flow({ id: "late", kind: "card", date: "2026-10-31", amount: -7000, origin: "settlement", accounting: null, due: "overdue" });
    expect(project(input({ flows: [late] })).rows[0]!.cards).toBe(7000);
    const atMonthEnd = project(input({ today: "2026-11-30", flows: [{ ...late, date: "2026-11-30", due: "today" }] }));
    expect(atMonthEnd.rows[0]!.month).toBe("2026-12");
    expect(atMonthEnd.rows[0]!.cards).toBe(7000);
  });

  it("movements the declared balance may already hold are not added, and are said: never assumed either way", () => {
    const r = project(input({ possiblyIncluded: { count: 1, amount: -3000 } }));
    expect(r.rows[0]!.cards).toBe(0);
    expect(r.missing).toContainEqual({ kind: "possibly-included", count: 1, amount: 3000 });
    expect(r.reliability).toBe("reduced");
  });

  it("an unknown start stays unknown; the carried movements are still listed", () => {
    const due = flow({ id: "d", kind: "card", date: "2026-11-18", amount: -40000, origin: "settlement", accounting: null, due: "today" });
    const r = project(input({ flows: [due], start: [{ ...input().start[0]!, declared: null, estimated: null, freshness: { status: "never", ageDays: null } }] }));
    expect(r.rows.every((x) => x.liquidityEnd === null)).toBe(true);
    expect(r.carried.items).toEqual(["d"]);
  });
});

describe("QA-FINAL-01 — a loan payment due today", () => {
  it("carried, it lowers the projected principal in the first month as it lowers the balance", () => {
    const loan = { id: "L", name: "Prêt", type: "loan" as const, endDate: "2030-01-10", monthly: 100000, outstanding: 5000000, rateAt: () => 36000, interestOf: (o: number) => Math.round(o / 200) };
    const due = flow({ id: "cm:L:2026-11-18", kind: "loan", date: "2026-11-18", amount: -100000, origin: "commitment", accounting: { income: 0, expense: 0 }, commitmentId: "L", due: "today" });
    const r = project(input({ commitments: [loan], flows: applyLoanInterest([due], [loan]) }));
    expect(r.rows[0]!.loans).toBe(100000);
    // 5 000 000 − (100 000 − 25 000 of interest)
    expect(r.debt[0]!.values[0]).toBe(4925000);
  });
});
