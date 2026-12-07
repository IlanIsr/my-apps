/**
 * Category service (spec §10.1; design Settings › Catégories et
 * sous-catégories, prototype set-refs.js).
 *
 * - Two levels, income / expense. Type and parent are fixed after creation:
 *   moving transactions between categories is a merge.
 * - Names are unique among siblings (case/accent-insensitive).
 * - A top-level category has an icon and a default nature (variable unless
 *   set); a sub-category has no icon of its own and may inherit the nature.
 * - Archiving a category archives its sub-categories with it; reactivating
 *   restores those archived together. Archived = hidden from entry, kept in
 *   history.
 * - Merge (preview → explicit confirmation): every allocation, merchant
 *   default and sub-category moves to the target (sub-categories with the
 *   same name are merged into the target's); the source is archived with a
 *   pointer, never deleted; totals verified unchanged.
 */
import "server-only";

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { budgets, categories, envelopeCategories, favorites, importRules, merchants, products, receiptItems, receipts, recurringRuleVersions, savedViews, transactionAllocations, transactions } from "@/db/fin";
import { DEFAULT_CATEGORIES, nameKey } from "@/domain/references";

import { type Ctx, type Executor, type FinDb, type FinTx, ServiceError, audit, inTransaction } from "./core";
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
          fixedVariable: c.fixedVariable ?? "variable",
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

/** Active (not archived, not merged) categories, for pickers. */
export async function activeCategories(db: Executor, ctx: Ctx): Promise<CategoryRow[]> {
  return db
    .select()
    .from(categories)
    .where(and(eq(categories.ownerId, ctx.ownerId), isNull(categories.archivedAt), isNull(categories.mergedIntoId)))
    .orderBy(asc(categories.position));
}

export interface CategoryUsage {
  /** Distinct transactions with at least one allocation in the category (sub-categories included for a parent). */
  transactions: number;
  /** Σ allocation amounts (agorot). */
  total: number;
}

/** Usage per category id; a parent's figures include its sub-categories. */
export async function categoryUsage(db: Executor, ctx: Ctx): Promise<Record<string, CategoryUsage>> {
  const rows = await db
    .select({
      categoryId: transactionAllocations.categoryId,
      parentId: categories.parentId,
      transactionId: transactionAllocations.transactionId,
      amount: transactionAllocations.amount,
    })
    .from(transactionAllocations)
    .innerJoin(categories, and(eq(categories.ownerId, transactionAllocations.ownerId), eq(categories.id, transactionAllocations.categoryId)))
    .where(eq(transactionAllocations.ownerId, ctx.ownerId));
  const acc = new Map<string, { tx: Set<string>; total: bigint }>();
  const add = (id: string, tid: string, amount: number) => {
    let a = acc.get(id);
    if (!a) acc.set(id, (a = { tx: new Set(), total: 0n }));
    a.tx.add(tid);
    a.total += BigInt(amount);
  };
  for (const r of rows) {
    if (!r.categoryId) continue;
    add(r.categoryId, r.transactionId, r.amount);
    if (r.parentId) add(r.parentId, r.transactionId, r.amount);
  }
  return Object.fromEntries([...acc].map(([id, a]) => [id, { transactions: a.tx.size, total: Number(a.total) }]));
}

const name = z.string().trim().min(1).max(40);
const icon = z.string().regex(/^[a-z0-9-]{1,40}$/);

export const categoryCreateInput = z
  .object({
    kind: z.enum(["expense", "income"]),
    name,
    icon: icon.default("tag"),
    parentId: uuid.nullable().default(null),
    fixedVariable: z.enum(["fixed", "variable"]).nullable().default(null),
    recurringDefault: z.boolean().default(false),
  })
  .strict();

