import { describe, expect, it } from "vitest";

import { changesOf } from "@/domain/history";

describe("modification history: field changes (FW-18)", () => {
  it("lists only what changed, money marked, identifiers hidden", () => {
    const c = changesOf({ id: "x", amount: 15000, date: "2026-11-01", note: "a", revision: 1 }, { id: "x", amount: 17000, date: "2026-11-01", note: "b", revision: 2 });
    expect(c).toEqual([
      { field: "amount", before: 15000, after: 17000, money: true },
      { field: "note", before: "a", after: "b", money: false },
    ]);
  });
  it("creation and deletion: one side empty; nested values summarised; capped", () => {
    expect(changesOf(null, { amount: 500, name: "Compte" })).toEqual([
      { field: "amount", before: null, after: 500, money: true },
      { field: "name", before: null, after: "Compte", money: false },
    ]);
    expect(changesOf({ items: [{ a: 1 }] }, null)[0]).toEqual({ field: "items", before: '[{"a":1}]', after: null, money: false });
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}`, i]));
    expect(changesOf({}, many, 12)).toHaveLength(12);
  });
  it("a money-like name holding text is not shown as an amount", () => {
    expect(changesOf({ amountKind: "fixed" }, { amountKind: "variable" })[0]!.money).toBe(false);
  });
  it("nested views (transaction snapshots) are compared field by field", () => {
    const c = changesOf({ transaction: { id: "t", amount: 15000, note: null }, allocations: [{ amount: 15000 }] }, { transaction: { id: "t", amount: 17000, note: null }, allocations: [{ amount: 17000 }] });
    expect(c[0]).toEqual({ field: "transaction.amount", before: 15000, after: 17000, money: true });
    expect(c[1]!.field).toBe("allocations");
  });
});
