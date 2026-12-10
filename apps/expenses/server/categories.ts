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

import { createHash } from "node:crypto";

import { and, asc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { budgetVersions, budgets, categories, envelopeCategories, envelopes, favorites, monthClosings, importRules, merchants, products, receiptItems, receipts, recurringRuleVersions, savedViews, transactionAllocations, transactions } from "@/db/fin";
import { DEFAULT_CATEGORIES, nameKey } from "@/domain/references";
import { type BudgetChoice, type BudgetMergeResult, type BudgetSituation, type EnvelopeChoice, type EnvelopeSituation, budgetSituation, envelopeChoicesFor, envelopeSituation, fromMonth, mergedBudget, mergedEnvelope } from "@/domain/budget-merge";
import { type BudgetVersion, PACES, budgetLines, budgetTotals } from "@/domain/budgets";
import { planActiveIn, versionAt } from "@/domain/config-history";
import { type IsoDate, type IsoMonth, financialToday, monthOf } from "@/domain/dates";

import { STRUCTURAL_TOUCH, closingTouchImpact } from "@/domain/closing";

import { type Ctx, type Executor, type FinDb, type FinTx, ServiceError, audit, inTransaction } from "./core";
import { uuid } from "./validate";
import { maintenanceMode } from "@/lib/v1/maintenance";

export type CategoryRow = typeof categories.$inferSelect;

/** Creates the default categories the first time a user needs them (idempotent). */
export async function ensureDefaultCategories(db: FinDb, ctx: Ctx): Promise<void> {
  // P13-2: reading a page during maintenance writes nothing (a new user's first visit waits for the end of it)
  if (maintenanceMode() !== "off") return;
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

/**
 * A default category added after the owner was seeded (P-6: household appliances), translated by its key like the
 * others; idempotent — an owner who already has it (archived or not) keeps it as it is.
 */
export async function addDefaultCategory(db: FinDb, ctx: Ctx, key: string): Promise<CategoryRow> {
  const def = DEFAULT_CATEGORIES.find((c) => c.key === key);
  if (!def) throw new ServiceError("invalid", "default-key");
  return inTransaction(db, async (tx) => {
    const [had] = await tx.select().from(categories).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.defaultKey, key)));
    if (had) return had;
    const [last] = await tx.select({ position: sql<number>`coalesce(max(${categories.position}), -1)::int` }).from(categories).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.kind, def.kind)));
    const [row] = await tx
      .insert(categories)
      .values({ ownerId: ctx.ownerId, kind: def.kind, defaultKey: def.key, icon: def.icon, position: (last?.position ?? -1) + 1, fixedVariable: def.fixedVariable ?? "variable" })
      .returning();
    await audit(tx, ctx, { entity: "category", entityId: row!.id, action: "create", after: row });
    return row!;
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
  /** SET-06: the month the merge takes effect for budgets (earlier versions stay as they were). */
  month: IsoMonth;
  /** One pair per category merged (the source, and each sub-category joining a same-name one): its budget and envelope. */
  pairs: MergePair[];
  /** Budgeted total of the month (top-level budgets only, D-025 rule) before and after — null while a decision is missing. */
  budgeted: { before: number; after: number | null };
  /** Budgeted sub-categories that, moved under a budgeted target, count inside its budget (never added twice). */
  nested: { categoryId: string; amount: number }[];
  /** Closed months whose figures change (to revalidate), the later closed months re-checked automatically (D-025), and whether the change is structural (every closed month re-checked). */
  closed: { direct: IsoMonth[]; dependent: IsoMonth[]; structural: boolean };
  /** Decisions still missing (the merge is refused until they are made). */
  pending: string[];
  /** Fingerprint of everything the preview shows (data only, not the choices): a stale preview is refused. */
  token: string;
}

export interface MergePair {
  sourceId: string;
  targetId: string;
  budget: {
    situation: BudgetSituation;
    /** Versions in force from the merge month (the one at the month re-dated to it, then the later ones). */
    source: BudgetVersion[];
    target: BudgetVersion[];
    /** Versions before the merge month, kept as they are (both categories). */
    historyKept: number;
    /** The resulting budget (null: a conflict without a choice yet). */
    result: BudgetMergeResult | null;
    /** Conflict: what each choice gives. */
    options: { combine: BudgetMergeResult; keep_target: BudgetMergeResult } | null;
  };
  envelope: {
    situation: EnvelopeSituation;
    source: { id: string; name: string } | null;
    target: { id: string; name: string } | null;
    choices: EnvelopeChoice[];
    /** The envelope proposed for the target after the merge (undefined: a choice is missing). */
    result: { id: string; name: string } | null | undefined;
  };
}

