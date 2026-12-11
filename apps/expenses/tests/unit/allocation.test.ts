import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { AllocationError, largestRemainder } from "@/domain/allocation";

describe("largestRemainder", () => {
  it("splits proportionally with exact agorot", () => {
    // 540 ₪ receipt with a 10 ₪ discount spread over 350/70/80/40
    expect(largestRemainder(-1000, [35000, 7000, 8000, 4000])).toEqual([-648, -130, -148, -74]);
  });

  it("equal weights: residual agorot go to the earliest items (stable tie-break)", () => {
    expect(largestRemainder(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(largestRemainder(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
    expect(largestRemainder(2, [5, 5, 5])).toEqual([1, 1, 0]);
  });

  it("different weights: largest fractional remainder first", () => {
    // exact shares: 3.3, 3.3, 3.4 → floors 3,3,3, one residual → index 2
    expect(largestRemainder(10, [33, 33, 34])).toEqual([3, 3, 4]);
  });

  it("zero-weight items receive nothing", () => {
    expect(largestRemainder(999, [0, 1, 0, 2])).toEqual([0, 333, 0, 666]);
  });

  it("zero total gives zeros", () => {
    expect(largestRemainder(0, [3, 4])).toEqual([0, 0]);
    expect(largestRemainder(0, [0, 0])).toEqual([0, 0]);
  });

  it("refuses an allocation it cannot make", () => {
    expect(() => largestRemainder(10, [])).toThrow(AllocationError);
    expect(() => largestRemainder(10, [0, 0])).toThrow(AllocationError);
    expect(() => largestRemainder(10, [3, -1])).toThrow(AllocationError);
    expect(() => largestRemainder(10.5, [1])).toThrow(AllocationError);
  });

  it("handles large amounts without precision loss", () => {
    const total = 9_000_000_000_000_001;
    const shares = largestRemainder(total, [1, 2]);
    expect(shares[0]! + shares[1]!).toBe(total);
  });

  const weightsArb = fc
    .array(fc.integer({ min: 0, max: 10_000_000 }), { minLength: 1, maxLength: 40 })
    .filter((w) => w.some((x) => x > 0));

  it("property: shares always sum exactly to the total", () => {
    fc.assert(
      fc.property(fc.integer({ min: -1e10, max: 1e10 }), weightsArb, (total, weights) => {
        const shares = largestRemainder(total, weights);
        expect(shares.reduce((a, b) => a + b, 0)).toBe(total);
      }),
    );
  });

  it("property: each share is the floor or ceiling of its exact share, zero weight → zero", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e10 }), weightsArb, (total, weights) => {
        const W = weights.reduce((a, b) => a + b, 0);
        const shares = largestRemainder(total, weights);
        shares.forEach((s, i) => {
          const exact = (total * weights[i]!) / W;
          expect(s).toBeGreaterThanOrEqual(Math.floor(exact) - 1e-6);
          expect(s).toBeLessThanOrEqual(Math.ceil(exact) + 1e-6);
          if (weights[i] === 0) expect(s).toBe(0);
        });
      }),
    );
  });

  it("property: deterministic and sign-symmetric", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e10 }), weightsArb, (total, weights) => {
        const a = largestRemainder(total, weights);
        expect(largestRemainder(total, weights)).toEqual(a);
        expect(largestRemainder(-total, weights)).toEqual(a.map((x) => (x === 0 ? 0 : -x)));
      }),
    );
  });
});
