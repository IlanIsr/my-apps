/**
 * Phase 13 (R4) — the recovery export of post-cutover writes: two exports of a frozen, drained candidate are compared
 * on their business content (volatile metadata excluded, deterministic order); a difference names the record.
 * Completeness is judged against the digests taken before reopening. Synthetic records.
 */
import { describe, expect, it } from "vitest";

import { buildExport, changedTables, compareExports, exportVerdict } from "@/scripts/cutover/changes-rules.mjs";

const before = { "fin.transactions": { count: 2, digest: "aa" }, "fin.transaction_allocations": { count: 2, digest: "bb" }, "fin.audit_log": { count: 5, digest: "cc" }, "fin.categories": { count: 3, digest: "dd" } };
const now = { ...before, "fin.transactions": { count: 2, digest: "a2" }, "fin.transaction_allocations": { count: 1, digest: "b2" }, "fin.audit_log": { count: 8, digest: "c2" } };
const audit = [
  { id: 6, at: "2031-01-01T10:00:00Z", entity: "transaction", entity_id: "t3", action: "create", before: null, after: { amount: 100 } },
  { id: 7, at: "2031-01-01T10:01:00Z", entity: "transaction", entity_id: "t1", action: "update", before: { amount: 50 }, after: { amount: 60 } },
  { id: 8, at: "2031-01-01T10:02:00Z", entity: "transaction", entity_id: "t2", action: "delete", before: { amount: 70 }, after: null },
];
const rows = {
  "fin.transactions": [{ id: "t1", amount: 60 }, { id: "t3", amount: 100 }],
  "fin.transaction_allocations": [{ id: "a3", transaction_id: "t3", amount: 100 }],
  "fin.audit_log": audit,
};
const make = (over: Record<string, unknown> = {}) =>
  buildExport({ endpoint: "ep-synthetic", since: "2031-01-01T09:00:00Z", exportedAt: "2031-01-01T11:00:00.000Z", baseline: before, digests: now, audit, transactions: [{ id: "t3", amount: 100 }], rows, ...over });

describe("R4 — the recovery export", () => {
  it("has the format the script writes: metadata, the digests before / now, the audit, the operations created, every changed table's rows", () => {
    const e = make();
    expect(Object.keys(e).sort()).toEqual(["audit", "changedTables", "digests", "endpoint", "exportedAt", "format", "since", "transactions"]);
    expect(e.format).toBe("expenses-recovery-export/1");
    expect(Object.keys(e.changedTables)).toEqual(["fin.audit_log", "fin.transaction_allocations", "fin.transactions"]);
    expect(Object.keys(e.digests)).toEqual(["before", "now"]);
  });

  it("different exportedAt, same business content: identical", () => {
    expect(compareExports(make(), make({ exportedAt: "2031-01-01T11:05:00.000Z" }))).toEqual({ same: true, differences: [] });
  });

  it("the same records in another order: identical", () => {
    const shuffled = make({ audit: [...audit].reverse(), rows: { ...rows, "fin.transactions": [...rows["fin.transactions"]].reverse() } });
    expect(compareExports(make(), shuffled).same).toBe(true);
  });

  it("an added, a changed and a missing record are each named", () => {
    const other = make({
      audit: [...audit, { id: 9, at: "2031-01-01T10:03:00Z", entity: "transaction", entity_id: "t4", action: "create", before: null, after: {} }],
      rows: { ...rows, "fin.transactions": [{ id: "t1", amount: 61 }], "fin.transaction_allocations": [] },
    });
    const r = compareExports(make(), other);
    expect(r.same).toBe(false);
    expect(r.differences).toEqual(
      expect.arrayContaining([
        { section: "audit", kind: "added", key: "9" },
        { section: "rows:fin.transactions", kind: "changed", key: "t1" },
        { section: "rows:fin.transactions", kind: "missing", key: "t3" },
        { section: "rows:fin.transaction_allocations", kind: "missing", key: "a3" },
      ]),
    );
  });

  it("a write that landed between the two exports changes the digests: not identical", () => {
    expect(compareExports(make(), make({ digests: { ...now, "fin.transactions": { count: 3, digest: "a3" } } })).same).toBe(false);
  });

  it("the changed tables are those whose count or digest moved since the digests taken before reopening", () => {
    expect(changedTables(before, now)).toEqual(["fin.audit_log", "fin.transaction_allocations", "fin.transactions"]);
    expect(changedTables(before, { ...before, "fin.new_table": { count: 1, digest: "x" } })).toEqual(["fin.new_table"]);
  });

  it("completeness: updates and deletions appear in the audit with their before / after, every changed table is exported in full", () => {
    const v = exportVerdict(make());
    expect(v.ok).toBe(true);
    expect(v.counts).toEqual({ create: 1, update: 1, delete: 1 });
  });

  it("incomplete: a changed table without its rows, or data changed with no audit entry, fails", () => {
    expect(exportVerdict(make({ rows: { ...rows, "fin.transactions": undefined } })).ok).toBe(false);
    expect(exportVerdict(make({ audit: [], rows: { ...rows, "fin.audit_log": [] } })).ok).toBe(false);
  });
});