export const mergeChoices = z
  .object({
    budgets: z
      .record(
        z.string(),
        z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("combine") }),
          z.object({ kind: z.literal("keep_target") }),
          z.object({ kind: z.literal("custom"), amount: z.number().int().nonnegative().safe(), pace: z.enum(PACES) }),
        ]),
      )
      .default({}),
    envelopes: z.record(z.string(), z.enum(["keep_target", "use_source", "none"])).default({}),
  })
  .strict()
  .default({ budgets: {}, envelopes: {} });
export type MergeChoices = z.output<typeof mergeChoices>;

async function mergePlan(db: Executor, ctx: Ctx, sourceId: string, targetId: string, today: IsoDate = financialToday(), choices: MergeChoices = { budgets: {}, envelopes: {} }): Promise<CategoryMergePreview> {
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
  const months = (r!.months ?? []).filter((m): m is string => !!m).sort();
  const month = monthOf(today);
  const pairList = [{ sourceId, targetId }, ...childMoves.filter((c) => c.into).map((c) => ({ sourceId: c.id, targetId: c.into! }))];
  const cfg = await mergeConfig(db, ctx, pairList, childMoves, month, choices);
  // the months the triggers will touch (QA11-07): moved allocations, past budget versions written, sub-categories re-parented
  const reparented = childMoves.some((c) => !c.into);
  const closed = await closedAffected(db, ctx, [...months, ...cfg.pastTouches, ...(reparented ? [STRUCTURAL_TOUCH] : [])]);
  const token = createHash("sha256")
    .update(JSON.stringify({ n: r!.n, total: r!.total, months, children: childMoves, refs: references, cfg: cfg.fingerprint }))
    .digest("hex")
    .slice(0, 32);
  return {
    month,
    pairs: cfg.pairs,
    budgeted: cfg.budgeted,
    nested: cfg.nested,
    closed,
    pending: cfg.pending,
    token,
    sourceId,
    targetId,
    transactions: Number(r!.tx),
    allocations: Number(r!.n),
    allocatedTotal: Number(r!.total),
    sharedTransactions: Number(shared!.n),
    months,
    merchantDefaults: merchantDefaults.length,
    references,
    children: childMoves,
  };
}

/** What merging `sourceId` into `targetId` would change (shown before confirmation). */
export async function previewCategoryMerge(db: Executor, ctx: Ctx, sourceId: string, targetId: string, today: IsoDate = financialToday(), rawChoices: unknown = {}): Promise<CategoryMergePreview> {
  return mergePlan(db, ctx, sourceId, targetId, today, parseChoices(rawChoices));
}

function parseChoices(raw: unknown): MergeChoices {
  const r = mergeChoices.safeParse(raw ?? {});
  if (!r.success) throw new ServiceError("invalid", "choices");
  return r.data;
}

/**
 * QA11-07 — the closed months the merge will invalidate, computed from the
 * same touches the database triggers receive (D-025, `closingTouchImpact`):
 * the months of the moved allocations, a budget version written in a past
 * month (an archived target budget ended at its archive month), and — a
 * sub-category moved under the target — the structural touch that marks every
 * closed month dependent (re-checked automatically). A category's
 * `merged_into_id` alone touches nothing (migration 0031).
 */
async function closedAffected(db: Executor, ctx: Ctx, touches: string[]): Promise<CategoryMergePreview["closed"]> {
  const structural = touches.includes(STRUCTURAL_TOUCH);
  if (!touches.length) return { direct: [], dependent: [], structural };
  const rows = await db
    .select({ month: monthClosings.month })
    .from(monthClosings)
    .where(and(eq(monthClosings.ownerId, ctx.ownerId), eq(monthClosings.status, "closed")));
  return { ...closingTouchImpact(touches, rows.map((x) => x.month)), structural };
}

type BudgetRow = { id: string; categoryId: string; archivedAt: Date | null; versions: BudgetVersion[] };