export const categoryUpdateInput = z
  .object({
    name: name.optional(),
    icon: icon.optional(),
    fixedVariable: z.enum(["fixed", "variable"]).nullable().optional(),
    recurringDefault: z.boolean().optional(),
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

/** Identity of a category name for sibling uniqueness: its custom name, else its default key. */
const labelKey = (c: Pick<CategoryRow, "name" | "defaultKey">) => (c.name ? nameKey(c.name) : `default:${c.defaultKey}`);

async function assertUniqueAmongSiblings(tx: Executor, ctx: Ctx, kind: string, parentId: string | null, newName: string, selfId: string | null) {
  const siblings = await tx
    .select()
    .from(categories)
    .where(
      and(
        eq(categories.ownerId, ctx.ownerId),
        eq(categories.kind, kind as CategoryRow["kind"]),
        parentId ? eq(categories.parentId, parentId) : isNull(categories.parentId),
        isNull(categories.mergedIntoId),
      ),
    );
  const key = nameKey(newName);
  if (siblings.some((c) => c.id !== selfId && c.name && nameKey(c.name) === key)) {
    throw new ServiceError("conflict", "a sibling category already has this name");
  }
}

export async function createCategory(db: FinDb, ctx: Ctx, raw: z.input<typeof categoryCreateInput>): Promise<CategoryRow> {
  const input = parse(categoryCreateInput, raw);
  return inTransaction(db, async (tx) => {
    if (input.parentId) {
      const parent = await getOwned(tx, ctx, input.parentId);
      if (parent.archivedAt || parent.mergedIntoId) throw new ServiceError("forbidden-state", "archived parent");
    }
    await assertUniqueAmongSiblings(tx, ctx, input.kind, input.parentId, input.name, null);
    const [{ next }] = (await tx
      .select({ next: sql<number>`coalesce(max(${categories.position}), -1) + 1` })
      .from(categories)
      .where(eq(categories.ownerId, ctx.ownerId))) as [{ next: number }];
    const [row] = await tx
      .insert(categories)
      .values({
        ownerId: ctx.ownerId,
        kind: input.kind,
        name: input.name,
        parentId: input.parentId,
        icon: input.parentId ? "tag" : input.icon,
        fixedVariable: input.parentId ? input.fixedVariable : (input.fixedVariable ?? "variable"),
        recurringDefault: input.recurringDefault,
        position: Number(next),
      })
      .returning();
    await audit(tx, ctx, { entity: "category", entityId: row!.id, action: "create", after: row });
    return row!;
  });
}

/**
 * Renames, re-icons or changes the defaults of a category. Defaults only
 * apply to new transactions — history is never rewritten. Kind and parent
 * never change (a merge moves transactions instead).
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
    if (input.name) await assertUniqueAmongSiblings(tx, ctx, before.kind, before.parentId, input.name, id);
    const patch = {
      ...input,
      ...(before.parentId ? { icon: before.icon } : {}),
      ...(!before.parentId && input.fixedVariable === null ? { fixedVariable: "variable" as const } : {}),
    };
    const [row] = await tx.update(categories).set(patch).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, id))).returning();
    await audit(tx, ctx, { entity: "category", entityId: id, action: "update", before, after: row });
    return row!;
  });
}

/**
 * Archives a category (and its active sub-categories, together) or
 * reactivates it (with the sub-categories archived together). A
 * sub-category cannot be reactivated under an archived parent.
 */
export async function setCategoryArchived(db: FinDb, ctx: Ctx, id: string, archived: boolean): Promise<CategoryRow> {
  return inTransaction(db, async (tx) => {
    const before = await getOwned(tx, ctx, id);
    const now = new Date();
    if (archived) {
      if (before.archivedAt) return before;
      await tx
        .update(categories)
        .set({ archivedAt: now })
        .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.parentId, id), isNull(categories.archivedAt)));
      const [row] = await tx.update(categories).set({ archivedAt: now }).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, id))).returning();
      await audit(tx, ctx, { entity: "category", entityId: id, action: "archive", before, after: row });
      return row!;
    }
    if (!before.archivedAt) return before;
    if (before.parentId) {
      const parent = await getOwned(tx, ctx, before.parentId);
      if (parent.archivedAt) throw new ServiceError("forbidden-state", "reactivate the parent category first");
    } else {
      await tx
        .update(categories)
        .set({ archivedAt: null })
        .where(
          and(
            eq(categories.ownerId, ctx.ownerId),
            eq(categories.parentId, id),
            eq(categories.archivedAt, before.archivedAt),
            isNull(categories.mergedIntoId),
          ),
        );
    }
    // reactivating a merged category keeps its moved transactions in the target
    const [row] = await tx
      .update(categories)
      .set({ archivedAt: null, mergedIntoId: null })
      .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, id)))
      .returning();
    await audit(tx, ctx, { entity: "category", entityId: id, action: "unarchive", before, after: row });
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
  /** Distinct transactions touched, their allocation lines, and the allocated total (agorot). */
  transactions: number;
  allocations: number;
  allocatedTotal: number;
  /** Transactions that will have two lines in the target category (can be merged later). */
  sharedTransactions: number;
  /** Months whose figures by category change (closed months must be revalidated). */
  months: string[];
  merchantDefaults: number;
  /**
   * SET-06: every other reference to the merged categories, moved to the
   * target (receipt lines and defaults, recurring rule versions, import
   * rules, product defaults, envelope membership, favourites, saved views);
   * the source's budgets stay as they were (their months before the merge
   * keep their history; how they combine with the target's is a decision).
   */
  references: { receiptLines: number; receipts: number; recurring: number; importRules: number; products: number; envelopes: number; favorites: number; views: number; budgets: number };
  /** Sub-categories of a top-level source: merged into a same-name sub-category of the target, or moved. */
  children: { id: string; into: string | null }[];
}

