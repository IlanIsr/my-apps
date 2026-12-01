/**
 * Category service (spec §10.1, design Settings › Références financières).
 * Two levels, income / expense, icons, order, archive, defaults, merge.
 */
import "server-only";

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { categories, merchants, transactionAllocations, transactions } from "@/db/fin";
import { DEFAULT_CATEGORIES } from "@/domain/references";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { uuid } from "./validate";

export type CategoryRow = typeof categories.$inferSelect;

/** Creates the default categories the first time a user needs them (idempotent). */
export async function ensureDefaultCategories(db: FinDb, ctx: Ctx): Promise<void> {
  const existing = await db.select({ id: categories.id }).from(categories).where(eq(categories.ownerId, ctx.ownerId)).limit(1);
  if (existing.length > 0) return;
  await inTransaction(db, async (tx) => {
    await tx
      .insert(categories)
      .values(
        DEFAULT_CATEGORIES.map((c, position) => ({
          ownerId: ctx.ownerId,
          kind: c.kind,
          defaultKey: c.key,
          icon: c.icon,
          position,
          fixedVariable: c.fixedVariable ?? null,
        })),
      )
      .onConflictDoNothing();
    await audit(tx, ctx, { entity: "category", entityId: "*", action: "seed-defaults" });
  });
}

/** Every category of the owner (archived and merged included — history needs them). */
export async function listCategories(db: Executor, ctx: Ctx): Promise<CategoryRow[]> {
  return db
    .select()
    .from(categories)
    .where(eq(categories.ownerId, ctx.ownerId))
    .orderBy(asc(categories.kind), asc(categories.position), asc(categories.createdAt));
}

const name = z.string().trim().min(1).max(40);
const icon = z.string().regex(/^[a-z0-9-]{1,40}$/);

export const categoryCreateInput = z
  .object({
    kind: z.enum(["expense", "income"]),
    name,
    icon: icon.default("circle"),
    parentId: uuid.nullable().default(null),
    fixedVariable: z.enum(["fixed", "variable"]).nullable().default(null),
    recurringDefault: z.boolean().nullable().default(null),
  })
  .strict();

export const categoryUpdateInput = z
  .object({
    name: name.optional(),
    icon: icon.optional(),
    parentId: uuid.nullable().optional(),
    fixedVariable: z.enum(["fixed", "variable"]).nullable().optional(),
    recurringDefault: z.boolean().nullable().optional(),
  })
  .strict();

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}

async function getOwned(db: Executor, ctx: Ctx, id: string): Promise<CategoryRow> {
  const [row] = await db.select().from(categories).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, id)));
  if (!row) throw new ServiceError("not-found", "category");
  return row;
}

export async function createCategory(db: FinDb, ctx: Ctx, raw: z.input<typeof categoryCreateInput>): Promise<CategoryRow> {
  const input = parse(categoryCreateInput, raw);
  return inTransaction(db, async (tx) => {
    const [{ next }] = (await tx
      .select({ next: sql<number>`coalesce(max(${categories.position}), -1) + 1` })
      .from(categories)
      .where(eq(categories.ownerId, ctx.ownerId))) as [{ next: number }];
    const [row] = await tx
      .insert(categories)
      .values({ ownerId: ctx.ownerId, ...input, position: Number(next) })
      .returning();
    await audit(tx, ctx, { entity: "category", entityId: row!.id, action: "create", after: row });
    return row!;
  });
}

/**
 * Renames, re-icons, moves (under a parent / to the top level) or changes
 * the defaults of a category. Defaults only apply to new transactions —
 * history is never rewritten. Kind cannot change (it would re-classify history).
 */
export async function updateCategory(
  db: FinDb,
  ctx: Ctx,
  id: string,
  raw: z.input<typeof categoryUpdateInput>,
): Promise<CategoryRow> {
  const input = parse(categoryUpdateInput, raw);
  return inTransaction(db, async (tx) => {
    const before = await getOwned(tx, ctx, id);
    if (before.mergedIntoId) throw new ServiceError("forbidden-state", "merged category");
    const [row] = await tx
      .update(categories)
      .set(input)
      .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, id)))
      .returning();
    await audit(tx, ctx, { entity: "category", entityId: id, action: "update", before, after: row });
    return row!;
  });
}

/** Archiving hides a category from pickers, never from history. */
export async function setCategoryArchived(db: FinDb, ctx: Ctx, id: string, archived: boolean): Promise<CategoryRow> {
  return inTransaction(db, async (tx) => {
    const before = await getOwned(tx, ctx, id);
    const [row] = await tx
      .update(categories)
      .set({ archivedAt: archived ? new Date() : null })
      .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, id)))
      .returning();
    await audit(tx, ctx, { entity: "category", entityId: id, action: archived ? "archive" : "unarchive", before, after: row });
    return row!;
  });
}

/** Sets the display order of the given categories (the owner's ids only). */
export async function reorderCategories(db: FinDb, ctx: Ctx, orderedIds: string[]): Promise<void> {
  const ids = parse(z.array(uuid).max(500), orderedIds);
  if (new Set(ids).size !== ids.length) throw new ServiceError("invalid", "duplicate ids");
  await inTransaction(db, async (tx) => {
    const owned = await tx
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.ownerId, ctx.ownerId), inArray(categories.id, ids)));
    if (owned.length !== ids.length) throw new ServiceError("not-found", "category");
    for (const [position, id] of ids.entries()) {
      await tx.update(categories).set({ position }).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, id)));
    }
    await audit(tx, ctx, { entity: "category", entityId: "*", action: "reorder", after: ids });
  });
}

