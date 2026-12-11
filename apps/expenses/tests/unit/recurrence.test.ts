import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { dayOfMonth, daysInMonth, monthOf } from "@/domain/dates";
import { type Schedule, type VersionedSchedule, datesBetween, nthDate, occurrenceState, occurrencesFor } from "@/domain/recurrence";

const s = (over: Partial<Schedule>): Schedule => ({ frequency: "m1", anchor: "2026-01-31", day: null, every: 1, unit: "month", end: null, ...over });

describe("recurrence dates", () => {
  it("monthly keeps its anchor across shorter months (31 → 28/29 → 31)", () => {
    expect(datesBetween(s({}), "2026-01-01", "2026-06-30")).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31", "2026-06-30"]);
    expect(nthDate(s({ anchor: "2027-12-31" }), 2)).toBe("2028-02-29");
  });

  it("every 2 months, quarterly, yearly (29 Feb anchor → 28 Feb in common years)", () => {
    expect(datesBetween(s({ frequency: "m2", anchor: "2026-01-15" }), "2026-01-01", "2026-12-31")).toEqual(["2026-01-15", "2026-03-15", "2026-05-15", "2026-07-15", "2026-09-15", "2026-11-15"]);
    expect(datesBetween(s({ frequency: "m3", anchor: "2026-02-10" }), "2026-01-01", "2026-12-31")).toEqual(["2026-02-10", "2026-05-10", "2026-08-10", "2026-11-10"]);
    expect(datesBetween(s({ frequency: "y1", anchor: "2028-02-29" }), "2028-01-01", "2032-12-31")).toEqual(["2028-02-29", "2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29"]);
  });

  it("weekly and custom intervals (days, weeks, months)", () => {
    expect(datesBetween(s({ frequency: "w1", anchor: "2026-11-02" }), "2026-11-01", "2026-11-30")).toEqual(["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"]);
    expect(datesBetween(s({ frequency: "custom", anchor: "2026-11-01", every: 10, unit: "day" }), "2026-11-01", "2026-11-30")).toEqual(["2026-11-01", "2026-11-11", "2026-11-21"]);
    expect(datesBetween(s({ frequency: "custom", anchor: "2026-11-01", every: 2, unit: "week" }), "2026-11-01", "2026-11-30")).toEqual(["2026-11-01", "2026-11-15", "2026-11-29"]);
    expect(datesBetween(s({ frequency: "custom", anchor: "2026-01-31", every: 5, unit: "month" }), "2026-01-01", "2027-01-31")).toEqual(["2026-01-31", "2026-06-30", "2026-11-30"]);
  });

  it("a day of the month kept apart from the start: 31 stays 31 after a 30-day month", () => {
    expect(datesBetween(s({ anchor: "2026-11-05", day: 31 }), "2026-11-01", "2027-03-31")).toEqual(["2026-11-30", "2026-12-31", "2027-01-31", "2027-02-28", "2027-03-31"]);
    // a day already passed in the start month begins the next period
    expect(datesBetween(s({ anchor: "2026-11-20", day: 15 }), "2026-11-01", "2027-01-31")).toEqual(["2026-12-15", "2027-01-15"]);
    expect(datesBetween(s({ frequency: "m3", anchor: "2026-11-20", day: 15 }), "2026-11-01", "2027-06-30")).toEqual(["2027-02-15", "2027-05-15"]);
  });

  it("starts at the anchor and stops at the end date", () => {
    expect(datesBetween(s({ anchor: "2026-03-10", end: "2026-05-10" }), "2026-01-01", "2026-12-31")).toEqual(["2026-03-10", "2026-04-10", "2026-05-10"]);
  });

  it("monthly dates never drift (property): every date keeps the anchor day or the month's last day", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 31 }), fc.integer({ min: 0, max: 200 }), (day, k) => {
        const anchor = `2026-01-${String(day).padStart(2, "0")}`;
        const d = nthDate(s({ anchor }), k);
        expect(dayOfMonth(d)).toBe(Math.min(day, daysInMonth(monthOf(d))));
      }),
    );
  });
});

describe("rule versions (effective dates)", () => {
  const v1: VersionedSchedule = { effectiveDate: "2026-01-01", schedule: s({ anchor: "2026-01-05" }) };
  const v2: VersionedSchedule = { effectiveDate: "2026-04-01", schedule: s({ anchor: "2026-04-20" }) };

  it("each version produces its dates from its own effective date; earlier ones stay as they were", () => {
    expect(occurrencesFor([v1, v2], "2026-01-01", "2026-06-30")).toEqual([
      { date: "2026-01-05", version: 0 },
      { date: "2026-02-05", version: 0 },
      { date: "2026-03-05", version: 0 },
      { date: "2026-04-20", version: 1 },
      { date: "2026-05-20", version: 1 },
      { date: "2026-06-20", version: 1 },
    ]);
  });

  it("a version's dates never precede its effective date, and order does not matter", () => {
    const late = { effectiveDate: "2026-03-10", schedule: s({ anchor: "2026-01-05" }) };
    expect(occurrencesFor([late, v1], "2026-01-01", "2026-04-30").map((o) => o.date)).toEqual(["2026-01-05", "2026-02-05", "2026-03-05", "2026-04-05"]);
  });
});

describe("occurrence states", () => {
  it("upcoming before the due date, awaiting confirmation from it; confirmed / ignored once resolved", () => {
    expect(occurrenceState({ dueDate: "2026-11-20", resolution: null }, "2026-11-18")).toBe("upcoming");
    expect(occurrenceState({ dueDate: "2026-11-18", resolution: null }, "2026-11-18")).toBe("awaiting");
    expect(occurrenceState({ dueDate: "2026-11-01", resolution: "confirmed" }, "2026-11-18")).toBe("confirmed");
    expect(occurrenceState({ dueDate: "2026-12-01", resolution: "ignored" }, "2026-11-18")).toBe("ignored");
  });
});
