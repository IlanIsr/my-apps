import { describe, expect, it } from "vitest";

import { type RangeCoverage, monthCoverage, rangeCoverage } from "@/domain/imports/coverage";
import { debtServiceRatio, regularIncome } from "@/domain/stats/kpis";
import { COMPARABLE_COVERAGE, comparisonQuality, periodState } from "@/domain/stats/quality";

const cov = (over: Partial<RangeCoverage>): RangeCoverage => ({ applicable: 30, covered: 30, missing: 0, unknown: 0, undetermined: 0, ratio: 1, elapsedRatio: 1, status: "complete", ...over });
const rel = (c: Partial<RangeCoverage>, pendingLines = 0, unreconciled = 0) => ({ coverage: cov(c), pendingLines, unreconciled });
const range = { from: "2026-10-01", to: "2026-10-18" };

describe("comparison quality (D-020)", () => {
  it("the 90 % threshold applies to both periods, on elapsed days; the threshold lives in the domain", () => {
    expect(COMPARABLE_COVERAGE).toBe(0.9);
    expect(comparisonQuality(range, rel({}), rel({}), "2026-01-01").state).toBe("comparable");
    expect(comparisonQuality(range, rel({ elapsedRatio: 0.8 }), rel({}), "2026-01-01")).toMatchObject({ state: "unavailable", reason: "coverage-current", coverage: { current: 0.8, compared: 1 } });
    expect(comparisonQuality(range, rel({}), rel({ elapsedRatio: 0.5 }), "2026-01-01")).toMatchObject({ state: "unavailable", reason: "coverage-compared" });
    // a running period's days not elapsed yet never lower it
    expect(comparisonQuality(range, rel({ ratio: 0.6, elapsedRatio: 1, unknown: 12 }), rel({}), "2026-01-01").state).toBe("comparable");
  });

  it("reconciliation gaps make it limited; nothing required or undetermined applicability makes it unverified — never validated", () => {
    expect(comparisonQuality(range, rel({}, 2), rel({}), "2026-01-01")).toMatchObject({ state: "limited", gaps: { pendingLines: 2, unreconciled: 0 } });
    expect(comparisonQuality(range, rel({}), rel({}, 0, 4500), "2026-01-01").state).toBe("limited");
    expect(comparisonQuality(range, rel({ applicable: 0, covered: 0, ratio: null, elapsedRatio: null }), rel({}), "2026-01-01").state).toBe("unverified");
    expect(comparisonQuality(range, rel({}), rel({ undetermined: 10 }), "2026-01-01").state).toBe("unverified");
    expect(comparisonQuality(range, rel({}), rel({}), "2026-10-05")).toMatchObject({ state: "unavailable", reason: "no-history" });
    expect(periodState(true, cov({ undetermined: 3 }))).toBe("unverified");
  });
});

describe("statement applicability (D-021)", () => {
  const req = [{ key: "card:v", from: "2026-11-10", to: null, startConfirmed: false }];
  it("before an unconfirmed start (the day the card was added) days are undetermined — not « not applicable », not missing", () => {
    const m = monthCoverage("2026-11", req, [{ key: "card:v", from: "2026-11-10", to: "2026-11-30" }], "2026-12-03");
    expect(m.sources[0]).toMatchObject({ undetermined: 9, notApplicable: 0, applicable: 21, covered: 21 });
    expect(m.status).toBe("undetermined");
    expect(monthCoverage("2026-09", req, [], "2026-12-03").status).toBe("undetermined");
    // once confirmed, earlier days are not applicable
    const c = monthCoverage("2026-11", [{ ...req[0]!, startConfirmed: true }], [{ key: "card:v", from: "2026-11-10", to: "2026-11-30" }], "2026-12-03");
    expect(c).toMatchObject({ status: "complete" });
    expect(rangeCoverage("2026-11-01", "2026-11-30", req, [], "2026-12-03")).toMatchObject({ undetermined: 9, missing: 21, elapsedRatio: 0 });
  });
});

describe("regular income and debt-service ratio (D-020)", () => {
  it("three reliable complete months, else unknown; never a ratio on zero or negative income", () => {
    const ok = [{ income: 900000, reliable: true }, { income: 900000, reliable: true }, { income: 1200000, reliable: true }];
    expect(regularIncome(ok)).toBe(1000000);
    expect(regularIncome(ok.slice(1))).toBeNull();
    expect(regularIncome([...ok.slice(1), { income: 900000, reliable: false }])).toBeNull();
    expect(regularIncome([{ income: 0, reliable: true }, { income: 0, reliable: true }, { income: 0, reliable: true }])).toBeNull();
    expect(debtServiceRatio(250000, 1000000)).toBe(0.25);
    expect(debtServiceRatio(250000, null)).toBeNull();
    expect(debtServiceRatio(null, 1000000)).toBeNull();
  });
});