async function mergePlan(db: Executor, ctx: Ctx, sourceId: string, targetId: string): Promise<CategoryMergePreview> {
  if (sourceId === targetId) throw new ServiceError("invalid", "a category cannot be merged into itself");
  const [source, target] = await Promise.all([getOwned(db, ctx, sourceId), getOwned(db, ctx, targetId)]);
  if (source.mergedIntoId || target.mergedIntoId || target.archivedAt) throw new ServiceError("forbidden-state", "already merged or archived");
  if (source.kind !== target.kind) throw new ServiceError("invalid", "kinds differ");
  if (!!source.parentId !== !!target.parentId) throw new ServiceError("invalid", "a category merges into a category of the same level");

  const children = source.parentId
    ? []
    : await db.select().from(categories).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.parentId, sourceId), isNull(categories.mergedIntoId)));
  const targetChildren = source.parentId
    ? []
    : await db.select().from(categories).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.parentId, targetId), isNull(categories.mergedIntoId)));
  const childMoves = children.map((c) => ({ id: c.id, into: targetChildren.find((t) => labelKey(t) === labelKey(c))?.id ?? null }));

  const moved = [sourceId, ...childMoves.filter((c) => c.into).map((c) => c.id)];
  const [r] = await db
    .select({
      n: sql<string>`count(*)::text`,
      tx: sql<string>`count(distinct ${transactionAllocations.transactionId})::text`,
      total: sql<string>`coalesce(sum(${transactionAllocations.amount}), 0)::text`,
      months: sql<string[] | null>`array_agg(distinct to_char(${transactions.date}::date, 'YYYY-MM'))`,
    })
    .from(transactionAllocations)
    .innerJoin(transactions, and(eq(transactions.ownerId, transactionAllocations.ownerId), eq(transactions.id, transactionAllocations.transactionId)))
    .where(and(eq(transactionAllocations.ownerId, ctx.ownerId), inArray(transactionAllocations.categoryId, moved)));
  const [shared] = await db
    .select({ n: sql<string>`count(distinct s.transaction_id)::text` })
    .from(sql`fin.transaction_allocations s join fin.transaction_allocations t on t.owner_id = s.owner_id and t.transaction_id = s.transaction_id`)
    .where(sql`s.owner_id = ${ctx.ownerId} and s.category_id = ${sourceId} and t.category_id = ${targetId}`);
  const merchantDefaults = await db
    .select({ id: merchants.id })
    .from(merchants)
    .where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.defaultCategoryId, sourceId)));
  const references = await referencesOf(db, ctx, moved);
  return {
    sourceId,
    targetId,
    transactions: Number(r!.tx),
    allocations: Number(r!.n),
    allocatedTotal: Number(r!.total),
    sharedTransactions: Number(shared!.n),
    months: (r!.months ?? []).filter((m): m is string => !!m).sort(),
    merchantDefaults: merchantDefaults.length,
    references,
    children: childMoves,
  };
}

