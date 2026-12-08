import { describe, expect, it } from "vitest";

import { type HistoryChange, type HistoryValue, presentChanges } from "@/domain/history";

const leaves = (cs: HistoryChange[]) => Object.fromEntries(cs.map((c) => [c.path.join("/"), [c.before, c.after]]));
/** Every number that reaches the screen, with its kind — nothing numeric may escape typing. */
function numbers(cs: HistoryChange[]): HistoryValue[] {
  return cs.flatMap((c) => [c.before, c.after]).filter((v): v is Exclude<HistoryValue, null> => v !== null && typeof v.v === "number");
}

describe("modification history: typed, privacy-safe changes (FW-18, QA11-01/10/11)", () => {
  it("lists only what changed; money typed as money; identifiers and stamps go to the technical part", () => {
    const p = presentChanges({ id: "x", amount: 15000, date: "2026-11-01", note: "a", revision: 1, updatedAt: "2026-11-01T10:00:00.000Z" }, { id: "x", amount: 17000, date: "2026-11-01", note: "b", revision: 2, updatedAt: "2026-11-02T10:00:00.000Z" });
    expect(leaves(p.changes)).toEqual({ amount: [{ k: "money", v: 15000 }, { k: "money", v: 17000 }], note: [{ k: "text", v: "a" }, { k: "text", v: "b" }] });
    expect(p.technical.map((c) => c.path.join("/"))).toEqual(["revision", "updatedAt"]);
  });

  it("deeply nested amounts (allocations, settlements, versions, maps keyed by id) are money at any depth", () => {
    const before = { transaction: { amount: 15000 }, allocations: [{ categoryId: "c1", amount: 15000 }], settlements: [{ amount: 15000, date: "2026-11-10" }], deep: { a: { b: { c: { budgets: { "4835292c-d514-4455-840b-0ff3d192585a": { amount: 15000 } } } } } } };
    const after = { transaction: { amount: 15100 }, allocations: [{ categoryId: "c1", amount: 15100 }], settlements: [{ amount: 15100, date: "2026-11-10" }], deep: { a: { b: { c: { budgets: { "4835292c-d514-4455-840b-0ff3d192585a": { amount: 15100 } } } } } } };
    const p = presentChanges(before, after);
    expect(p.changes.map((c) => c.path.join("/"))).toEqual(["transaction/amount", "allocations/#1/amount", "settlements/#1/amount", "deep/a/b/c/budgets/@585a/amount"]);
    for (const n of numbers([...p.changes, ...p.technical])) expect(n!.k).toBe("money");
    // no value is ever a JSON blob: nothing can carry raw figures past the masking
    for (const c of [...p.changes, ...p.technical]) for (const v of [c.before, c.after]) if (v && v.k === "text") expect(v.v).not.toMatch(/[{}[\]]/);
  });

  it("amounts not named like money (principal, discount, totals, budgets of a merge) and numeric strings are still money", () => {
    const p = presentChanges(null, { initialPrincipal: 500000, globalDiscount: 300, monthlyPayment: "12000", budgeted: { before: 58000, after: 50000 }, cashRounding: -3, minSaving: 500 });
    const kinds = Object.fromEntries(p.changes.map((c) => [c.path.join("/"), c.after && c.after.k]));
    expect(kinds).toEqual({ initialPrincipal: "money", globalDiscount: "money", monthlyPayment: "money", "budgeted/before": "money", "budgeted/after": "money", cashRounding: "money", minSaving: "money" });
  });

  it("an unknown number is never shown plainly when privacy is on (figure); counts and quantities are strict-masked kinds", () => {
    const p = presentChanges(null, { weird: 1234, rows: 13, quantityMilli: 1500, position: 3, debitDay: 10 });
    const kinds = Object.fromEntries([...p.changes, ...p.technical].map((c) => [c.path.join("/"), c.after && c.after.k]));
    expect(kinds).toEqual({ weird: "figure", rows: "count", quantityMilli: "qty", position: "plain", debitDay: "plain" });
  });

  it("the merge-preview fingerprint and secrets are never presented, not even as technical detail (QA11-10)", () => {
    const p = presentChanges(null, { token: "0123456789abcdef0123456789abcdef", tokenHash: "x", idempotencyKey: "verify:abc", ownerId: "user_1", name: "Alpha" });
    expect([...p.changes, ...p.technical].map((c) => c.path.join("/"))).toEqual(["name"]);
    expect(JSON.stringify(p)).not.toContain("0123456789abcdef");
  });

  it("hashes are shortened; dates, months and timestamps typed; booleans typed; codes kept as codes", () => {
    const p = presentChanges(null, { sha256: "a".repeat(64), date: "2026-11-01", month: "2026-11", sentAt: "2026-11-01T10:00:00.000Z", liquid: true, kind: "expense" });
    const all = Object.fromEntries([...p.changes, ...p.technical].map((c) => [c.path.join("/"), c.after]));
    expect(all).toEqual({ sha256: { k: "hash", v: "aaaaaaaaaaaa" }, date: { k: "date", v: "2026-11-01" }, month: { k: "month", v: "2026-11" }, sentAt: { k: "time", v: "2026-11-01T10:00:00.000Z" }, liquid: { k: "bool", v: true }, kind: { k: "code", v: "expense" } });
  });

  it("a line repeating its parent's id (transactionId) is technical, not a business change", () => {
    const p = presentChanges(null, { allocations: [{ transactionId: "4835292c-d514-4455-840b-0ff3d192585a", amount: 100 }] });
    expect(p.changes.map((c) => c.path.join("/"))).toEqual(["allocations/#1/amount"]);
    expect(p.technical.map((c) => c.path.join("/"))).toEqual(["allocations/#1/transactionId"]);
  });

  it("identifier references are business changes (resolved to names when known), the record's own id is technical", () => {
    const names = new Map([["c1", "Courses"], ["c2", "Restaurants"]]);
    const p = presentChanges({ id: "t", categoryId: "c1" }, { id: "t", categoryId: "c2" }, { names });
    expect(p.changes).toEqual([{ path: ["categoryId"], before: { k: "ref", v: "Courses" }, after: { k: "ref", v: "Restaurants" } }]);
    const unknown = presentChanges(null, { merchantId: "4835292c-d514-4455-840b-0ff3d192585a" });
    expect(unknown.changes[0]!.after).toEqual({ k: "id", v: "…585a" });
  });

  it("lists of plain values are one readable value; long texts are cut; capped with the number left out", () => {
    const p = presentChanges({ kpis: ["a", "b"] }, { kpis: ["a", "b", "c"], note: "x".repeat(300) });
    expect(p.changes[0]).toEqual({ path: ["kpis"], before: { k: "text", v: "a, b" }, after: { k: "text", v: "a, b, c" } });
    expect((p.changes[1]!.after as { v: string }).v.length).toBeLessThanOrEqual(160);
    const many = Object.fromEntries(Array.from({ length: 90 }, (_, i) => [`f${i}`, `v${i}`]));
    const capped = presentChanges({}, many);
    expect(capped.changes).toHaveLength(60);
    expect(capped.omitted).toBe(30);
  });

  it("creation and deletion: one side empty", () => {
    expect(presentChanges(null, { amount: 500 }).changes[0]).toEqual({ path: ["amount"], before: null, after: { k: "money", v: 500 } });
    expect(presentChanges({ amount: 500 }, null).changes[0]).toEqual({ path: ["amount"], before: { k: "money", v: 500 }, after: null });
  });
});

describe("amount-like raw text (statement cells, QA11-01)", () => {
  it("amounts with separators, signs or currency are recognised; dates and words are not", async () => {
    const { looksLikeAmount } = await import("@/domain/format");
    for (const s of ["150", "1,234.50", "1 234,50", "-19.00", "₪ 300", "300 ₪", "(12.5)", "15000"]) expect(looksLikeAmount(s), s).toBe(true);
    for (const s of ["12/11/2026", "2026-11-12", "Shufersal", "", "QA11 Analyse", "Visa 1234 debit"]) expect(looksLikeAmount(s), s).toBe(false);
  });
});
