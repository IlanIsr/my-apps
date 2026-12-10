import { describe, expect, it } from "vitest";

import { type BalanceMovement, type Snapshot, MONTH_END_FRESH_DAYS, balanceAt, coveredThrough, estimateBalance, freshness, monthEndBalance, pendingPosition, projectBalance, snapshotAt } from "@/domain/balances";

const thresholds = { attentionDays: 7, unreliableDays: 30 };
const snap = (id: string, date: string, amount: number, supersededBy: string | null = null): Snapshot => ({ id, date, amount, supersededBy });
const mv = (date: string | null, amount: number, certainty: BalanceMovement["certainty"] = "confirmed", sourceId = "t"): BalanceMovement => ({ date, amount, certainty, sourceId });

describe("declared balance: snapshots", () => {
  const snaps = [snap("a", "2026-11-01", 100000), snap("b", "2026-11-10", 90000, "c"), snap("c", "2026-11-10", 95000)];
  it("the latest active declaration at or before a date; a correction supersedes without erasing", () => {
    expect(snapshotAt(snaps, "2026-11-05")?.id).toBe("a");
    expect(snapshotAt(snaps, "2026-11-15")?.id).toBe("c");
    expect(snapshotAt(snaps, "2026-10-31")).toBeNull();
    expect(snaps).toHaveLength(3);
  });
});

describe("freshness (7 / 30 days by default, configurable)", () => {
  it("recent, attention, old, never", () => {
    expect(freshness(snap("a", "2026-11-12", 0), "2026-11-18", thresholds)).toEqual({ status: "recent", ageDays: 6 });
    expect(freshness(snap("a", "2026-11-10", 0), "2026-11-18", thresholds)).toEqual({ status: "attention", ageDays: 8 });
    expect(freshness(snap("a", "2026-10-10", 0), "2026-11-18", thresholds)).toEqual({ status: "old", ageDays: 39 });
    expect(freshness(null, "2026-11-18", thresholds)).toEqual({ status: "never", ageDays: null });
    expect(freshness(snap("a", "2026-11-10", 0), "2026-11-18", { attentionDays: 10, unreliableDays: 20 }).status).toBe("recent");
  });
});

describe("estimated balance", () => {
  const s = snap("a", "2026-11-10", 100000);
  it("declared + confirmed movements after the declaration up to today; never overwrites the declaration", () => {
    const e = estimateBalance(s, [mv("2026-11-10", -5000), mv("2026-11-12", -2000), mv("2026-11-15", 30000), mv("2026-11-20", -1000)], "2026-11-18", thresholds);
    // the declaration's own day (-5000) is in the end-of-day balance; shown as an uncertainty
    expect(e).toMatchObject({ declared: { amount: 100000, date: "2026-11-10" }, estimated: 128000, included: 2, reliability: "partial", gaps: [{ kind: "same-day", count: 1, amount: -5000 }] });
    expect(estimateBalance(s, [mv("2026-11-12", -2000)], "2026-11-18", thresholds)).toMatchObject({ estimated: 98000, reliability: "complete", gaps: [] });
  });

  it("lists its gaps instead of assuming zero: unknown debit dates, past-due unconfirmed debits, an old declaration", () => {
    const e = estimateBalance(s, [mv(null, -3000, "unknown", "u1"), mv("2026-11-12", -2000, "expected", "x1"), mv("2026-11-13", -100)], "2026-11-18", thresholds);
    expect(e.estimated).toBe(99900);
    expect(e.gaps).toEqual([
      { kind: "unknown-date", count: 1, amount: -3000 },
      { kind: "unconfirmed", count: 1, amount: -2000 },
    ]);
    expect(e.reliability).toBe("unreliable"); // two warning gaps
    const one = estimateBalance(s, [mv(null, -3000, "unknown")], "2026-11-18", thresholds);
    expect(one.reliability).toBe("partial");
    const old = estimateBalance(snap("a", "2026-09-01", 0), [], "2026-11-18", thresholds);
    expect(old.reliability).toBe("unreliable");
    expect(old.gaps).toEqual([{ kind: "old-declaration", count: 1, amount: 0 }]);
  });

  it("never declared: no estimate at all (not zero)", () => {
    const e = estimateBalance(null, [mv("2026-11-12", -2000)], "2026-11-18", thresholds);
    expect(e).toMatchObject({ declared: null, estimated: null, reliability: "unreliable", freshness: { status: "never" } });
  });
});