/** What merging `sourceId` into `targetId` would change (shown before confirmation). */
export async function previewCategoryMerge(db: Executor, ctx: Ctx, sourceId: string, targetId: string): Promise<CategoryMergePreview> {
  return mergePlan(db, ctx, sourceId, targetId);
}

async function ownerAllocatedTotal(db: Executor, ctx: Ctx): Promise<number> {
  const [r] = await db
    .select({ s: sql<string>`coalesce(sum(${transactionAllocations.amount}), 0)::text` })
    .from(transactionAllocations)
    .where(eq(transactionAllocations.ownerId, ctx.ownerId));
  return Number(r!.s);
}

const n = (r: { n: number }[]) => r[0]?.n ?? 0;
const count = sql<number>`count(*)::int`;

/** How many records of every other kind name one of these categories (SET-06 preview). */
async function referencesOf(db: Executor, ctx: Ctx, ids: string[]): Promise<CategoryMergePreview["references"]> {
  const own = ctx.ownerId;
  const inJson = (col: unknown) => sql`(${col})::text ~ ${ids.join("|")}`;
  const [rl, rc, rr, ir, pr, en, fa, vw, bu] = await Promise.all([
    db.select({ n: count }).from(receiptItems).where(and(eq(receiptItems.ownerId, own), inArray(receiptItems.categoryId, ids))),
    db.select({ n: count }).from(receipts).where(and(eq(receipts.ownerId, own), inArray(receipts.defaultCategoryId, ids))),
    db.select({ n: count }).from(recurringRuleVersions).where(and(eq(recurringRuleVersions.ownerId, own), inArray(recurringRuleVersions.categoryId, ids))),
    db.select({ n: count }).from(importRules).where(and(eq(importRules.ownerId, own), inArray(importRules.categoryId, ids))),
    db.select({ n: count }).from(products).where(and(eq(products.ownerId, own), inArray(products.defaultCategoryId, ids))),
    db.select({ n: count }).from(envelopeCategories).where(and(eq(envelopeCategories.ownerId, own), inArray(envelopeCategories.categoryId, ids))),
    db.select({ n: count }).from(favorites).where(and(eq(favorites.ownerId, own), inJson(favorites.template))),
    db.select({ n: count }).from(savedViews).where(and(eq(savedViews.ownerId, own), inJson(savedViews.config))),
    db.select({ n: count }).from(budgets).where(and(eq(budgets.ownerId, own), inArray(budgets.categoryId, ids))),
  ]);
  return { receiptLines: n(rl), receipts: n(rc), recurring: n(rr), importRules: n(ir), products: n(pr), envelopes: n(en), favorites: n(fa), views: n(vw), budgets: n(bu) };
}

