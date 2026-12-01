/**
 * Largest-remainder allocation (DECISIONS C-02, spec §10.3). Client-safe, pure.
 *
 * Splits an integer `total` (agorot, any sign) across non-negative integer
 * `weights` so that every share is the floor or the ceiling of its exact
 * proportional share and the shares sum to `total` exactly. Residual agorot
 * go to the largest fractional remainders; ties go to the lowest index
 * (stable, deterministic). A negative total is allocated as its absolute
 * value and negated, so the rule is symmetric.
 */

export class AllocationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AllocationError";
  }
}

export function largestRemainder(total: number, weights: readonly number[]): number[] {
  if (!Number.isSafeInteger(total)) throw new AllocationError("total must be a safe integer");
  if (weights.length === 0) throw new AllocationError("nothing to allocate to");
  for (const w of weights) {
    if (!Number.isSafeInteger(w) || w < 0) {
      throw new AllocationError("weights must be non-negative safe integers");
    }
  }
  if (total === 0) return weights.map(() => 0);

  const W = weights.reduce((a, w) => a + BigInt(w), 0n);
  if (W === 0n) throw new AllocationError("all weights are zero");

  const negative = total < 0;
  const T = BigInt(negative ? -total : total);

  const floors: bigint[] = [];
  const remainders: { index: number; rem: bigint }[] = [];
  let allocated = 0n;
  weights.forEach((w, index) => {
    const num = T * BigInt(w);
    const q = num / W;
    floors.push(q);
    allocated += q;
    remainders.push({ index, rem: num % W });
  });

  let residual = T - allocated; // 0 ≤ residual < number of non-zero weights
  remainders.sort((a, b) => (a.rem === b.rem ? a.index - b.index : a.rem > b.rem ? -1 : 1));
  for (const { index, rem } of remainders) {
    if (residual === 0n) break;
    if (rem === 0n) break; // exact shares never receive a residual
    floors[index] = floors[index]! + 1n;
    residual -= 1n;
  }

  return floors.map((f) => {
    const n = Number(f);
    return negative ? (n === 0 ? 0 : -n) : n;
  });
}