export interface CategoryMergePreview {
  sourceId: string;
  targetId: string;
  /** Allocation lines moved to the target, and their total (agorot). */
  allocations: number;
  allocatedTotal: number;
  /** Sub-categories re-attached under the target. */
  children: number;
  /** Merchants whose default category becomes the target. */
  merchantDefaults: number;
  /** Months whose figures by category change (for closing revalidation). */
  months: string[];
}

async function mergePreview(db: Executor, ctx: Ctx, sourceId: string, targetId: string): Promise<CategoryMergePreview> {
  if (sourceId === targetId) throw new ServiceError("invalid", "a category cannot be merged into itself");
  const [source, target] = await Promise.all([getOwned(db, ctx, sourceId), getOwned(db, ctx, targetId)]);
  if (source.mergedIntoId || target.mergedIntoId) throw new ServiceError("forbidden-state", "already merged");
  if (source.kind !== target.kind) throw new ServiceError("invalid", "kinds differ");
  const children = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.parentId, sourceId)));
  if (children.length > 0 && target.parentId !== null) {
    throw new ServiceError("forbidden-state", "sub-categories can only move under a top-level category");
  }
  if (target.parentId === sourceId) throw new ServiceError("forbidden-state", "merge the sub-category the other way round");
  const [r] = await db
    .select({
      n: sql<string>`count(*)::text`,
      total: sql<string>`coalesce(sum(${transactionAllocations.amount}), 0)::text`,
      months: sql<string[] | null>`array_agg(distinct to_char(${transactions.date}::date, 'YYYY-MM'))`,
    })
    .from(transactionAllocations)
    .innerJoin(
      transactions,
      and(eq(transactions.ownerId, transactionAllocations.ownerId), eq(transactions.id, transactionAllocations.transactionId)),
    )
    .where(and(eq(transactionAllocations.ownerId, ctx.ownerId), eq(transactionAllocations.categoryId, sourceId)));
  const merchantDefaults = await db
    .select({ id: merchants.id })
    .from(merchants)
    .where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.defaultCategoryId, sourceId)));
  return {
    sourceId,
    targetId,
    allocations: Number(r!.n),
    allocatedTotal: Number(r!.total),
    children: children.length,
    merchantDefaults: merchantDefaults.length,
    months: (r!.months ?? []).filter((m): m is string => !!m).sort(),
  };
}

/** What merging `sourceId` into `targetId` would change (shown before confirmation). */
export async function previewCategoryMerge(db: Executor, ctx: Ctx, sourceId: string, targetId: string): Promise<CategoryMergePreview> {
  return mergePreview(db, ctx, sourceId, targetId);
}

/**
 * Merges a category into another: every allocation, sub-category and
 * merchant default moves to the target; the source is archived with a
 * pointer to it (never deleted). Amounts are conserved (checked).
 * `expected` is the preview the user confirmed: if the data changed since,
 * the merge is refused as stale.
 */
export async function mergeCategories(
  db: FinDb,
  ctx: Ctx,
  sourceId: string,
  targetId: string,
  expected: Pick<CategoryMergePreview, "allocations" | "allocatedTotal">,
): Promise<CategoryMergePreview> {
  return inTransaction(db, async (tx) => {
    // lock both rows, then re-check the preview under the lock
    await tx
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.ownerId, ctx.ownerId), inArray(categories.id, [sourceId, targetId])))
      .for("no key update");
    const preview = await mergePreview(tx, ctx, sourceId, targetId);
    if (preview.allocations !== expected.allocations || preview.allocatedTotal !== expected.allocatedTotal) {
      throw new ServiceError("stale", "category changed since the preview");
    }
    const totalBefore = await ownerAllocatedTotal(tx, ctx);
    await tx
      .update(transactionAllocations)
      .set({ categoryId: targetId })
      .where(and(eq(transactionAllocations.ownerId, ctx.ownerId), eq(transactionAllocations.categoryId, sourceId)));
    await tx
      .update(categories)
      .set({ parentId: targetId })
      .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.parentId, sourceId)));
    await tx
      .update(merchants)
      .set({ defaultCategoryId: targetId })
      .where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.defaultCategoryId, sourceId)));
    await tx
      .update(categories)
      .set({ mergedIntoId: targetId, archivedAt: new Date() })
      .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, sourceId)));
    if ((await ownerAllocatedTotal(tx, ctx)) !== totalBefore) throw new Error("merge changed the allocated total");
    await audit(tx, ctx, { entity: "category", entityId: sourceId, action: "merge", after: preview, months: preview.months });
    return preview;
  });
}

async function ownerAllocatedTotal(db: Executor, ctx: Ctx): Promise<number> {
  const [r] = await db
    .select({ s: sql<string>`coalesce(sum(${transactionAllocations.amount}), 0)::text` })
    .from(transactionAllocations)
    .where(eq(transactionAllocations.ownerId, ctx.ownerId));
  return Number(r!.s);
}

/** Active (not archived, not merged) categories, for pickers. */
export async function activeCategories(db: Executor, ctx: Ctx): Promise<CategoryRow[]> {
  return db
    .select()
    .from(categories)
    .where(and(eq(categories.ownerId, ctx.ownerId), isNull(categories.archivedAt), isNull(categories.mergedIntoId)))
    .orderBy(asc(categories.position));
}
