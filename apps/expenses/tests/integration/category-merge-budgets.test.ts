/**
 * SET-06 — budgets and envelopes of a category merge (decision of 2026-12-07):
 * a budget conflict and an envelope difference are never decided for the
 * user; the resulting budget is shown before confirmation; history before the
 * merge month is kept; future-dated versions are carried or listed; parent /
 * child budgets are never counted twice; envelope allocations, savings and
 * transactions' own envelopes are untouched; stale previews are refused;
 * closed months are invalidated (D-025); owner-scoped, atomic, audited.
 */
import { and, asc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { auditLog, budgetVersions, budgets, envelopeCategories, envelopeVersions, monthClosings, transactions } from "@/db/fin";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { setBudget } from "@/server/budgets";
import { createCategory, ensureDefaultCategories, mergeCategories, previewCategoryMerge } from "@/server/categories";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { createEnvelope } from "@/server/envelopes";
import { exportJson } from "@/server/exports";
import { historyList } from "@/server/history";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-11-18"; // merge month 2026-11
const ctxOf = (): Ctx => ({ ownerId: newOwner("mb"), origin: "user" });

async function two(ctx: Ctx) {
  await ensureDefaultCategories(db, ctx);
  const a = await createCategory(db, ctx, { name: "Fusion A", kind: "expense" });
  const b = await createCategory(db, ctx, { name: "Fusion B", kind: "expense" });
  return { a, b };
}
const budget = (ctx: Ctx, categoryId: string, month: string, amount: number | null, pace: "linear" | "scheduled" = "linear") =>
  setBudget(db, ctx, { categoryId, amount, pace, effectiveFrom: { mode: "custom", month } }, today);
async function versionsOf(ctx: Ctx, categoryId: string) {
  const [b] = await db.select().from(budgets).where(and(eq(budgets.ownerId, ctx.ownerId), eq(budgets.categoryId, categoryId)));
  if (!b) return null;
  const vs = await db.select().from(budgetVersions).where(eq(budgetVersions.budgetId, b.id)).orderBy(asc(budgetVersions.effectiveMonth));
  return { archived: !!b.archivedAt, versions: vs.map((v) => [v.effectiveMonth, v.amount === null ? null : Number(v.amount)]) };
}

describe("SET-06 budget conflict", () => {
  it("both budgeted: nothing preselected, the merge is refused until a choice; combine carries future versions, keeps history, ends the source", async () => {
    const ctx = ctxOf();
    const { a, b } = await two(ctx);
    await budget(ctx, a.id, "2026-08", 30000);
    await budget(ctx, a.id, "2027-02", 40000); // future-dated
    await budget(ctx, b.id, "2026-06", 50000, "scheduled");
    await budget(ctx, b.id, "2026-10", 55000, "scheduled");

    const pv = await previewCategoryMerge(db, ctx, a.id, b.id, today);
    const pair = pv.pairs[0]!;
    expect(pair.budget.situation).toBe("conflict");
    expect(pair.budget.result).toBeNull(); // no preselection
    expect(pv.pending).toEqual([`budget:${a.id}`]);
    expect(pv.budgeted).toEqual({ before: 85000, after: null });
    expect(pair.budget.options!.combine.versions).toEqual([
      { effectiveMonth: "2026-11", amount: 85000, pace: "scheduled" },
      { effectiveMonth: "2027-02", amount: 95000, pace: "scheduled" },
    ]);
    expect(pair.budget.historyKept).toBe(3);
    await expect(mergeCategories(db, ctx, a.id, b.id, pv, {}, today)).rejects.toMatchObject({ code: "invalid" });
    // still nothing changed
    expect((await versionsOf(ctx, b.id))!.versions).toEqual([["2026-06", 50000], ["2026-10", 55000]]);

    const chosen = await previewCategoryMerge(db, ctx, a.id, b.id, today, { budgets: { [a.id]: { kind: "combine" } } });
    expect(chosen.budgeted).toEqual({ before: 85000, after: 85000 }); // never counted twice
    await mergeCategories(db, ctx, a.id, b.id, pv, { budgets: { [a.id]: { kind: "combine" } } }, today);
    expect(await versionsOf(ctx, b.id)).toEqual({ archived: false, versions: [["2026-06", 50000], ["2026-10", 55000], ["2026-11", 85000], ["2027-02", 95000]] });
    // the source's budget ends at the merge month: archived, every version kept
    expect(await versionsOf(ctx, a.id)).toEqual({ archived: true, versions: [["2026-08", 30000], ["2027-02", 40000]] });
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.ownerId, ctx.ownerId), eq(auditLog.action, "merge")));
    expect(audits.map((x) => x.entity).sort()).toEqual(["budget", "category"]);
    // QA11-10: the preview fingerprint is not audit content — neither stored, nor in the history, nor in the export
    expect(JSON.stringify(audits.map((x) => x.after))).not.toContain(pv.token);
    expect(JSON.stringify(await historyList(db, ctx, {}))).not.toContain(pv.token);
    expect(JSON.stringify(await exportJson(db, ctx))).not.toContain(pv.token);
  });

  it("keep the target: unchanged, the source's future versions listed as not applied", async () => {
    const ctx = ctxOf();
    const { a, b } = await two(ctx);
    await budget(ctx, a.id, "2026-08", 30000);
    await budget(ctx, a.id, "2027-03", 45000);
    await budget(ctx, b.id, "2026-08", 50000);
    const choice = { budgets: { [a.id]: { kind: "keep_target" } } };
    const pv = await previewCategoryMerge(db, ctx, a.id, b.id, today, choice);
    expect(pv.pairs[0]!.budget.result).toMatchObject({ versions: [{ effectiveMonth: "2026-11", amount: 50000 }], notApplied: [{ effectiveMonth: "2027-03", amount: 45000 }] });
    expect(pv.budgeted).toEqual({ before: 80000, after: 50000 });
    await mergeCategories(db, ctx, a.id, b.id, pv, choice, today);
    expect((await versionsOf(ctx, b.id))!.versions).toEqual([["2026-08", 50000]]); // untouched
    expect((await versionsOf(ctx, a.id))!.archived).toBe(true);
  });

  it("custom: the amount from the merge month, the target's planned changes kept and listed; an invalid amount writes nothing", async () => {
    const ctx = ctxOf();
    const { a, b } = await two(ctx);
    await budget(ctx, a.id, "2026-08", 30000);
    await budget(ctx, b.id, "2026-08", 50000);
    await budget(ctx, b.id, "2027-06", 60000);
    const pv0 = await previewCategoryMerge(db, ctx, a.id, b.id, today);
    await expect(mergeCategories(db, ctx, a.id, b.id, pv0, { budgets: { [a.id]: { kind: "custom", amount: -5, pace: "linear" } } }, today)).rejects.toMatchObject({ code: "invalid" });
    expect((await versionsOf(ctx, a.id))!.archived).toBe(false); // atomic: nothing written
    const choice = { budgets: { [a.id]: { kind: "custom", amount: 70000, pace: "linear" } } };
    const pv = await previewCategoryMerge(db, ctx, a.id, b.id, today, choice);
    expect(pv.pairs[0]!.budget.result!.stillScheduled).toEqual([{ effectiveMonth: "2027-06", amount: 60000, pace: "linear" }]);
    await mergeCategories(db, ctx, a.id, b.id, pv, choice, today);
    expect((await versionsOf(ctx, b.id))!.versions).toEqual([["2026-08", 50000], ["2026-11", 70000], ["2027-06", 60000]]);
  });

  it("a budget changed after the preview makes it stale", async () => {
    const ctx = ctxOf();
    const { a, b } = await two(ctx);
    await budget(ctx, a.id, "2026-08", 30000);
    await budget(ctx, b.id, "2026-08", 50000);
    const pv = await previewCategoryMerge(db, ctx, a.id, b.id, today);
    await budget(ctx, b.id, "2026-11", 52000);
    await expect(mergeCategories(db, ctx, a.id, b.id, pv, { budgets: { [a.id]: { kind: "combine" } } }, today)).rejects.toMatchObject({ code: "stale" });
  });
});

