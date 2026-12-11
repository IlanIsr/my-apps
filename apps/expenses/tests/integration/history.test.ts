import { beforeAll, describe, expect, it } from "vitest";

import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry, updateEntry } from "@/server/entry";
import { historyList } from "@/server/history";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});
const today = "2026-12-06";

describe("modification history (FW-18 / SET-19)", () => {
  it("owner's entries newest first, filters, before → after with money marked, pagination; another owner sees nothing", async () => {
    const ctx: Ctx = { ownerId: newOwner("h"), origin: "user" };
    await ensureDefaultCategories(db, ctx);
    const g = (await activeCategories(db, ctx)).find((c) => c.defaultKey === "groceries")!.id;
    const t = await createEntry(db, ctx, { draft: { ...emptyDraft("expense", today, "cash"), amount: "150", date: "2026-11-01", categoryId: g } as EntryDraft, merchantName: null }, today);
    const id = t.transaction.transaction.id;
    await updateEntry(db, { ...ctx, reason: "achat corrigé" }, id, t.transaction.transaction.revision, { draft: { ...emptyDraft("expense", today, "cash"), amount: "170", date: "2026-11-01", categoryId: g } as EntryDraft, merchantName: null }, today);
    const all = await historyList(db, ctx, {});
    expect(all.rows.length).toBeGreaterThanOrEqual(2);
    expect(all.rows[0]!.at >= all.rows[1]!.at).toBe(true);
    const tx = await historyList(db, ctx, { entity: "transaction" });
    const upd = tx.rows.find((r) => r.action === "update")!;
    expect(upd.months).toContain("2026-11");
    expect(upd.reason).toBe("achat corrigé");
    // QA11-01: the amounts of the operation, of its category lines and of its debits are all typed money — none is a raw JSON text
    const money = upd.changes.filter((c) => c.before?.k === "money" && c.before.v === 15000 && c.after?.k === "money" && c.after.v === 17000).map((c) => c.path.join("/"));
    expect(money).toEqual(expect.arrayContaining(["transaction/amount", "allocations/#1/amount", "settlements/#1/amount"]));
    for (const c of [...upd.changes, ...upd.technical]) for (const v of [c.before, c.after]) if (v && (v.k === "text" || v.k === "code")) expect(v.v).not.toMatch(/15000|17000|150|170/);
    // the category reference is resolved to its name
    expect(JSON.stringify(upd)).not.toContain('"categoryId"');
    expect((await historyList(db, ctx, { month: "2026-10" })).rows.filter((r) => r.entity === "transaction")).toEqual([]);
    expect((await historyList(db, ctx, { origin: "import" })).rows).toEqual([]);
    const p1 = await historyList(db, ctx, { limit: 1 });
    expect(p1.next).not.toBeNull();
    const p2 = await historyList(db, ctx, { limit: 1, cursor: p1.next! });
    expect(p2.rows[0]!.id).toBeLessThan(p1.rows[0]!.id);
    expect(all.entities).toContain("transaction");
    const other: Ctx = { ownerId: newOwner("h2"), origin: "user" };
    expect((await historyList(db, other, {})).rows).toEqual([]);
    await expect(historyList(db, ctx, { entity: "x;drop" })).rejects.toThrow();
  });
});
