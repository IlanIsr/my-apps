import { describe, expect, it } from "vitest";

import { comparisonRange, resolvePeriod } from "@/domain/stats/periods";

const today = "2026-11-18";

describe("statistics periods (P1)", () => {
  it("calendar periods; the running one is incomplete and runs to today", () => {
    expect(resolvePeriod({ key: "month" }, today, null)).toMatchObject({ from: "2026-11-01", to: "2026-11-30", through: today, complete: false, elapsedDays: 18, days: 30, months: ["2026-11"] });
    expect(resolvePeriod({ key: "prev_month" }, today, null)).toMatchObject({ from: "2026-10-01", to: "2026-10-31", through: "2026-10-31", complete: true, elapsedDays: 31 });
    expect(resolvePeriod({ key: "last3" }, today, null)).toMatchObject({ from: "2026-09-01", to: "2026-11-30", months: ["2026-09", "2026-10", "2026-11"], complete: false });
    expect(resolvePeriod({ key: "last12" }, today, null).months).toHaveLength(12);
    expect(resolvePeriod({ key: "ytd" }, today, null)).toMatchObject({ from: "2026-01-01", through: today });
    expect(resolvePeriod({ key: "pick", month: "2026-02" }, today, null)).toMatchObject({ from: "2026-02-01", to: "2026-02-28", complete: true });
    expect(resolvePeriod({ key: "all" }, today, "2026-08-09")).toMatchObject({ from: "2026-08-09", to: today });
    expect(resolvePeriod({ key: "custom", from: "2026-10-10", to: "2026-10-19" }, today, null)).toMatchObject({ days: 10, complete: true });
    // invalid choices fall back to the current month
    expect(resolvePeriod({ key: "pick", month: "2027-01" }, today, null).from).toBe("2026-11-01");
    expect(resolvePeriod({ key: "custom", from: "2026-10-19", to: "2026-10-10" }, today, null).key).toBe("month");
  });

  it("an incomplete month is compared day for day — never with a complete month", () => {
    const p = resolvePeriod({ key: "month" }, today, null);
    expect(comparisonRange(p, "prev")).toMatchObject({ from: "2026-10-01", to: "2026-10-18", fullTo: "2026-10-31", dayForDay: true });
    expect(comparisonRange(p, "yoy")).toMatchObject({ from: "2025-11-01", to: "2025-11-18", dayForDay: true });
    expect(comparisonRange(p, "none")).toBeNull();
    // the 31st compared with a 30-day month stops at its end, not beyond
    const m = resolvePeriod({ key: "month" }, "2026-12-31", null);
    expect(comparisonRange(m, "prev")).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    const mar = resolvePeriod({ key: "month" }, "2026-03-30", null);
    expect(comparisonRange(mar, "prev")).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
  });

  it("complete periods compare with the whole equivalent period; multi-month windows shift by their length", () => {
    const oct = resolvePeriod({ key: "prev_month" }, today, null);
    expect(comparisonRange(oct, "prev")).toMatchObject({ from: "2026-09-01", to: "2026-09-30", dayForDay: false });
    const q = resolvePeriod({ key: "last3" }, today, null);
    expect(comparisonRange(q, "prev")).toMatchObject({ from: "2026-06-01", to: "2026-08-18", fullTo: "2026-08-31", dayForDay: true });
    expect(comparisonRange(q, "yoy")).toMatchObject({ from: "2025-09-01", to: "2025-11-18" });
    const c = resolvePeriod({ key: "custom", from: "2026-10-10", to: "2026-10-19" }, today, null);
    expect(comparisonRange(c, "prev")).toMatchObject({ from: "2026-09-30", to: "2026-10-09" });
    expect(comparisonRange(resolvePeriod({ key: "all" }, today, "2026-01-01"), "prev")).toBeNull();
    const ytd = resolvePeriod({ key: "ytd" }, today, null);
    expect(comparisonRange(ytd, "prev")).toMatchObject({ from: "2025-01-01", to: "2025-11-18" });
  });
});
