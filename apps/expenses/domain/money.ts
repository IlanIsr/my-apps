/**
 * Money primitives. Client-safe, pure.
 *
 * Conventions (docs/v1/DECISIONS.md T-002):
 * - an amount is an integer number of **agorot** (1 ₪ = 100 agorot), positive
 *   or negative, always a safe integer;
 * - quantities are integer milli-units (1 kg = 1000);
 * - every multiplication / division goes through `mulDiv`, which computes in
 *   BigInt and rounds once, half away from zero.
 */

/** An integer number of agorot. */
export type Agorot = number;

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

/** Returns `n` if it is a safe integer, throws otherwise. */
export function assertAgorot(n: number): Agorot {
  if (!Number.isSafeInteger(n)) throw new MoneyError(`not a safe integer amount: ${n}`);
  return n;
}

/** Guarded BigInt → agorot conversion (throws on overflow, never returns -0). */
export function bigToAgorot(b: bigint): Agorot {
  return fromBig(b);
}

/**
 * Exact running total. Use it for every monetary aggregation instead of
 * `number` arithmetic: it accumulates in BigInt and converts once, guarded.
 */
export class MoneySum {
  private total = 0n;
  add(amount: Agorot): this {
    this.total += BigInt(assertAgorot(amount));
    return this;
  }
  sub(amount: Agorot): this {
    this.total -= BigInt(assertAgorot(amount));
    return this;
  }
  value(): Agorot {
    return fromBig(this.total);
  }
}

/** Exact `a − b`. */
export function subAgorot(a: Agorot, b: Agorot): Agorot {
  return fromBig(BigInt(assertAgorot(a)) - BigInt(assertAgorot(b)));
}

function fromBig(b: bigint): Agorot {
  if (b > BigInt(Number.MAX_SAFE_INTEGER) || b < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new MoneyError("amount overflow");
  }
  const n = Number(b);
  return n === 0 ? 0 : n; // never -0
}

/** Exact sum; throws instead of silently losing precision. */
export function sumAgorot(amounts: readonly Agorot[]): Agorot {
  let total = 0n;
  for (const a of amounts) total += BigInt(assertAgorot(a));
  return fromBig(total);
}

/** Integer division of BigInts rounded half away from zero. */
export function divRoundHalfAway(num: bigint, den: bigint): bigint {
  if (den === 0n) throw new MoneyError("division by zero");
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  const negative = num < 0n;
  const abs = negative ? -num : num;
  const q = (abs * 2n + den) / (den * 2n);
  return negative ? -q : q;
}

/**
 * `amount × num / den`, computed exactly and rounded once, half away from zero.
 * `num` and `den` are integers (e.g. a milli-quantity and 1000).
 */
export function mulDiv(amount: number, num: number, den: number): Agorot {
  if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(num) || !Number.isSafeInteger(den)) {
    throw new MoneyError("mulDiv takes integers");
  }
  if (den === 0) throw new MoneyError("division by zero");
  return fromBig(divRoundHalfAway(BigInt(amount) * BigInt(num), BigInt(den)));
}

/**
 * Cash rounding: Israeli coins stop at 10 agorot, so a cash payment is the
 * total rounded to the nearest 10 agorot, half away from zero. For
 * non-negative amounts this is exactly the legacy `Math.round(sum / 10) * 10`.
 */
export function cashRound(amount: Agorot): Agorot {
  return fromBig(divRoundHalfAway(BigInt(assertAgorot(amount)), 10n) * 10n);
}

const STRIP = /[\s\u00a0\u202f\u20aa]|ILS|NIS/gi;

/**
 * Parses a user-typed shekel amount ("12,5", "1 234,90", "1,234.90", "-3,20").
 * Returns null when the text is not an unambiguous amount with at most two
 * decimals. A single separator followed by exactly three digits ("12.345") is
 * ambiguous (decimal or thousands?) and is rejected.
 */
export function parseShekels(input: string): Agorot | null {
  let s = input.replace(STRIP, "").replace(/[−‒–]/g, "-");
  if (!s) return null;
  let sign = 1;
  if (s.startsWith("-")) {
    sign = -1;
    s = s.slice(1);
  }
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;

  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  let intPart: string;
  let decPart = "";
  if (lastDot >= 0 && lastComma >= 0) {
    const decSep = lastDot > lastComma ? "." : ",";
    const thouSep = decSep === "." ? "," : ".";
    const idx = s.lastIndexOf(decSep);
    intPart = s.slice(0, idx);
    decPart = s.slice(idx + 1);
    if (intPart.includes(decSep)) return null;
    if (!validGroups(intPart, thouSep)) return null;
    intPart = intPart.split(thouSep).join("");
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? "." : ",";
    const parts = s.split(sep);
    if (parts.length === 2) {
      const [a, b] = parts as [string, string];
      if (b.length === 3) return null; // ambiguous
      if (b.length === 0 || b.length > 2) return null;
      intPart = a;
      decPart = b;
    } else {
      // several separators of one kind: only valid as thousands groups
      if (!validGroups(s, sep)) return null;
      intPart = parts.join("");
    }
  } else {
    intPart = s;
  }
  if (!/^\d*$/.test(intPart) || !/^\d{0,2}$/.test(decPart)) return null;
  if (intPart === "" && decPart === "") return null;
  const cents = BigInt(intPart || "0") * 100n + BigInt((decPart + "00").slice(0, 2));
  try {
    return fromBig(cents * BigInt(sign));
  } catch {
    return null;
  }
}

function validGroups(s: string, sep: string): boolean {
  const groups = s.split(sep);
  if (groups.length === 1) return /^\d+$/.test(s);
  return (
    /^\d{1,3}$/.test(groups[0] ?? "") && groups.slice(1).every((g) => /^\d{3}$/.test(g))
  );
}

/** Canonical machine string: "-1234.05". Used by exports and the CLI. */
export function toShekelsString(amount: Agorot): string {
  const b = BigInt(assertAgorot(amount));
  const neg = b < 0n;
  const abs = neg ? -b : b;
  const s = `${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
  return neg ? `-${s}` : s;
}