describe("projected balance", () => {
  it("estimated + future expected and planned movements up to a date; unknown dates excluded and counted", () => {
    const e = estimateBalance(snap("a", "2026-11-10", 100000), [mv("2026-11-12", -2000)], "2026-11-18", thresholds);
    const p = projectBalance(e, [mv("2026-11-25", -50000, "expected"), mv("2026-12-02", -1000, "expected"), mv("2026-11-28", 400000, "expected"), mv(null, -9000, "unknown")], "2026-11-18", "2026-11-30");
    expect(p).toMatchObject({ start: 98000, projected: 448000, futureIn: 400000, futureOut: -50000, unknownExcluded: 1 });
  });
  it("no projection without an estimate", () => {
    expect(projectBalance(estimateBalance(null, [], "2026-11-18", thresholds), [], "2026-11-18", "2026-11-30").projected).toBeNull();
  });
});

describe("historical balance", () => {
  const snaps = [snap("a", "2026-10-01", 50000), snap("b", "2026-11-01", 70000)];
  it("uses the snapshot at or before the date plus confirmed movements after it, never a later declaration", () => {
    expect(balanceAt(snaps, [mv("2026-10-05", -1000), mv("2026-10-20", -500), mv("2026-11-03", -10)], "2026-10-31")).toBe(48500);
    expect(balanceAt(snaps, [mv("2026-11-03", -10)], "2026-11-05")).toBe(69990);
    expect(balanceAt(snaps, [], "2026-09-30")).toBeNull();
  });
});

describe("estimate gaps known only to the service", () => {
  const s = snap("a", "2026-11-15", 100000);
  it("operations without an account and statement coverage qualify the estimate without changing it", () => {
    const none = estimateBalance(s, [], "2026-11-18", thresholds, { coverageEnd: null });
    expect(none).toMatchObject({ estimated: 100000, reliability: "partial", gaps: [{ kind: "no-statement", count: 0, amount: 0 }] });
    const ends = estimateBalance(s, [], "2026-11-18", thresholds, { coverageEnd: "2026-11-14" });
    expect(ends.gaps).toEqual([{ kind: "coverage-ends", count: 0, amount: 0, date: "2026-11-14" }]);
    expect(estimateBalance(s, [], "2026-11-18", thresholds, { coverageEnd: "2026-11-18" }).reliability).toBe("complete");
    const two = estimateBalance(s, [mv(null, -100, "unknown")], "2026-11-18", thresholds, { unassigned: { count: 2, amount: -5000 }, coverageEnd: null });
    expect(two.reliability).toBe("unreliable");
    expect(two.gaps.map((g) => g.kind)).toEqual(["unknown-date", "no-account", "no-statement"]);
  });
});

describe("end-of-day declarations (D-013, approved)", () => {
  const s = snap("a", "2026-11-10", 100000);
  it("movements dated on the declaration's day are taken as included, but shown as an uncertainty, never silently", () => {
    const e = estimateBalance(s, [mv("2026-11-10", -5000, "confirmed", "same"), mv("2026-11-10", 2000, "confirmed", "same2"), mv("2026-11-11", -1000)], "2026-11-18", thresholds);
    expect(e.estimated).toBe(99000);
    expect(e.included).toBe(1);
    expect(e.gaps).toEqual([{ kind: "same-day", count: 2, amount: -3000 }]);
    expect(e.reliability).toBe("partial");
  });

  it("every signed confirmed movement counts: credits and incoming transfers as well as debits", () => {
    const e = estimateBalance(s, [mv("2026-11-11", 1740000), mv("2026-11-12", 200000), mv("2026-11-13", -412000), mv("2026-11-14", -50000)], "2026-11-18", thresholds);
    expect(e.estimated).toBe(100000 + 1740000 + 200000 - 412000 - 50000);
    expect(e.included).toBe(4);
  });
});

