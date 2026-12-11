/** Phase 11 — saved views of the product catalogue and the receipts list (SET-15, P7-04, CM-09). */
import { beforeAll, describe, expect, it } from "vitest";

import type { Ctx, FinDb } from "@/server/core";
import { createListView, deleteListView, duplicateListView, listListViews, renameListView } from "@/server/list-views";
import { listViews } from "@/server/views";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

describe("list views", () => {
  it("create, validate, rename, duplicate, delete per scope; unique names; owner isolation; register views unaffected", async () => {
    const ctx: Ctx = { ownerId: newOwner("lv"), origin: "user" };
    const p = await createListView(db, ctx, "products", "Frais", { q: "lait", aisle: "dairy" });
    expect(p).toMatchObject({ scope: "products", name: "Frais", config: { v: 1, q: "lait", aisle: "dairy" } });
    const r = await createListView(db, ctx, "receipts", "Brouillons", { status: "draft" });
    expect(r.config).toEqual({ v: 1, kind: "all", status: "draft" });
    // the same name in another scope is allowed, not twice in one scope
    await createListView(db, ctx, "receipts", "Frais", {});
    await expect(createListView(db, ctx, "products", "frais", {})).rejects.toMatchObject({ code: "conflict" });
    await expect(createListView(db, ctx, "receipts", "X", { status: "bogus" })).rejects.toMatchObject({ code: "invalid" });
    await expect(createListView(db, ctx, "products", "X", { q: "a", extra: 1 })).rejects.toMatchObject({ code: "invalid" });
    expect((await listListViews(db, ctx, "products")).map((v) => v.name)).toEqual(["Frais"]);
    await renameListView(db, ctx, p.id, "Laitages");
    const d = await duplicateListView(db, ctx, p.id, "copie");
    expect(d.name).toBe("Laitages (copie)");
    await deleteListView(db, ctx, p.id);
    expect((await listListViews(db, ctx, "products")).map((v) => v.name)).toEqual(["Laitages (copie)"]);
    expect(await listViews(db, ctx)).toEqual([]);
    const other: Ctx = { ownerId: newOwner("lv2"), origin: "user" };
    expect(await listListViews(db, other, "receipts")).toEqual([]);
    await expect(deleteListView(db, other, r.id)).rejects.toMatchObject({ code: "not-found" });
  });
});
