/**
 * Phase 12.7 — statement coverage (REAL-003, REAL-004, REAL-047). A source added to Expenses on a given day is
 * required from that day only; before it, nothing says whether statements were required — even when a statement
 * imported later covers those days. Invented dates.
 */
import { describe, expect, it } from "vitest";

import { monthCoverage, sourceStatus } from "@/domain/imports/coverage";

const today = "2031-06-09";
/** Bank account and card both added on 8 June (start not confirmed); statements imported for the whole year so far. */
const requirements = [
  { key: "acc:a", from: "2031-06-08", to: null, startConfirmed: false },
  { key: "card:c", from: "2031-06-08", to: null, startConfirmed: false },
];
const periods = [
  { key: "acc:a", from: "2031-01-01", to: "2031-06-08" },
  { key: "card:c", from: "2031-01-01", to: "2031-06-09" },
];

describe("REAL-003 — an imported statement does not make its days « required »", () => {
  it("a month before the unconfirmed start stays undetermined, whatever was imported", () => {
    const may = monthCoverage("2031-05", requirements, periods, today);
    expect(may.status).toBe("undetermined");
    expect(may.sources.map(sourceStatus)).toEqual(["undetermined", "undetermined"]);
  });

  it("once the user says statements were required then, the same imports make the month complete", () => {
    const declared = [...requirements.map((r) => ({ ...r, startConfirmed: true })), { key: "acc:a", from: "2031-01-01", to: "2031-06-07", startConfirmed: true }, { key: "card:c", from: "2031-01-01", to: "2031-06-07", startConfirmed: true }];
    expect(monthCoverage("2031-05", declared, periods, today).status).toBe("complete");
  });
});

describe("REAL-004 — a source's status and the month's status follow the same order", () => {
  it("the running month, started before the requirement: every row says undetermined, not « pending x % » next to an undetermined total", () => {
    const june = monthCoverage("2031-06", requirements, periods, today);
    expect(june.status).toBe("undetermined");
    expect(june.sources.map(sourceStatus)).toEqual(["undetermined", "undetermined"]);
  });

  it("a missing day wins over everything; days not elapsed yet are pending; nothing required is not applicable", () => {
    const confirmed = requirements.map((r) => ({ ...r, from: "2031-06-01", startConfirmed: true }));
    const june = monthCoverage("2031-06", confirmed, [{ key: "acc:a", from: "2031-06-03", to: "2031-06-08" }, { key: "card:c", from: "2031-06-01", to: "2031-06-09" }], today);
    expect(june.sources.map(sourceStatus)).toEqual(["incomplete", "pending"]);
    expect(june.status).toBe("incomplete");
    expect(monthCoverage("2031-03", confirmed, [], today).sources.map(sourceStatus)).toEqual([]);
    const ended = [{ key: "acc:a", from: "2031-01-01", to: "2031-02-28", startConfirmed: true }];
    expect(monthCoverage("2031-03", [...ended, { key: "card:c", from: "2031-03-01", to: null, startConfirmed: true }], [{ key: "card:c", from: "2031-03-01", to: "2031-03-31" }], today).sources.map(sourceStatus)).toEqual(["complete"]);
  });
});