describe("month-end balance: effective date, not entry date (D-025)", () => {
  const end = "2026-11-30";
  it("a declaration effective on the last day is the exact month-end balance — even entered afterwards", () => {
    const r = monthEndBalance([snap("a", "2026-11-30", 120000)], [mv("2026-11-30", -5000)], end, thresholds);
    expect(r).toMatchObject({ amount: 120000, basis: "declared", reliability: "exact", ageDays: 0, base: { date: "2026-11-30", amount: 120000 } });
  });

  it("a declaration a few days before the end is never presented as the month-end declaration: an estimate with the movements after it", () => {
    const r = monthEndBalance([snap("a", "2026-11-27", 100000)], [mv("2026-11-28", -3000), mv("2026-11-29", 50000), mv("2026-12-01", -9999)], end, thresholds, { coverageEnd: end });
    expect(r).toMatchObject({ basis: "estimated", amount: 147000, reliability: "complete", ageDays: 3, recent: true, included: 2 });
    expect(MONTH_END_FRESH_DAYS).toBe(5);
  });

  it("the 5-day threshold qualifies freshness only", () => {
    const r = monthEndBalance([snap("a", "2026-11-20", 100000)], [], end, thresholds, { coverageEnd: end });
    expect(r).toMatchObject({ basis: "estimated", amount: 100000, reliability: "complete", ageDays: 10, recent: false });
  });

  it("incomplete movements keep the estimate partial or unreliable — never exact", () => {
    const noStatement = monthEndBalance([snap("a", "2026-11-25", 100000)], [mv("2026-11-26", -1000)], end, thresholds, { coverageEnd: null });
    expect(noStatement).toMatchObject({ basis: "estimated", reliability: "partial", amount: 99000 });
    expect(noStatement.gaps.map((g) => g.kind)).toContain("no-statement");
    const shortCoverage = monthEndBalance([snap("a", "2026-11-25", 100000)], [], end, thresholds, { coverageEnd: "2026-11-27" });
    expect(shortCoverage.reliability).toBe("partial");
    expect(shortCoverage.gaps.find((g) => g.kind === "coverage-ends")?.date).toBe("2026-11-27");
    const gaps = monthEndBalance([snap("a", "2026-11-25", 100000)], [mv(null, -2000, "unknown"), mv("2026-11-28", -500, "expected")], end, thresholds, { coverageEnd: end, unassigned: { count: 0, amount: 0 } });
    expect(gaps.reliability).toBe("unreliable");
    const old = monthEndBalance([snap("a", "2026-09-01", 100000)], [], end, thresholds, { coverageEnd: end });
    expect(old.reliability).toBe("unreliable");
  });

  it("nothing declared on or before the month end: unknown, never zero (a later declaration does not count)", () => {
    const r = monthEndBalance([snap("a", "2026-12-02", 100000)], [mv("2026-11-10", -1000)], end, thresholds);
    expect(r).toMatchObject({ amount: null, basis: "unknown", reliability: "unknown", base: null });
  });

  it("a corrected declaration counts by its replacement", () => {
    const r = monthEndBalance([snap("a", "2026-11-30", 1000, "b"), snap("b", "2026-11-30", 2000)], [], end, thresholds);
    expect(r).toMatchObject({ amount: 2000, basis: "declared" });
  });
});

