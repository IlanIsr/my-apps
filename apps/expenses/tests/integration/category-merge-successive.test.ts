/**
 * QA11-03 — successive category merges (SET-06 / D-030), the acceptance
 * scenario: Alpha (100) into Beta (200) combined (300) with an envelope
 * conflict resolved; Gamma into Beta keeping the target; Delta into Beta with
 * a custom 275; then Beta into Epsilon (no budget) with an envelope choice.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { budgetVersions, budgets, categories, envelopeCategories } from "@/db/fin";
import { setBudget } from "@/server/budgets";
import { createCategory, ensureDefaultCategories, mergeCategories, previewCategoryMerge } from "@/server/categories";
import type { Ctx, FinDb } from "@/server/core";
import { createEnvelope } from "@/server/envelopes";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-12-07"; // merge month 2026-12
const amountsOf = async (ctx: Ctx, categoryId: string) => {
  const bs = await db.select().from(budgets).where(and(eq(budgets.ownerId, ctx.ownerId), eq(budgets.categoryId, categoryId)));
  const out: { archived: boolean; versions: [string, number | null][] }[] = [];
  for (const b of bs) out.push({ archived: !!b.archivedAt, versions: (await db.select().from(budgetVersions).where(eq(budgetVersions.budgetId, b.id)).orderBy(asc(budgetVersions.effectiveMonth))).map((v) => [v.effectiveMonth, v.amount === null ? null : Number(v.amount)]) });
  return out;
};
async function merge(ctx: Ctx, src: string, tgt: string, choices: object) {
  const pv = await previewCategoryMerge(db, ctx, src, tgt, today, choices);
  expect(pv.pending).toEqual([]);
  return mergeCategories(db, ctx, src, tgt, pv, choices, today);
}

describe("QA11-03 successive merges", () => {
  it("combine → keep target → custom → into a category without budget, envelope choices each time", async () => {
    const ctx: Ctx = { ownerId: newOwner("ms"), origin: "user" };
    await ensureDefaultCategories(db, ctx);
    const mk = (name: string) => createCategory(db, ctx, { name, kind: "expense" });
    const [alpha, beta, gamma, delta, epsilon] = await Promise.all(["QA Alpha", "QA Beta", "QA Gamma", "QA Delta", "QA Epsilon"].map(mk));
    const budget = (id: string, amount: number, month = "2026-10") => setBudget(db, ctx, { categoryId: id, amount, pace: "linear", effectiveFrom: { mode: "custom", month } }, today);
    await budget(alpha!.id, 10000);
    await budget(beta!.id, 20000);
    await budget(gamma!.id, 5000);
    await budget(delta!.id, 7000);
    const env = (name: string, ids: string[]) => createEnvelope(db, ctx, { name, allocation: 10000, surplus: "savings", deficit: "record_only", categoryIds: ids, effectiveFrom: { mode: "custom", month: "2026-10" } }, today);
    const eA = await env("QA Env A", [alpha!.id]);
    const eB = await env("QA Env B", [beta!.id]);
    const eE = await env("QA Env E", [epsilon!.id]);

    await merge(ctx, alpha!.id, beta!.id, { budgets: { [alpha!.id]: { kind: "combine" } }, envelopes: { [alpha!.id]: "keep_target" } });
    expect((await amountsOf(ctx, beta!.id))[0]!.versions).toEqual([["2026-10", 20000], ["2026-12", 30000]]);
    await merge(ctx, gamma!.id, beta!.id, { budgets: { [gamma!.id]: { kind: "keep_target" } } });
    await merge(ctx, delta!.id, beta!.id, { budgets: { [delta!.id]: { kind: "custom", amount: 27500, pace: "linear" } } });
    expect((await amountsOf(ctx, beta!.id))[0]!.versions).toEqual([["2026-10", 20000], ["2026-12", 27500]]);

    // Beta (custom 275 in force) into Epsilon (no budget, another envelope): the budget follows by default, the envelope by choice
    const pv = await previewCategoryMerge(db, ctx, beta!.id, epsilon!.id, today);
    expect(pv.pairs[0]!.budget.situation).toBe("source_only");
    expect(pv.pairs[0]!.envelope.situation).toBe("conflict");
    for (const choice of ["keep_target", "use_source"] as const) {
      const p = await previewCategoryMerge(db, ctx, beta!.id, epsilon!.id, today, { envelopes: { [beta!.id]: choice } });
      expect(p.pending).toEqual([]);
      expect(p.budgeted.after).not.toBeNull();
    }
    await merge(ctx, beta!.id, epsilon!.id, { envelopes: { [beta!.id]: "use_source" } });
    expect(await amountsOf(ctx, epsilon!.id)).toEqual([{ archived: false, versions: [["2026-12", 27500]] }]);
    const live = await db.select().from(categories).where(and(eq(categories.ownerId, ctx.ownerId), isNull(categories.archivedAt), eq(categories.kind, "expense")));
    expect(live.map((c) => c.name).filter((n) => n?.startsWith("QA "))).toEqual(["QA Epsilon"]);
    const ms = await db.select().from(envelopeCategories).where(eq(envelopeCategories.ownerId, ctx.ownerId));
    expect(ms.filter((m) => m.categoryId === epsilon!.id).map((m) => m.envelopeId)).toEqual([eB.id]);
    void eA;
    void eE;
  });
});
