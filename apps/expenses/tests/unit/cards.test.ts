import { describe, expect, it } from "vitest";

import { DEBIT_DAY_MAX, DEBIT_DAY_MIN, deferredDebitDate, isDebitDay } from "@/domain/cards";

describe("deferred card debit date", () => {
  it("is the configured day of the month after the purchase", () => {
    expect(deferredDebitDate("2026-11-03", 10)).toBe("2026-12-10");
    expect(deferredDebitDate("2026-11-30", 2)).toBe("2026-12-02");
    expect(deferredDebitDate("2026-12-15", 10)).toBe("2027-01-10");
  });

  it("days 1–31 are accepted; a day missing from the month falls on its last day", () => {
    expect([DEBIT_DAY_MIN, DEBIT_DAY_MAX]).toEqual([1, 31]);
    expect(isDebitDay(31)).toBe(true);
    expect(isDebitDay(0) || isDebitDay(32) || isDebitDay(10.5)).toBe(false);
    expect(deferredDebitDate("2027-01-20", 31)).toBe("2027-02-28");
    expect(deferredDebitDate("2028-01-20", 31)).toBe("2028-02-29");
    expect(deferredDebitDate("2026-03-05", 31)).toBe("2026-04-30");
  });

  it("keeps the anchor: after a short month the configured day applies again", () => {
    const debits = ["2027-01-05", "2027-02-05", "2027-03-05"].map((d) => deferredDebitDate(d, 31));
    expect(debits).toEqual(["2027-02-28", "2027-03-31", "2027-04-30"]);
  });

  it("refuses an invalid day", () => {
    expect(() => deferredDebitDate("2026-11-03", 0)).toThrow();
    expect(() => deferredDebitDate("2026-11-03", 32)).toThrow();
  });
});
