import { describe, expect, it } from "vitest";

import { type ClosingInput, type EnvelopeClosingRow, closeEnvelopes, closingDrift, envelopeMonth, sameClosing } from "@/domain/envelopes";

const ver = (over: Partial<ClosingInput["envelopes"][number]["version"]> = {}) => ({
  effectiveMonth: "2026-01",
  allocation: 120000,
  surplus: "savings" as const,
  deficit: "record_only" as const,
  ...over,
});
const env = (id: string, spent: number, over: Partial<ClosingInput["envelopes"][number]> = {}): ClosingInput["envelopes"][number] => ({ id, position: 0, version: ver(), carriedIn: 0, spent, ...over });

describe("envelope month", () => {
  it("available = allocation + carried in; the remainder can be negative (overspending shown, never savings)", () => {
    expect(envelopeMonth(ver(), 12000, 100000)).toEqual({ allocation: 120000, carriedIn: 12000, available: 132000, spent: 100000, rest: 32000 });
    expect(envelopeMonth(ver(), -5000, 130000).rest).toBe(-15000);
  });
});

describe("closing policies (virtual allocations only)", () => {
  it("surplus: savings (default) / carry_over / reset", () => {
    const r = closeEnvelopes({
      month: "2026-10",
      savingsAvailable: 0,
      resolutions: {},
      envelopes: [env("a", 100000), env("b", 30000, { version: ver({ allocation: 40000, surplus: "carry_over" }) }), env("c", 10000, { version: ver({ allocation: 30000, surplus: "reset" }) })],
    });
    expect(r.rows.map((x) => [x.envelopeId, x.rest, x.toSavings, x.carryOut, x.released])).toEqual([
      ["a", 20000, 20000, 0, 0],
      ["b", 10000, 0, 10000, 0],
      ["c", 20000, 0, 0, 20000],
    ]);
    expect(r).toMatchObject({ savingsDelta: 20000, needsResolution: [] });
  });

  it("deficit: record_only (default) changes nothing; carry_deficit lowers next month; deduct_from_savings takes allocated savings", () => {
    const r = closeEnvelopes({
      month: "2026-10",
      savingsAvailable: 50000,
      resolutions: {},
      envelopes: [
        env("a", 130000),
        env("b", 50000, { version: ver({ allocation: 40000, deficit: "carry_deficit" }) }),
        env("c", 45000, { version: ver({ allocation: 30000, deficit: "deduct_from_savings" }) }),
      ],
    });
    expect(r.rows.map((x) => [x.envelopeId, x.overspent, x.carryOut, x.deducted, x.toSavings])).toEqual([
      ["a", 10000, 0, 0, 0],
      ["b", 10000, -10000, 0, 0],
      ["c", 15000, 0, 15000, 0],
    ]);
    expect(r.savingsDelta).toBe(-15000);
  });

  it("this month's surpluses are added before deficits are deducted, in envelope order", () => {
    const r = closeEnvelopes({
      month: "2026-10",
      savingsAvailable: 0,
      resolutions: {},
      envelopes: [env("save", 100000, { position: 1 }), env("short", 40000, { position: 2, version: ver({ allocation: 30000, deficit: "deduct_from_savings" }) })],
    });
    expect(r.rows.find((x) => x.envelopeId === "short")!.deducted).toBe(10000);
    expect(r.savingsDelta).toBe(10000);
  });

  it("savings never go negative: an uncovered deduction needs an explicit resolution", () => {
    const input: ClosingInput = { month: "2026-10", savingsAvailable: 4000, resolutions: {}, envelopes: [env("c", 40000, { version: ver({ allocation: 30000, deficit: "deduct_from_savings" }) })] };
    const r = closeEnvelopes(input);
    expect(r.needsResolution).toEqual([{ envelopeId: "c", deficit: 10000, available: 4000 }]);
    expect(r.rows[0]!.deducted).toBe(0);
    const partial = closeEnvelopes({ ...input, resolutions: { c: "deduct_available" } });
    expect(partial.rows[0]).toMatchObject({ deducted: 4000, recorded: 6000, resolution: "deduct_available" });
    expect(partial.savingsDelta).toBe(-4000);
    expect(closeEnvelopes({ ...input, resolutions: { c: "carry_deficit" } }).rows[0]).toMatchObject({ deducted: 0, carryOut: -10000 });
    expect(closeEnvelopes({ ...input, resolutions: { c: "record_only" } }).rows[0]).toMatchObject({ deducted: 0, carryOut: 0, recorded: 10000 });
  });

  it("deterministic: same inputs give the same rows, whatever the order given", () => {
    const envelopes = [env("b", 10000, { position: 2 }), env("a", 10000, { position: 1 })];
    const r1 = closeEnvelopes({ month: "2026-10", savingsAvailable: 0, resolutions: {}, envelopes });
    const r2 = closeEnvelopes({ month: "2026-10", savingsAvailable: 0, resolutions: {}, envelopes: [...envelopes].reverse() });
    expect(r1).toEqual(r2);
    expect(r1.rows.map((x) => x.envelopeId)).toEqual(["a", "b"]);
  });
});

describe("re-closing and corrections (idempotent)", () => {
  const first = closeEnvelopes({ month: "2026-10", savingsAvailable: 0, resolutions: {}, envelopes: [env("a", 70000)] }).rows;

  it("closing twice with the same data changes nothing", () => {
    const again = closeEnvelopes({ month: "2026-10", savingsAvailable: 0, resolutions: {}, envelopes: [env("a", 70000)] }).rows;
    expect(sameClosing(first, again)).toBe(true);
  });

  it("a corrected closing replaces the allocation: 500 then 450 makes 450, never 950", () => {
    const corrected = closeEnvelopes({ month: "2026-10", savingsAvailable: 0, resolutions: {}, envelopes: [env("a", 75000)] }).rows;
    expect(first[0]!.toSavings).toBe(50000);
    expect(corrected[0]!.toSavings).toBe(45000);
    expect(sameClosing(first, corrected)).toBe(false);
  });

  it("a later closing whose carried-in amount, allocation, spending or policies no longer match is to revalidate", () => {
    const stored: EnvelopeClosingRow[] = closeEnvelopes({
      month: "2026-11",
      savingsAvailable: 0,
      resolutions: {},
      envelopes: [env("a", 100000, { carriedIn: 5000, version: ver({ surplus: "carry_over" }) })],
    }).rows;
    expect(closingDrift(stored, [{ envelopeId: "a", carriedIn: 5000, allocation: 120000, spent: 100000, surplus: "carry_over", deficit: "record_only" }])).toEqual([]);
    expect(closingDrift(stored, [{ envelopeId: "a", carriedIn: 0, allocation: 120000, spent: 100000, surplus: "carry_over", deficit: "record_only" }])).toEqual([{ envelopeId: "a", fields: ["carriedIn"] }]);
    expect(closingDrift(stored, [])).toEqual([{ envelopeId: "a", fields: ["removed"] }]);
  });
});
