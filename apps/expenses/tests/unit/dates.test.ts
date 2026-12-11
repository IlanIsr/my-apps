import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  DateError,
  addDays,
  addMonthsClamped,
  compareDates,
  dayOfMonth,
  daysBetween,
  daysInMonth,
  isIsoDate,
  isoWeekday,
  monthEnd,
  monthOf,
  monthStart,
  monthsBetween,
  parseIsoDate,
  shiftMonth,
  todayIn,
} from "@/domain/dates";

describe("isIsoDate / parseIsoDate", () => {
  it("accepts real calendar dates only", () => {
    expect(isIsoDate("2024-02-29")).toBe(true);
    expect(isIsoDate("2026-02-29")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("2026-1-01")).toBe(false);
    expect(isIsoDate("2026-04-31")).toBe(false);
  });

  it("throws on invalid input", () => {
    expect(() => parseIsoDate("2026-02-30")).toThrow(DateError);
  });
});

describe("day arithmetic", () => {
  it("crosses month, year and leap-day boundaries", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2024-03-01", -1)).toBe("2024-02-29");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("is unaffected by daylight-saving transitions (Israel: 2026-03-27, 2026-10-25)", () => {
    expect(addDays("2026-03-26", 2)).toBe("2026-03-28");
    expect(addDays("2026-10-24", 2)).toBe("2026-10-26");
    expect(daysBetween("2026-03-01", "2026-04-01")).toBe(31);
  });

  it("addDays and daysBetween are inverse", () => {
    fc.assert(
      fc.property(
        fc.date({ min: new Date("1990-01-01"), max: new Date("2090-12-31"), noInvalidDate: true }),
        fc.integer({ min: -5000, max: 5000 }),
        (d, n) => {
          const iso = d.toISOString().slice(0, 10);
          expect(daysBetween(iso, addDays(iso, n))).toBe(n);
        },
      ),
    );
  });

  it("weekday (ISO: Monday = 1 … Sunday = 7)", () => {
    expect(isoWeekday("2026-12-01")).toBe(2); // Tuesday
    expect(isoWeekday("2026-12-06")).toBe(7); // Sunday
  });

  it("compares", () => {
    expect(compareDates("2026-01-02", "2026-01-10")).toBeLessThan(0);
    expect(compareDates("2026-01-10", "2026-01-10")).toBe(0);
  });
});

describe("months", () => {
  it("knows month lengths", () => {
    expect(daysInMonth("2024-02")).toBe(29);
    expect(daysInMonth("2026-02")).toBe(28);
    expect(daysInMonth("2026-04")).toBe(30);
    expect(daysInMonth("2026-12")).toBe(31);
    expect(daysInMonth("2100-02")).toBe(28);
    expect(daysInMonth("2000-02")).toBe(29);
  });

  it("start, end, month of a date, day of month", () => {
    expect(monthOf("2026-11-18")).toBe("2026-11");
    expect(monthStart("2026-11")).toBe("2026-11-01");
    expect(monthEnd("2026-02")).toBe("2026-02-28");
    expect(dayOfMonth("2026-11-18")).toBe(18);
  });

  it("shifts and counts months across years", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-05", -17)).toBe("2024-12");
    expect(monthsBetween("2025-11", "2026-02")).toBe(3);
  });

  it("clamps the day when the target month is shorter (explicit recurrence policy)", () => {
    expect(addMonthsClamped("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonthsClamped("2024-01-31", 1)).toBe("2024-02-29");
    expect(addMonthsClamped("2026-03-31", 1)).toBe("2026-04-30");
    expect(addMonthsClamped("2026-08-31", -6)).toBe("2026-02-28");
    expect(addMonthsClamped("2026-01-15", 12)).toBe("2027-01-15");
  });
});

describe("todayIn (business date in the user's calendar)", () => {
  it("uses Asia/Jerusalem, not UTC", () => {
    // 2026-11-30 22:30 UTC = 2026-12-01 00:30 in Jerusalem (UTC+2 in winter)
    expect(todayIn("Asia/Jerusalem", new Date("2026-11-30T22:30:00Z"))).toBe("2026-12-01");
    // 2026-07-31 21:30 UTC = 2026-08-01 00:30 in Jerusalem (UTC+3 in summer)
    expect(todayIn("Asia/Jerusalem", new Date("2026-07-31T21:30:00Z"))).toBe("2026-08-01");
    expect(todayIn("Asia/Jerusalem", new Date("2026-07-31T20:30:00Z"))).toBe("2026-07-31");
  });
});
