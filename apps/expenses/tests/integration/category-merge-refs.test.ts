/** Phase 11 — SET-06: a category merge moves every reference to the target; the budget and the envelope follow the decisions of the preview. */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { budgetVersions, budgets, envelopeCategories, favorites, importRules, products, savedViews } from "@/db/fin";
import { createCategory, ensureDefaultCategories, mergeCategories, previewCategoryMerge } from "@/server/categories";
import type { Ctx, FinDb } from "@/server/core";
import { setBudget } from "@/server/budgets";
import { createEnvelope } from "@/server/envelopes";
import { createProduct } from "@/server/products";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});
const today = "2026-11-18";

describe("category merge: every reference follows", () => {
  it("product defaults, import rules, favourites and saved views move; the source's budget is taken over, its envelope only by explicit choice", async () => {
    const ctx: Ctx = { ownerId: newOwner("cm"), origin: "user" };
    await ensureDefaultCategories(db, ctx);
    const a = await createCategory(db, ctx, { name: "Sorties A", kind: "expense" });
    const b = await createCategory(db, ctx, { name: "Sorties B", kind: "expense" });
    const p = await createProduct(db, ctx, { name: "Billet", defaultCategoryId: a.id });
    await db.insert(importRules).values({ ownerId: ctx.ownerId, pattern: "cinema", sourceKind: null, kind: null, merchantId: null, categoryId: a.id });
    await db.insert(favorites).values({ ownerId: ctx.ownerId, name: "Ciné", nameKey: "cine", template: { kind: "expense", categoryId: a.id } });
    await db.insert(savedViews).values({ ownerId: ctx.ownerId, scope: "transactions", name: "A", nameKey: "a", config: { v: 1, filters: { categories: [a.id] } } });
    await createEnvelope(db, ctx, { name: "Loisirs", allocation: 10000, surplus: "savings", deficit: "record_only", categoryIds: [a.id], effectiveFrom: { mode: "custom", month: "2026-11" } }, today);
    await setBudget(db, ctx, { categoryId: a.id, amount: 30000, pace: "linear", effectiveFrom: { mode: "custom", month: "2026-11" } }, today);

    const pv = await previewCategoryMerge(db, ctx, a.id, b.id, today);
    expect(pv.references).toMatchObject({ products: 1, importRules: 1, favorites: 1, views: 1, envelopes: 1, budgets: 1 });
    expect(pv.pairs[0]!.budget.situation).toBe("source_only");
    expect(pv.pairs[0]!.envelope).toMatchObject({ situation: "source_only", choices: ["use_source", "none"] });
    expect(pv.pending).toEqual([`envelope:${a.id}`]);
    await expect(mergeCategories(db, ctx, a.id, b.id, pv, {}, today)).rejects.toMatchObject({ code: "invalid" });
    await mergeCategories(db, ctx, a.id, b.id, pv, { envelopes: { [a.id]: "use_source" } }, today);

    const own = (t: { ownerId: unknown }) => eq(t.ownerId as never, ctx.ownerId);
    expect((await db.select().from(products).where(eq(products.id, p.id)))[0]!.defaultCategoryId).toBe(b.id);
    expect((await db.select().from(importRules).where(own(importRules)))[0]!.categoryId).toBe(b.id);
    expect(JSON.stringify((await db.select().from(favorites).where(own(favorites)))[0]!.template)).toContain(b.id);
    const view = (await db.select().from(savedViews).where(and(own(savedViews), eq(savedViews.scope, "transactions"))))[0]!;
    expect(JSON.stringify(view.config)).toContain(b.id);
    expect(JSON.stringify(view.config)).not.toContain(a.id);
    expect((await db.select().from(envelopeCategories).where(own(envelopeCategories))).map((x) => x.categoryId)).toEqual([b.id]);
    // the target takes over the source's budget from the merge month; the source's budget ends (archived, versions kept)
    const bs = await db.select().from(budgets).where(own(budgets));
    expect(bs.find((x) => x.categoryId === a.id)!.archivedAt).not.toBeNull();
    const tb = bs.find((x) => x.categoryId === b.id)!;
    const vs = await db.select().from(budgetVersions).where(eq(budgetVersions.budgetId, tb.id));
    expect(vs.map((v) => [v.effectiveMonth, Number(v.amount)])).toEqual([["2026-11", 30000]]);
    expect(await db.select().from(budgetVersions).where(eq(budgetVersions.budgetId, bs.find((x) => x.categoryId === a.id)!.id))).toHaveLength(1);
  });
});