/** Budgets and envelope memberships of the merged pairs, the resulting budgets with the given choices, the budgeted totals. */
async function mergeConfig(db: Executor, ctx: Ctx, pairList: { sourceId: string; targetId: string }[], childMoves: { id: string; into: string | null }[], month: IsoMonth, choices: MergeChoices) {
  const own = ctx.ownerId;
  const [bRows, vRows, memberships, envs, cats] = await Promise.all([
    db.select().from(budgets).where(eq(budgets.ownerId, own)),
    db.select().from(budgetVersions).where(eq(budgetVersions.ownerId, own)).orderBy(asc(budgetVersions.effectiveMonth)),
    db.select().from(envelopeCategories).where(eq(envelopeCategories.ownerId, own)),
    db.select({ id: envelopes.id, name: envelopes.name }).from(envelopes).where(eq(envelopes.ownerId, own)),
    db.select({ id: categories.id, parentId: categories.parentId, mergedIntoId: categories.mergedIntoId }).from(categories).where(eq(categories.ownerId, own)),
  ]);
  const defs: BudgetRow[] = bRows.map((b) => ({
    id: b.id,
    categoryId: b.categoryId,
    archivedAt: b.archivedAt,
    versions: vRows.filter((v) => v.budgetId === b.id).map((v) => ({ effectiveMonth: v.effectiveMonth, amount: v.amount, pace: v.pace })),
  }));
  // a budget archived before the merge month no longer applies: it counts as none (its history stays)
  const live = (categoryId: string) => defs.find((d) => d.categoryId === categoryId && planActiveIn(d.archivedAt, month)) ?? null;
  const envOf = (categoryId: string) => {
    const m = memberships.find((x) => x.categoryId === categoryId);
    return m ? (envs.find((e) => e.id === m.envelopeId) ?? null) : null;
  };
  const pending: string[] = [];
  const pairs: MergePair[] = pairList.map(({ sourceId, targetId }) => {
    const sb = live(sourceId);
    const tb = live(targetId);
    const situation = budgetSituation(sb?.versions ?? null, tb?.versions ?? null, month);
    const choice: BudgetChoice | null = choices.budgets[sourceId] ?? null;
    let result: BudgetMergeResult | null = null;
    let options: MergePair["budget"]["options"] = null;
    if (situation === "conflict") {
      options = { combine: mergedBudget(sb!.versions, tb!.versions, month, { kind: "combine" }), keep_target: mergedBudget(sb!.versions, tb!.versions, month, { kind: "keep_target" }) };
      if (choice) result = mergedBudget(sb!.versions, tb!.versions, month, choice);
      else pending.push(`budget:${sourceId}`);
    } else result = mergedBudget(sb?.versions ?? null, tb?.versions ?? null, month, null);
    const se = envOf(sourceId);
    const te = envOf(targetId);
    const es = envelopeSituation(se?.id ?? null, te?.id ?? null);
    const allowed = envelopeChoicesFor(es);
    const ec = choices.envelopes[sourceId] ?? null;
    let envResult: MergePair["envelope"]["result"];
    if (allowed.length && !(ec && allowed.includes(ec))) {
      envResult = undefined;
      pending.push(`envelope:${sourceId}`);
    } else {
      const id = mergedEnvelope(se?.id ?? null, te?.id ?? null, allowed.length ? ec : null);
      envResult = id ? (envs.find((e) => e.id === id) ?? null) : null;
    }
    const history = [...(sb?.versions ?? []), ...(tb?.versions ?? [])].filter((v) => v.effectiveMonth < month).length;
    return {
      sourceId,
      targetId,
      budget: { situation, source: fromMonth(sb?.versions ?? null, month), target: fromMonth(tb?.versions ?? null, month), historyKept: history, result, options },
      envelope: { situation: es, source: se, target: te, choices: allowed, result: envResult },
    };
  });

  // budgeted total of the month, before and after (top-level budgets only: a child budget under a budgeted parent is inside it)
  const liveCats = cats.filter((c) => !c.mergedIntoId);
  const activeDefs = defs.filter((d) => planActiveIn(d.archivedAt, month));
  const before = budgetTotals(budgetLines(activeDefs, liveCats, month, new Map())).budgeted;
  let after: number | null = null;
  const nested: { categoryId: string; amount: number }[] = [];
  if (!pending.some((p) => p.startsWith("budget:"))) {
    const merged = new Set(pairList.map((p) => p.sourceId));
    const catsAfter = liveCats.filter((c) => !merged.has(c.id)).map((c) => ({ id: c.id, parentId: childMoves.some((m) => m.id === c.id && !m.into) ? pairList[0]!.targetId : c.parentId }));
    const defsAfter = activeDefs
      .filter((d) => !merged.has(d.categoryId))
      .map((d) => {
        const pair = pairs.find((p) => p.targetId === d.categoryId);
        return pair ? { ...d, versions: [...d.versions.filter((v) => v.effectiveMonth < month), ...pair.budget.result!.versions] } : d;
      });
    for (const p of pairs) {
      if (!defsAfter.some((d) => d.categoryId === p.targetId) && p.budget.result!.versions.length) defsAfter.push({ id: `new:${p.targetId}`, categoryId: p.targetId, archivedAt: null, versions: p.budget.result!.versions });
    }
    after = budgetTotals(budgetLines(defsAfter, catsAfter, month, new Map())).budgeted;
    const targetAmount = versionAt(defsAfter.find((d) => d.categoryId === pairList[0]!.targetId)?.versions ?? [], month)?.amount ?? null;
    if (targetAmount !== null) {
      for (const m of childMoves.filter((x) => !x.into)) {
        const a = versionAt(activeDefs.find((d) => d.categoryId === m.id)?.versions ?? [], month)?.amount ?? null;
        if (a !== null) nested.push({ categoryId: m.id, amount: a });
      }
    }
  }
  // QA11-07: a past month the merge writes a budget version in (an archived target budget ended at its archive month, as applyPairConfig does)
  const pastTouches: IsoMonth[] = [];
  for (const p of pairs) {
    const tdef = defs.find((d) => d.categoryId === p.targetId);
    if (!tdef?.archivedAt || !p.budget.result || JSON.stringify(p.budget.result.versions) === JSON.stringify(p.budget.target)) continue;
    const am = monthOf(financialToday(tdef.archivedAt));
    if (am < month && !tdef.versions.some((v) => v.effectiveMonth === am)) pastTouches.push(am);
  }
  const fingerprint = pairList.map(({ sourceId, targetId }) => ({
    s: defs.filter((d) => d.categoryId === sourceId || d.categoryId === targetId).map((d) => ({ c: d.categoryId, a: d.archivedAt?.toISOString() ?? null, v: d.versions })),
    e: [envOf(sourceId)?.id ?? null, envOf(targetId)?.id ?? null],
  }));
  return { pairs, pending, budgeted: { before, after }, nested, pastTouches, fingerprint: { month, pairs: fingerprint, kids: childMoves.map((m) => versionAt(defs.find((d) => d.categoryId === m.id)?.versions ?? [], month)?.amount ?? null) } };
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
 * SET-06: the pair's budget and envelope as decided in the preview. The
 * target's versions from the merge month are replaced by the result (earlier
 * versions untouched); the source's budget ends at the merge month (archived,
 * versions kept); the envelope proposed for the target is set. Nothing else —
 * envelope allocations, savings, goals — is touched. Audited.
 */
