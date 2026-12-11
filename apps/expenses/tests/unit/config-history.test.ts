import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { ConfigHistoryError, archiveMonth, effectiveMonthFor, objectActiveIn, planActiveIn, planVersionChange, versionAt } from "@/domain/config-history";

const versions = [
  { effectiveMonth: "2026-09", value: 100 },
  { effectiveMonth: "2026-11", value: 150 },
  { effectiveMonth: "2027-01", value: 200 },
];

describe("versionAt", () => {
  it("returns the latest version effective at or before the month", () => {
    expect(versionAt(versions, "2026-09")?.value).toBe(100);
    expect(versionAt(versions, "2026-10")?.value).toBe(100);
    expect(versionAt(versions, "2026-11")?.value).toBe(150);
    expect(versionAt(versions, "2026-12")?.value).toBe(150);
    expect(versionAt(versions, "2027-06")?.value).toBe(200);
  });

  it("returns null before the first version — a past month never borrows a later configuration", () => {
    expect(versionAt(versions, "2026-08")).toBeNull();
    expect(versionAt([], "2026-08")).toBeNull();
  });

  it("does not depend on input order", () => {
    fc.assert(
      fc.property(fc.shuffledSubarray(versions, { minLength: 3, maxLength: 3 }), (shuffled) => {
        expect(versionAt(shuffled, "2026-12")?.value).toBe(150);
      }),
    );
  });

  it("refuses two versions for the same month", () => {
    expect(() => versionAt([...versions, { effectiveMonth: "2026-11", value: 1 }], "2026-12")).toThrow(ConfigHistoryError);
  });
});

describe("effectiveMonthFor (change modes)", () => {
  it("current month by default, next month, or a custom month", () => {
    expect(effectiveMonthFor({ mode: "current" }, "2026-12-01")).toBe("2026-12");
    expect(effectiveMonthFor({ mode: "next" }, "2026-12-31")).toBe("2027-01");
    expect(effectiveMonthFor({ mode: "custom", month: "2026-08" }, "2026-12-01")).toBe("2026-08");
  });

  it("rejects a malformed custom month", () => {
    expect(() => effectiveMonthFor({ mode: "custom", month: "2026-13" }, "2026-12-01")).toThrow(ConfigHistoryError);
  });
});

describe("planVersionChange", () => {
  it("a change from the current month leaves earlier months untouched", () => {
    const plan = planVersionChange(versions, "2026-12", "2026-12");
    expect(plan.replaces).toBeNull();
    expect(plan.affectedPastMonths).toEqual([]);
  });

  it("replaces the version of the same effective month instead of adding a duplicate", () => {
    const plan = planVersionChange(versions, "2026-11", "2026-12");
    expect(plan.replaces).toBe("2026-11");
  });

  it("a retroactive change lists the past months whose figures it changes (until the next version)", () => {
    // 2026-10 change, today December: affects October and November? No — November has its own version.
    const plan = planVersionChange(versions, "2026-10", "2026-12");
    expect(plan.affectedPastMonths).toEqual(["2026-10"]);
    const plan2 = planVersionChange([{ effectiveMonth: "2026-01", value: 1 }], "2026-09", "2026-12");
    expect(plan2.affectedPastMonths).toEqual(["2026-09", "2026-10", "2026-11"]);
  });

  it("a future change affects no past month", () => {
    expect(planVersionChange(versions, "2027-03", "2026-12").affectedPastMonths).toEqual([]);
  });
});

describe("archiving never rewrites history (D-025)", () => {
  // 2026-12-05 23:30 UTC is already 2026-12-06 in Jerusalem; 2026-11-30 22:30 UTC is 2026-12-01 there
  const lateNov = new Date("2026-11-30T21:30:00Z"); // 23:30 in Jerusalem, still November
  const decInJerusalem = new Date("2026-11-30T22:30:00Z"); // 00:30 on 1 December in Jerusalem

  it("dates the archive in the financial calendar", () => {
    expect(archiveMonth(null)).toBeNull();
    expect(archiveMonth(lateNov)).toBe("2026-11");
    expect(archiveMonth(decInJerusalem)).toBe("2026-12");
    expect(archiveMonth(decInJerusalem.toISOString())).toBe("2026-12");
  });

  it("a plan stops applying from its archive month, never before", () => {
    expect(planActiveIn(null, "2030-01")).toBe(true);
    expect(planActiveIn(decInJerusalem, "2026-11")).toBe(true);
    expect(planActiveIn(decInJerusalem, "2026-12")).toBe(false);
    expect(planActiveIn(decInJerusalem, "2027-01")).toBe(false);
    expect(planActiveIn(lateNov, "2026-11")).toBe(false);
    expect(planActiveIn(lateNov, "2026-10")).toBe(true);
  });

  it("a real object still exists in the month it was archived in", () => {
    expect(objectActiveIn(null, "2030-01")).toBe(true);
    expect(objectActiveIn(decInJerusalem, "2026-12")).toBe(true);
    expect(objectActiveIn(decInJerusalem, "2026-11")).toBe(true);
    expect(objectActiveIn(decInJerusalem, "2027-01")).toBe(false);
  });
});