/** Every other reference follows the merge (budgets excepted, see the preview). */
async function moveReferences(tx: FinTx, ctx: Ctx, from: string, to: string) {
  const own = ctx.ownerId;
  await tx.update(receiptItems).set({ categoryId: to }).where(and(eq(receiptItems.ownerId, own), eq(receiptItems.categoryId, from)));
  await tx.update(receipts).set({ defaultCategoryId: to }).where(and(eq(receipts.ownerId, own), eq(receipts.defaultCategoryId, from)));
  await tx.update(recurringRuleVersions).set({ categoryId: to }).where(and(eq(recurringRuleVersions.ownerId, own), eq(recurringRuleVersions.categoryId, from)));
  await tx.update(importRules).set({ categoryId: to }).where(and(eq(importRules.ownerId, own), eq(importRules.categoryId, from)));
  await tx.update(products).set({ defaultCategoryId: to }).where(and(eq(products.ownerId, own), eq(products.defaultCategoryId, from)));
  // a category belongs to one envelope at most: the target keeps its own, else takes the source's
  const [targetIn] = await tx.select({ id: envelopeCategories.categoryId }).from(envelopeCategories).where(and(eq(envelopeCategories.ownerId, own), eq(envelopeCategories.categoryId, to)));
  if (targetIn) await tx.delete(envelopeCategories).where(and(eq(envelopeCategories.ownerId, own), eq(envelopeCategories.categoryId, from)));
  else await tx.update(envelopeCategories).set({ categoryId: to }).where(and(eq(envelopeCategories.ownerId, own), eq(envelopeCategories.categoryId, from)));
  // favourites and saved views hold ids in their JSON (a UUID is unique: a plain replacement is exact)
  await tx.update(favorites).set({ template: sql`replace(${favorites.template}::text, ${from}, ${to})::jsonb` }).where(and(eq(favorites.ownerId, own), sql`${favorites.template}::text like ${`%${from}%`}`));
  await tx.update(savedViews).set({ config: sql`replace(${savedViews.config}::text, ${from}, ${to})::jsonb` }).where(and(eq(savedViews.ownerId, own), sql`${savedViews.config}::text like ${`%${from}%`}`));
}

async function moveAllocations(tx: FinTx, ctx: Ctx, from: string, to: string) {
  await moveReferences(tx, ctx, from, to);
  await tx
    .update(transactionAllocations)
    .set({ categoryId: to })
    .where(and(eq(transactionAllocations.ownerId, ctx.ownerId), eq(transactionAllocations.categoryId, from)));
  await tx
    .update(merchants)
    .set({ defaultCategoryId: to })
    .where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.defaultCategoryId, from)));
}

/**
 * Merges a category into another (same kind, same level). Refused as stale
 * if the preview the user confirmed no longer matches the data.
 */
export async function mergeCategories(
  db: FinDb,
  ctx: Ctx,
  sourceId: string,
  targetId: string,
  expected: Pick<CategoryMergePreview, "allocations" | "allocatedTotal">,
): Promise<CategoryMergePreview> {
  return inTransaction(db, async (tx) => {
    await tx
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.ownerId, ctx.ownerId), inArray(categories.id, [sourceId, targetId])))
      .for("no key update");
    const plan = await mergePlan(tx, ctx, sourceId, targetId);
    if (plan.allocations !== expected.allocations || plan.allocatedTotal !== expected.allocatedTotal) {
      throw new ServiceError("stale", "category changed since the preview");
    }
    const totalBefore = await ownerAllocatedTotal(tx, ctx);
    const now = new Date();
    for (const child of plan.children) {
      if (child.into) {
        await moveAllocations(tx, ctx, child.id, child.into);
        await tx
          .update(categories)
          .set({ mergedIntoId: child.into, archivedAt: now })
          .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, child.id)));
      } else {
        await tx.update(categories).set({ parentId: targetId }).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, child.id)));
      }
    }
    await moveAllocations(tx, ctx, sourceId, targetId);
    await tx
      .update(categories)
      .set({ mergedIntoId: targetId, archivedAt: now })
      .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, sourceId)));
    if ((await ownerAllocatedTotal(tx, ctx)) !== totalBefore) throw new Error("merge changed the allocated total");
    await audit(tx, ctx, { entity: "category", entityId: sourceId, action: "merge", after: plan, months: plan.months });
    return plan;
  });
}