describe("statement coverage reached without a gap", () => {
  const periods = [
    { from: "2026-11-01", to: "2026-11-15" },
    { from: "2026-11-10", to: "2026-11-27" },
    { from: "2026-11-29", to: "2026-12-31" },
  ];
  it("follows overlapping periods and stops at the first uncovered day", () => {
    expect(coveredThrough(periods, "2026-11-05", "2026-11-30")).toBe("2026-11-27");
    expect(coveredThrough(periods, "2026-11-29", "2026-11-30")).toBe("2026-11-30");
    expect(coveredThrough(periods, "2026-11-28", "2026-11-30")).toBeNull();
    expect(coveredThrough([], "2026-11-01", "2026-11-30")).toBeNull();
    expect(coveredThrough([], "2026-12-01", "2026-11-30")).toBe("2026-11-30");
  });
});

describe("QA-FINAL-01 — an unconfirmed movement due today or overdue is never dropped", () => {
  // declared on the 10th; today is the 20th
  const s = snap("a", "2031-05-10", 100000);
  const today = "2031-05-20";
  it("its position against the account's latest declaration and today", () => {
    expect(pendingPosition("2031-05-21", "2031-05-10", today)).toBe("future");
    expect(pendingPosition("2031-05-20", "2031-05-10", today)).toBe("due");
    expect(pendingPosition("2031-05-19", "2031-05-10", today)).toBe("overdue");
    // across a month boundary, still overdue — never a new date
    expect(pendingPosition("2031-04-30", "2031-04-20", today)).toBe("overdue");
    // on or before the declaration: the declared balance may or may not hold it — unknown, never assumed either way
    expect(pendingPosition("2031-05-10", "2031-05-10", today)).toBe("maybe-included");
    expect(pendingPosition("2031-05-08", "2031-05-10", today)).toBe("maybe-included");
    expect(pendingPosition(null, "2031-05-10", today)).toBe("undated");
    // never declared: nothing can hold it
    expect(pendingPosition("2031-05-19", null, today)).toBe("overdue");
  });

  it("the projected balance carries what is due and overdue once, lists what the declaration may hold, never counts a confirmed movement twice", () => {
    const moves = [
      mv("2031-05-15", -5000), // confirmed after the declaration: in the estimate, once
      mv("2031-05-09", -7000), // confirmed before it: in the declared balance
      mv("2031-05-19", -1000, "expected"), // overdue
      mv("2031-05-20", -2000, "expected"), // due today
      mv("2031-05-25", -3000, "expected"), // future
      mv("2031-05-08", -4000, "expected"), // on or before the declaration: maybe included
      mv(null, -6000, "unknown"), // undated
    ];
    const e = estimateBalance(s, moves, today, thresholds);
    expect(e.estimated).toBe(100000 - 5000);
    const p = projectBalance(e, moves, today, "2031-05-31");
    expect(p.carried).toEqual({ count: 2, amount: -3000 });
    expect(p.possiblyIncluded).toEqual({ count: 1, amount: -4000 });
    expect(p.futureOut).toBe(-3000 - 3000);
    expect(p.projected).toBe(100000 - 5000 - 1000 - 2000 - 3000);
    expect(p.unknownExcluded).toBe(1);
  });

  it("once confirmed, the same movement is in the estimate and no longer carried", () => {
    const e = estimateBalance(s, [mv("2031-05-20", -2000)], today, thresholds);
    const p = projectBalance(e, [mv("2031-05-20", -2000)], today, "2031-05-31");
    expect(e.estimated).toBe(98000);
    expect(p.carried).toEqual({ count: 0, amount: 0 });
    expect(p.projected).toBe(98000);
  });

  it("never declared: unknown, whatever is due", () => {
    const e = estimateBalance(null, [mv("2031-05-20", -2000, "expected")], today, thresholds);
    expect(projectBalance(e, [mv("2031-05-20", -2000, "expected")], today, "2031-05-31").projected).toBeNull();
  });
});
