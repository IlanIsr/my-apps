import { describe, expect, it } from "vitest";

import { type BalanceMovement, type Snapshot, balanceAt, estimateBalance, freshness, projectBalance, snapshotAt } from "@/domain/balances";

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