describe("SET-06 one side, parent / child, envelopes, closings", () => {
  it("only the target budgeted: kept as is; an ended source budget is not a conflict", async () => {
    const ctx = ctxOf();
    const { a, b } = await two(ctx);
    await budget(ctx, a.id, "2026-05", 10000);
    await budget(ctx, a.id, "2026-09", null); // ended before the merge
    await budget(ctx, b.id, "2026-05", 20000);
    const pv = await previewCategoryMerge(db, ctx, a.id, b.id, today);
    expect(pv.pairs[0]!.budget.situation).toBe("target_only");
    expect(pv.pending).toEqual([]);
    await mergeCategories(db, ctx, a.id, b.id, pv, {}, today);
    expect((await versionsOf(ctx, b.id))!.versions).toEqual([["2026-05", 20000]]);
    expect((await versionsOf(ctx, a.id))!.versions).toEqual([["2026-05", 10000], ["2026-09", null]]);
  });

  it("parent / child: a budgeted sub-category moved under a budgeted target counts inside it, never on top", async () => {
    const ctx = ctxOf();
    const { a, b } = await two(ctx);
    const kid = await createCategory(db, ctx, { name: "Enfant de A", kind: "expense", parentId: a.id });
    await budget(ctx, kid.id, "2026-08", 8000);
    await budget(ctx, b.id, "2026-08", 50000);
    const pv = await previewCategoryMerge(db, ctx, a.id, b.id, today);
    expect(pv.pairs[0]!.budget.situation).toBe("target_only");
    // before: the child (under an unbudgeted parent) and the target are both top-level → 58 000; after: the child is inside the target
    expect(pv.budgeted).toEqual({ before: 58000, after: 50000 });
    expect(pv.nested).toEqual([{ categoryId: kid.id, amount: 8000 }]);
  });

  it("envelopes: a difference needs a choice; the proposed envelope changes, allocations and operations' envelopes do not", async () => {
    const ctx = ctxOf();
    const { a, b } = await two(ctx);
    const e1 = await createEnvelope(db, ctx, { name: "Env A", allocation: 10000, surplus: "savings", deficit: "record_only", categoryIds: [a.id], effectiveFrom: { mode: "custom", month: "2026-10" } }, today);
    const e2 = await createEnvelope(db, ctx, { name: "Env B", allocation: 20000, surplus: "savings", deficit: "record_only", categoryIds: [b.id], effectiveFrom: { mode: "custom", month: "2026-10" } }, today);
    const draft: EntryDraft = { ...emptyDraft("expense", "2026-10-12", "cash"), amount: "25", categoryId: a.id, envelopeId: e1.id } as EntryDraft;
    const { transaction: t } = await createEntry(db, ctx, { draft }, "2026-10-12");
    const allocBefore = await db.select().from(envelopeVersions).where(eq(envelopeVersions.ownerId, ctx.ownerId));

    const pv = await previewCategoryMerge(db, ctx, a.id, b.id, today);
    expect(pv.pairs[0]!.envelope).toMatchObject({ situation: "conflict", choices: ["keep_target", "use_source"], result: undefined });
    await expect(mergeCategories(db, ctx, a.id, b.id, pv, { envelopes: { [a.id]: "none" } }, today)).rejects.toMatchObject({ code: "invalid" });
    await mergeCategories(db, ctx, a.id, b.id, pv, { envelopes: { [a.id]: "use_source" } }, today);
    const ms = await db.select().from(envelopeCategories).where(eq(envelopeCategories.ownerId, ctx.ownerId));
    expect(ms.map((m) => [m.categoryId, m.envelopeId])).toEqual([[b.id, e1.id]]);
    expect(await db.select().from(envelopeVersions).where(eq(envelopeVersions.ownerId, ctx.ownerId))).toEqual(allocBefore);
    const [after] = await db.select().from(transactions).where(eq(transactions.id, t.transaction.id));
    expect(after!.envelopeId).toBe(e1.id);
    void e2;
  });

  it("closed months: the changed ones are listed and invalidated (direct), the later ones depend (D-025)", async () => {
    const ctx = ctxOf();
    const { a, b } = await two(ctx);
    const draft: EntryDraft = { ...emptyDraft("expense", "2026-09-10", "cash"), amount: "40", categoryId: a.id } as EntryDraft;
    await createEntry(db, ctx, { draft }, "2026-09-10");
    const closedAt = new Date("2026-10-05T10:00:00Z");
    await db.insert(monthClosings).values([
      { ownerId: ctx.ownerId, month: "2026-09", status: "closed", revision: 1, closedAt, confirmedAt: closedAt },
      { ownerId: ctx.ownerId, month: "2026-10", status: "closed", revision: 1, closedAt, confirmedAt: closedAt },
    ]);
    const pv = await previewCategoryMerge(db, ctx, a.id, b.id, today);
    expect(pv.closed).toEqual({ direct: ["2026-09"], dependent: ["2026-10"], structural: false });
    await mergeCategories(db, ctx, a.id, b.id, pv, {}, today);
    const rows = await db.select().from(monthClosings).where(eq(monthClosings.ownerId, ctx.ownerId)).orderBy(asc(monthClosings.month));
    expect(rows.map((r) => [r.month, r.status, r.invalidation])).toEqual([
      ["2026-09", "revalidate", "direct"],
      ["2026-10", "revalidate", "dependent"],
    ]);
  });

  it("QA11-07: a merge moving nothing in a closed month invalidates no closed month — preview and mutation agree", async () => {
    const ctx = ctxOf();
    const { a, b } = await two(ctx);
    await budget(ctx, b.id, "2026-08", 11500); // historical target budget
    await budget(ctx, a.id, "2026-08", 10500);
    const draft: EntryDraft = { ...emptyDraft("expense", "2026-11-05", "cash"), amount: "30", categoryId: a.id } as EntryDraft;
    await createEntry(db, ctx, { draft }, "2026-11-05"); // the source's only operation: in the open month
    const closedAt = new Date("2026-10-05T10:00:00Z");
    await db.insert(monthClosings).values([
      { ownerId: ctx.ownerId, month: "2026-09", status: "closed", revision: 2, closedAt, confirmedAt: closedAt },
      { ownerId: ctx.ownerId, month: "2026-10", status: "closed", revision: 1, closedAt, confirmedAt: closedAt },
    ]);
    const choices = { budgets: { [a.id]: { kind: "combine" } } };
    const pv = await previewCategoryMerge(db, ctx, a.id, b.id, today, choices);
    expect(pv.closed).toEqual({ direct: [], dependent: [], structural: false });
    await mergeCategories(db, ctx, a.id, b.id, pv, choices, today);
    const rows = await db.select().from(monthClosings).where(eq(monthClosings.ownerId, ctx.ownerId)).orderBy(asc(monthClosings.month));
    expect(rows.map((r) => [r.month, r.status])).toEqual([["2026-09", "closed"], ["2026-10", "closed"]]);
  });

  it("QA11-07: a sub-category moved under the target is a structural change — every closed month is re-checked (dependent), as the preview says", async () => {
    const ctx = ctxOf();
    const { a, b } = await two(ctx);
    const child = await createCategory(db, ctx, { name: "Fusion A enfant", kind: "expense", parentId: a.id });
    const draft: EntryDraft = { ...emptyDraft("expense", "2026-09-10", "cash"), amount: "12", categoryId: child.id } as EntryDraft;
    await createEntry(db, ctx, { draft }, "2026-09-10");
    const closedAt = new Date("2026-10-05T10:00:00Z");
    await db.insert(monthClosings).values([
      { ownerId: ctx.ownerId, month: "2026-09", status: "closed", revision: 1, closedAt, confirmedAt: closedAt },
      { ownerId: ctx.ownerId, month: "2026-10", status: "closed", revision: 1, closedAt, confirmedAt: closedAt },
    ]);
    const pv = await previewCategoryMerge(db, ctx, a.id, b.id, today);
    expect(pv.closed).toEqual({ direct: [], dependent: ["2026-09", "2026-10"], structural: true });
    await mergeCategories(db, ctx, a.id, b.id, pv, {}, today);
    const rows = await db.select().from(monthClosings).where(eq(monthClosings.ownerId, ctx.ownerId)).orderBy(asc(monthClosings.month));
    expect(rows.map((r) => [r.month, r.status, r.invalidation])).toEqual([
      ["2026-09", "revalidate", "dependent"],
      ["2026-10", "revalidate", "dependent"],
    ]);
  });

  it("owner isolation: another owner cannot preview or merge these categories", async () => {
    const ctx = ctxOf();
    const { a, b } = await two(ctx);
    const other = ctxOf();
    await expect(previewCategoryMerge(db, other, a.id, b.id, today)).rejects.toMatchObject({ code: "not-found" });
  });
});
