import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  MoneyError,
  assertAgorot,
  cashRound,
  mulDiv,
  parseShekels,
  sumAgorot,
  toShekelsString,
} from "@/domain/money";

describe("assertAgorot", () => {
  it("accepts safe integers, including negatives and zero", () => {
    expect(assertAgorot(0)).toBe(0);
    expect(assertAgorot(-1250)).toBe(-1250);
    expect(assertAgorot(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("rejects fractions, NaN, infinities and unsafe integers", () => {
    for (const bad of [0.5, Number.NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => assertAgorot(bad)).toThrow(MoneyError);
    }
  });
});

describe("sumAgorot", () => {
  it("sums exactly", () => {
    expect(sumAgorot([1999, 1, -500])).toBe(1500);
    expect(sumAgorot([])).toBe(0);
  });

  it("throws on overflow instead of losing precision", () => {
    expect(() => sumAgorot([Number.MAX_SAFE_INTEGER, 1])).toThrow(MoneyError);
  });
});

describe("mulDiv (amount × num / den, rounded half away from zero)", () => {
  it("computes a line total from a milli-quantity and a unit price", () => {
    // 1.235 kg × 9.90 ₪ = 12.2265 ₪ → 1223 agorot
    expect(mulDiv(990, 1235, 1000)).toBe(1223);
  });

  it("rounds half away from zero for both signs", () => {
    expect(mulDiv(5, 1, 10)).toBe(1); // 0.5 → 1
    expect(mulDiv(-5, 1, 10)).toBe(-1); // -0.5 → -1
    expect(mulDiv(4, 1, 10)).toBe(0);
    expect(mulDiv(-4, 1, 10)).toBe(0);
  });

  it("keeps precision on large intermediates", () => {
    // 90 071 992 547 409.91 ₪ × 3 / 3 would overflow a float intermediate.
    expect(mulDiv(9_007_199_254_740_991, 3, 3)).toBe(9_007_199_254_740_991);
  });

  it("rejects a zero denominator", () => {
    expect(() => mulDiv(100, 1, 0)).toThrow(MoneyError);
  });
});

describe("cashRound (nearest 10 agorot, half away from zero)", () => {
  it.each([
    [1234, 1230],
    [1235, 1240],
    [1239, 1240],
    [1230, 1230],
    [5, 10],
    [4, 0],
    [-1235, -1240],
    [0, 0],
  ])("%i → %i", (input, expected) => {
    expect(cashRound(input)).toBe(expected);
  });

  it("matches the legacy rule (Math.round(sum / 10) * 10) for every non-negative amount", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000_000 }), (n) => {
        expect(cashRound(n)).toBe(Math.round(n / 10) * 10);
      }),
    );
  });

  it("is always within 5 agorot of the input", () => {
    fc.assert(
      fc.property(fc.integer({ min: -1e12, max: 1e12 }), (n) => {
        expect(Math.abs(cashRound(n) - n)).toBeLessThanOrEqual(5);
        expect(cashRound(n) % 10 === 0).toBe(true);
      }),
    );
  });
});

describe("parseShekels / toShekelsString", () => {
  it.each([
    ["12", 1200],
    ["12,5", 1250],
    ["12.50", 1250],
    ["1 234,90", 123490],
    ["1,234.90", 123490],
    ["-3,20", -320],
    ["0,05", 5],
    ["₪ 45", 4500],
  ])("parses %s", (input, expected) => {
    expect(parseShekels(input)).toBe(expected);
  });

  it.each(["", "abc", "1,234,5", "12.345", "--1"])("rejects %s", (input) => {
    expect(parseShekels(input)).toBeNull();
  });

  it("round-trips through a canonical string", () => {
    fc.assert(
      fc.property(fc.integer({ min: -1e12, max: 1e12 }), (n) => {
        expect(parseShekels(toShekelsString(n))).toBe(n);
      }),
    );
  });

  it("writes a canonical dot-decimal string", () => {
    expect(toShekelsString(123490)).toBe("1234.90");
    expect(toShekelsString(-5)).toBe("-0.05");
    expect(toShekelsString(0)).toBe("0.00");
  });
});

describe("MoneySum / subAgorot", () => {
  it("accumulates exactly and guards the conversion", async () => {
    const { MoneySum, subAgorot } = await import("@/domain/money");
    expect(new MoneySum().add(10).add(-3).sub(2).value()).toBe(5);
    expect(() => new MoneySum().add(Number.MAX_SAFE_INTEGER).add(1).value()).toThrow(MoneyError);
    expect(() => new MoneySum().add(0.5)).toThrow(MoneyError);
    expect(subAgorot(10, 25)).toBe(-15);
    expect(() => subAgorot(Number.MIN_SAFE_INTEGER, 1)).toThrow(MoneyError);
  });
});
