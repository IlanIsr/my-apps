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
  installmentEvidence,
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

  it("REAL-006 — before the first declaration, recorded repayments are not a ledger: the outstanding is unknown, never their negative sum", () => {
    // a loan declared late: only some earlier repayments are recorded, and nothing says what was owed before
    const late: DeclaredOutstanding[] = [{ id: "d1", date: "2031-06-08", amount: 4_100_000, supersededBy: null }];
    const partial = [
      { date: "2031-03-10", amount: -31_000 },
      { date: "2031-04-10", amount: -31_400 },
      { date: "2031-07-10", amount: -32_000 },
    ];
    expect(outstandingAt(late, partial, "2031-05-31")).toEqual({ amount: null, basis: "unknown", from: null, after: 0, incomplete: { firstDeclared: "2031-06-08" } });
    // from the declaration on: the declared figure, minus only what was repaid after it
    expect(outstandingAt(late, partial, "2031-06-30")).toMatchObject({ amount: 4_100_000, basis: "declared", after: 0 });
    expect(outstandingAt(late, partial, "2031-07-31")).toMatchObject({ amount: 4_068_000, basis: "declared", after: 1 });
  });

  it("REAL-006 — a ledger that reproduces its first declaration is complete: earlier dates keep the sum of its movements", () => {
    const declared: DeclaredOutstanding[] = [{ id: "d1", date: "2031-03-01", amount: 80_000, supersededBy: null }];
    const whole = [
      { date: "2031-01-05", amount: 100_000 },
      { date: "2031-02-05", amount: -20_000 },
    ];
    expect(outstandingAt(declared, whole, "2031-01-31")).toEqual({ amount: 100_000, basis: "movements", from: null, after: 1 });
  });

  it("REAL-006 — repayments without any origin are an incomplete history: unknown, neither negative nor zero", () => {
    expect(outstandingAt([], [{ date: "2031-03-10", amount: -31_000 }], "2031-05-31")).toEqual({ amount: null, basis: "unknown", from: null, after: 0, incomplete: { firstDeclared: null } });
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

describe("REAL-012 — an instalment plan known only by its last documented instalments", () => {
  it("the statements give the contractual count and which instalments they show; the others are not invented", () => {
    // only instalment 12 of 12 appears in an imported statement
    expect(installmentEvidence([{ k: 12, n: 12 }], 1)).toEqual({ planned: 12, documented: [12], partial: true });
    // a plan whose every instalment is recorded is not partial, whatever the statements show of it
    expect(installmentEvidence([{ k: 2, n: 3 }, { k: 3, n: 3 }], 3)).toEqual({ planned: 3, documented: [2, 3], partial: false });
    // no statement line names an instalment: nothing is known beyond the recorded schedule
    expect(installmentEvidence([{ k: null, n: null }], 4)).toBeNull();
    expect(installmentEvidence([], 4)).toBeNull();
  });
});

/**
 * D-044 — confirmed payments attached to a loan whose split is unknown: nothing of them leaves the outstanding, the
 * figure says it is an upper bound by at most their amount, and a declaration contains everything paid before it.
 */
describe("outstanding with payments whose split is unknown", () => {
  const declared = [{ id: "d1", date: "2031-04-30", amount: 4_300_000, supersededBy: null }];
  const payments = [
    { date: "2031-04-10", amount: 130_000 },
    { date: "2031-05-10", amount: 130_000 },
    { date: "2031-06-10", amount: 130_000 },
  ];

  it("after a declaration: the declared figure, flagged with the payments made since — never reduced by them", () => {
    expect(outstandingAt(declared, [], "2031-05-31", payments)).toEqual({ amount: 4_300_000, basis: "declared", from: { date: "2031-04-30", amount: 4_300_000 }, after: 0, unallocated: { count: 1, amount: 130_000 } });
    expect(outstandingAt(declared, [], "2031-06-30", payments).unallocated).toEqual({ count: 2, amount: 260_000 });
  });

  it("a payment made on or before the declaration is contained in it; a known repayment still counts, once", () => {
    expect(outstandingAt(declared, [], "2031-04-30", payments).unallocated).toBeUndefined();
    const known = [{ date: "2031-05-20", amount: -50_000 }];
    expect(outstandingAt(declared, known, "2031-05-31", payments)).toMatchObject({ amount: 4_250_000, after: 1, unallocated: { count: 1, amount: 130_000 } });
  });

  it("before any declaration the outstanding stays unknown: an unsplit payment never makes a figure", () => {
    expect(outstandingAt(declared, [], "2031-04-15", payments)).toMatchObject({ amount: null, basis: "unknown" });
    expect(outstandingAt(declared, [], "2031-04-15", payments).unallocated).toBeUndefined();
  });
});