async function applyPairConfig(tx: FinTx, ctx: Ctx, pair: MergePair, month: IsoMonth, now: Date) {
  const own = ctx.ownerId;
  const [sb] = await tx.select().from(budgets).where(and(eq(budgets.ownerId, own), eq(budgets.categoryId, pair.sourceId))).for("update");
  let [tb] = await tx.select().from(budgets).where(and(eq(budgets.ownerId, own), eq(budgets.categoryId, pair.targetId))).for("update");
  const result = pair.budget.result!;
  const unchanged = JSON.stringify(result.versions) === JSON.stringify(pair.budget.target);
  if (!unchanged) {
    const reason = "category merge";
    if (!tb) {
      [tb] = await tx.insert(budgets).values({ ownerId: own, categoryId: pair.targetId }).returning();
    } else if (tb.archivedAt) {
      // an archived target budget: end it explicitly at its archive month so the months in between stay without budget
      const am = monthOf(financialToday(tb.archivedAt));
      const [atArchive] = await tx.select().from(budgetVersions).where(and(eq(budgetVersions.ownerId, own), eq(budgetVersions.budgetId, tb.id), eq(budgetVersions.effectiveMonth, am)));
      if (!atArchive && am < month) await tx.insert(budgetVersions).values({ ownerId: own, budgetId: tb.id, effectiveMonth: am, amount: null, pace: "linear", reason });
      await tx.update(budgets).set({ archivedAt: null }).where(eq(budgets.id, tb.id));
    }
    const before = await tx.select().from(budgetVersions).where(and(eq(budgetVersions.ownerId, own), eq(budgetVersions.budgetId, tb!.id), gte(budgetVersions.effectiveMonth, month)));
    await tx.delete(budgetVersions).where(and(eq(budgetVersions.ownerId, own), eq(budgetVersions.budgetId, tb!.id), gte(budgetVersions.effectiveMonth, month)));
    if (result.versions.length) await tx.insert(budgetVersions).values(result.versions.map((v) => ({ ownerId: own, budgetId: tb!.id, effectiveMonth: v.effectiveMonth, amount: v.amount, pace: v.pace, reason })));
    await audit(tx, ctx, { entity: "budget", entityId: tb!.id, action: "merge", before: { versions: before, source: pair.budget.source }, after: { situation: pair.budget.situation, versions: result.versions, notApplied: result.notApplied, stillScheduled: result.stillScheduled }, months: [month] });
  }
  if (sb && !sb.archivedAt) {
    // the source's budget ends exactly at the merge month (never applies together with the result in that month)
    const endsAt = monthOf(financialToday(now)) === month ? now : new Date(`${month}-01T12:00:00Z`);
    await tx.update(budgets).set({ archivedAt: endsAt }).where(eq(budgets.id, sb.id));
    await audit(tx, ctx, { entity: "budget", entityId: sb.id, action: "archive", after: { reason: "category merge", into: pair.targetId }, months: [month] });
  }
  // envelope proposed at entry (membership): one per category at most
  const env = pair.envelope;
  if (env.situation !== "none" && env.situation !== "target_only") {
    await tx.delete(envelopeCategories).where(and(eq(envelopeCategories.ownerId, own), eq(envelopeCategories.categoryId, pair.sourceId)));
    if (env.situation !== "same") {
      const want = env.result?.id ?? null;
      if (want !== (env.target?.id ?? null)) {
        await tx.delete(envelopeCategories).where(and(eq(envelopeCategories.ownerId, own), eq(envelopeCategories.categoryId, pair.targetId)));
        if (want) await tx.insert(envelopeCategories).values({ ownerId: own, envelopeId: want, categoryId: pair.targetId });
      }
      await audit(tx, ctx, { entity: "envelope_membership", entityId: pair.targetId, action: "merge", before: { source: env.source?.id ?? null, target: env.target?.id ?? null }, after: { target: want } });
    }
  }
}

