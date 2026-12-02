import { describe, expect, it } from "vitest";

import {
  type DeclaredOutstanding,
  type RateTerms,
  type ReferenceRate,
  checkRepayment,
  effectiveRate,
  formatRate,
  installmentSchedule,
  monthlyInterestEstimate,
  outstandingAt,
  parseRate,
  rateChangePreview,
  reconcile,
} from "@/domain/commitments";

describe("rates (percent × 10 000, exact integers)", () => {
  it("parses and formats with up to 4 decimals; margins may be negative", () => {
    expect(parseRate("6,25")).toBe(62500);
    expect(parseRate("0.4")).toBe(4000);
    expect(parseRate("-0,5")).toBe(-5000);
    expect(parseRate("4,12345")).toBeNull();
    expect(parseRate("")).toBeNull();
    expect(parseRate("101")).toBeNull();
    expect(formatRate(64000, "fr")).toBe("6,4 %");
    expect(formatRate(62500, "en")).toBe("6.25%");
  });

  const terms: RateTerms[] = [
    { effectiveDate: "2016-03-10", kind: "variable", fixedRate: null, margin: 4000, reference: "prime" },
    { effectiveDate: "2027-01-01", kind: "fixed", fixedRate: 45000, margin: null, reference: null },
  ];
  const prime: ReferenceRate[] = [
    { reference: "prime", effectiveDate: "2023-05-22", rate: 62500 },
    { reference: "prime", effectiveDate: "2025-01-06", rate: 60000 },
  ];

  it("effective rate at a date: the terms in force, Prime in force + margin, or the fixed rate", () => {
    expect(effectiveRate(terms, prime, "2024-06-01")).toEqual({ rate: 66500, kind: "variable", reference: 62500, margin: 4000, termsFrom: "2016-03-10", referenceFrom: "2023-05-22" });
    expect(effectiveRate(terms, prime, "2026-11-18").rate).toBe(64000);
    expect(effectiveRate(terms, prime, "2027-02-01")).toMatchObject({ rate: 45000, kind: "fixed" });
  });

  it("unknown, never zero: no terms yet, or no Prime known at that date", () => {
    expect(effectiveRate(terms, prime, "2015-01-01").rate).toBeNull();
    expect(effectiveRate(terms, prime, "2020-01-01")).toMatchObject({ rate: null, kind: "variable", reference: null });
  });

  it("a new Prime value: preview of each variable loan's effective rate before → after; fixed loans unchanged", () => {
    const loans = [
      { id: "l1", terms },
      { id: "l2", terms: [{ effectiveDate: "2020-01-01", kind: "fixed" as const, fixedRate: 39000, margin: null, reference: null }] },
    ];
    expect(rateChangePreview(loans, prime, { reference: "prime", effectiveDate: "2026-12-01", rate: 57500 })).toEqual([{ id: "l1", before: 64000, after: 61500 }]);
  });

  it("monthly interest estimate = outstanding × rate / 12, rounded once (an estimate, labelled as such)", () => {
    expect(monthlyInterestEstimate(69039300, 64000)).toBe(368210);
    expect(monthlyInterestEstimate(69039300, null)).toBeNull();
  });
});

describe("outstanding: declared at a date + principal movements after it", () => {
  const declared: DeclaredOutstanding[] = [
    { id: "d1", date: "2026-08-31", amount: 69682000, supersededBy: null },
    { id: "d2", date: "2026-10-31", amount: 69039300, supersededBy: null },
    { id: "d0", date: "2026-10-31", amount: 69000000, supersededBy: "d2" },
  ];
  const moves = [
    { date: "2026-09-10", amount: -320580 },
    { date: "2026-11-10", amount: -325180 },
    { date: "2026-12-10", amount: -325900 },
  ];

  it("latest active declaration at or before the date, minus principal repaid after it", () => {
    expect(outstandingAt(declared, moves, "2026-11-18")).toEqual({ amount: 68714120, basis: "declared", from: { date: "2026-10-31", amount: 69039300 }, after: 1 });
    expect(outstandingAt(declared, moves, "2026-09-30")).toMatchObject({ amount: 69361420, after: 1 });
  });

  it("no declaration: the sum of recorded movements when there are some (a personal debt), unknown otherwise", () => {
    expect(outstandingAt([], [{ date: "2026-09-03", amount: 150000 }, { date: "2026-11-01", amount: -50000 }], "2026-11-18")).toEqual({ amount: 100000, basis: "movements", from: null, after: 2 });
    expect(outstandingAt([], [], "2026-11-18")).toEqual({ amount: null, basis: "unknown", from: null, after: 0 });
  });

  it("reconciliation: the gap between the institution's figure and the estimate; a gap needs a reason", () => {
    expect(reconcile(68714120, 68700000, "")).toEqual({ gap: -14120, needsReason: true, ok: false });
    expect(reconcile(68714120, 68700000, "intérêts courus")).toEqual({ gap: -14120, needsReason: true, ok: true });
    expect(reconcile(68714120, 68714120, "")).toEqual({ gap: 0, needsReason: false, ok: true });
    expect(reconcile(null, 68714120, "")).toEqual({ gap: null, needsReason: false, ok: true });
  });

  it("a repayment never exceeds what is outstanding (when known)", () => {
    expect(checkRepayment(100000, 50000)).toBe("ok");
    expect(checkRepayment(100000, 100001)).toBe("exceeds");
    expect(checkRepayment(null, 100001)).toBe("ok");
  });
});

describe("instalment schedule (P14): settlements of the purchase", () => {
  it("settled, due (date passed, not confirmed), future, unknown; outstanding = everything not confirmed", () => {
    const s = installmentSchedule(
      [
        { id: "s3", date: "2026-12-10", amount: 37500, status: "expected" },
        { id: "s1", date: "2026-10-10", amount: 37500, status: "confirmed" },
        { id: "s2", date: "2026-11-10", amount: 37500, status: "expected" },
        { id: "s4", date: null, amount: 37500, status: "expected" },
      ],
      "2026-11-18",
    );
    expect(s.lines.map((l) => [l.index, l.state])).toEqual([
      [1, "settled"],
      [2, "due"],
      [3, "future"],
      [4, "unknown"],
    ]);
    expect(s).toMatchObject({ count: 4, settled: 37500, outstanding: 112500 });
  });
});
