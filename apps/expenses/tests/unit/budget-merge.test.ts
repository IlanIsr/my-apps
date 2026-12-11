import { describe, expect, it } from "vitest";

import { applicableFrom, budgetSituation, envelopeChoicesFor, envelopeSituation, mergedBudget, mergedEnvelope } from "@/domain/budget-merge";
import type { BudgetVersion } from "@/domain/budgets";

const v = (effectiveMonth: string, amount: number | null, pace: BudgetVersion["pace"] = "linear"): BudgetVersion => ({ effectiveMonth, amount, pace });
const M = "2026-12";

describe("SET-06 budget of a category merge", () => {
  it("applicable: an amount in force at M or a later version with one; an ended budget is not", () => {
    expect(applicableFrom([v("2026-01", 1000)], M)).toBe(true);
    expect(applicableFrom([v("2026-01", 1000), v("2026-06", null)], M)).toBe(false);
    expect(applicableFrom([v("2027-02", 500)], M)).toBe(true);
    expect(applicableFrom(null, M)).toBe(false);
  });

  it("situations: none, one side, conflict", () => {
    expect(budgetSituation(null, null, M)).toBe("none");
    expect(budgetSituation(null, [v("2026-01", 1)], M)).toBe("target_only");
    expect(budgetSituation([v("2026-01", 1)], null, M)).toBe("source_only");
    expect(budgetSituation([v("2026-01", 1)], [v("2026-03", 2)], M)).toBe("conflict");
  });

  it("only one budget: kept by default, with its future-dated versions", () => {
    const src = [v("2026-01", 30000), v("2027-03", 35000)];
    expect(mergedBudget(src, null, M, null).versions).toEqual([v(M, 30000), v("2027-03", 35000)]);
    const tgt = [v("2026-05", 20000, "scheduled")];
    expect(mergedBudget(null, tgt, M, null).versions).toEqual([v(M, 20000, "scheduled")]);
  });

  it("a conflict never resolves itself", () => {
    expect(() => mergedBudget([v("2026-01", 1)], [v("2026-01", 2)], M, null)).toThrow();
  });

  it("combine: both amounts at M and at every later change of either, future versions carried, not lost", () => {
    const src = [v("2026-01", 30000), v("2027-02", 40000)];
    const tgt = [v("2026-01", 50000, "scheduled"), v("2027-04", null)];
    const r = mergedBudget(src, tgt, M, { kind: "combine" });
    expect(r.versions).toEqual([v(M, 80000, "scheduled"), v("2027-02", 90000, "scheduled"), v("2027-04", 40000, "linear")]);
    expect(r.notApplied).toEqual([]);
  });

  it("combine: identical consecutive results are collapsed; both ended → the result ends", () => {
    const r = mergedBudget([v("2026-01", 100), v("2027-01", null)], [v("2026-01", 200), v("2027-01", null)], M, { kind: "combine" });
    expect(r.versions).toEqual([v(M, 300), v("2027-01", null)]);
  });

  it("keep the target: the source's later versions are listed as not applied", () => {
    const r = mergedBudget([v("2026-01", 100), v("2027-02", 150)], [v("2026-01", 200)], M, { kind: "keep_target" });
    expect(r.versions).toEqual([v(M, 200)]);
    expect(r.notApplied).toEqual([v("2027-02", 150)]);
  });

  it("custom: the amount from M; the target's later versions stay scheduled and are listed", () => {
    const r = mergedBudget([v("2026-01", 100)], [v("2026-01", 200), v("2027-06", 250)], M, { kind: "custom", amount: 280, pace: "irregular" });
    expect(r.versions).toEqual([v(M, 280, "irregular"), v("2027-06", 250)]);
    expect(r.stillScheduled).toEqual([v("2027-06", 250)]);
    expect(() => mergedBudget([v("2026-01", 1)], [v("2026-01", 2)], M, { kind: "custom", amount: -1, pace: "linear" })).toThrow();
  });

  it("history before M is never part of the result (the earlier versions stay as they were)", () => {
    const r = mergedBudget([v("2025-01", 9), v("2026-01", 100)], [v("2025-06", 7), v("2026-02", 200)], M, { kind: "combine" });
    expect(r.versions.every((x) => x.effectiveMonth >= M)).toBe(true);
  });
});

describe("SET-06 envelope membership of a category merge", () => {
  it("situations and the choices they need", () => {
    expect(envelopeSituation(null, null)).toBe("none");
    expect(envelopeSituation("e1", "e1")).toBe("same");
    expect(envelopeSituation(null, "e2")).toBe("target_only");
    expect(envelopeSituation("e1", null)).toBe("source_only");
    expect(envelopeSituation("e1", "e2")).toBe("conflict");
    expect(envelopeChoicesFor("conflict")).toEqual(["keep_target", "use_source"]);
    expect(envelopeChoicesFor("source_only")).toEqual(["use_source", "none"]);
    expect(envelopeChoicesFor("same")).toEqual([]);
  });

  it("no silent change: a difference needs a valid explicit choice", () => {
    expect(mergedEnvelope("e1", "e1", null)).toBe("e1");
    expect(mergedEnvelope(null, "e2", null)).toBe("e2");
    expect(() => mergedEnvelope("e1", "e2", null)).toThrow();
    expect(() => mergedEnvelope("e1", "e2", "none")).toThrow();
    expect(mergedEnvelope("e1", "e2", "use_source")).toBe("e1");
    expect(mergedEnvelope("e1", null, "none")).toBe(null);
    expect(mergedEnvelope("e1", null, "use_source")).toBe("e1");
  });
});