/** Categories already merged into `from` are re-pointed to `to` (merge chains of length 1, DB trigger `check_merge_target`). */
async function repointMerged(tx: Executor, ctx: Ctx, from: string, to: string): Promise<string[]> {
  const rows = await tx
    .update(categories)
    .set({ mergedIntoId: to })
    .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.mergedIntoId, from)))
    .returning({ id: categories.id });
  return rows.map((r) => r.id);
}

/**
 * Merges a category into another (same kind, same level), with the budget
 * and envelope decisions of the preview. Refused as stale if the data shown
 * in the preview changed (fingerprint), and refused while a decision is
 * missing. One transaction; allocated total conserved.
 */
export async function mergeCategories(
  db: FinDb,
  ctx: Ctx,
  sourceId: string,
  targetId: string,
  expected: { token: string },
  rawChoices: unknown = {},
  today: IsoDate = financialToday(),
): Promise<CategoryMergePreview> {
  const choices = parseChoices(rawChoices);
  return inTransaction(db, async (tx) => {
    await tx
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.ownerId, ctx.ownerId), inArray(categories.id, [sourceId, targetId])))
      .for("no key update");
    const plan = await mergePlan(tx, ctx, sourceId, targetId, today, choices);
    if (plan.token !== expected.token) throw new ServiceError("stale", "category changed since the preview");
    if (plan.pending.length) throw new ServiceError("invalid", `decision required: ${plan.pending.join(", ")}`);
    const totalBefore = await ownerAllocatedTotal(tx, ctx);
    const now = new Date();
    for (const pair of [...plan.pairs.slice(1), plan.pairs[0]!]) await applyPairConfig(tx, ctx, pair, plan.month, now);
    for (const child of plan.children) {
      if (child.into) {
        await moveAllocations(tx, ctx, child.id, child.into);
        await repointMerged(tx, ctx, child.id, child.into);
        await tx
          .update(categories)
          .set({ mergedIntoId: child.into, archivedAt: now })
          .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, child.id)));
      } else {
        await tx.update(categories).set({ parentId: targetId }).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, child.id)));
      }
    }
    await moveAllocations(tx, ctx, sourceId, targetId);
    // QA11-03: categories merged earlier into the source now point to the target (merge chains stay of length 1)
    const repointed = await repointMerged(tx, ctx, sourceId, targetId);
    await tx
      .update(categories)
      .set({ mergedIntoId: targetId, archivedAt: now })
      .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, sourceId)));
    if ((await ownerAllocatedTotal(tx, ctx)) !== totalBefore) throw new Error("merge changed the allocated total");
    // the preview fingerprint is a concurrency check, not audit content (QA11-10)
    const audited: Partial<CategoryMergePreview> = { ...plan };
    delete audited.token;
    await audit(tx, ctx, { entity: "category", entityId: sourceId, action: "merge", after: { ...audited, choices, repointed }, months: plan.months });
    return plan;
  });
}
