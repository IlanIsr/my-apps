/**
 * Merchants, aliases and stores (spec §16.1–16.3, design §9).
 *
 * A merchant is the brand (Rami Levy); a store is one real point of sale of
 * one merchant (Rami Levy · Talpiot) — never invented: an unknown branch is
 * a display concept, not a row. Merges archive the source with a pointer to
 * the target and move every reference; moving a store to another merchant
 * carries its transactions along (FK `ON UPDATE CASCADE`).
 */
import "server-only";

import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { categories, merchantAliases, merchants, stores, transactions } from "@/db/fin";
import { nameKey } from "@/domain/references";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { uuid } from "./validate";

export type MerchantRow = typeof merchants.$inferSelect;
export type AliasRow = typeof merchantAliases.$inferSelect;
export type StoreRow = typeof stores.$inferSelect;

const label = z.string().trim().min(1).max(80);

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}

function keyOf(text: string): string {
  const k = nameKey(text);
  if (!k) throw new ServiceError("invalid", "name");
  return k;
}

async function ownedMerchant(db: Executor, ctx: Ctx, id: string): Promise<MerchantRow> {
  const [m] = await db.select().from(merchants).where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.id, id)));
  if (!m) throw new ServiceError("not-found", "merchant");
  return m;
}

async function ownedStore(db: Executor, ctx: Ctx, id: string): Promise<StoreRow> {
  const [s] = await db.select().from(stores).where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.id, id)));
  if (!s) throw new ServiceError("not-found", "store");
  return s;
}

async function assertCategory(db: Executor, ctx: Ctx, id: string | null | undefined) {
  if (!id) return;
  const [c] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, id)));
  if (!c) throw new ServiceError("invalid-reference", "category");
}

// ── merchants ────────────────────────────────────────────────────────────────

export const merchantInput = z
  .object({ name: label, defaultCategoryId: uuid.nullable().default(null) })
  .strict();

export async function createMerchant(db: FinDb, ctx: Ctx, raw: z.input<typeof merchantInput>): Promise<MerchantRow> {
  const input = parse(merchantInput, raw);
  return inTransaction(db, async (tx) => {
    await assertCategory(tx, ctx, input.defaultCategoryId);
    const [row] = await tx
      .insert(merchants)
      .values({ ownerId: ctx.ownerId, name: input.name, nameKey: keyOf(input.name), defaultCategoryId: input.defaultCategoryId })
      .returning();
    await audit(tx, ctx, { entity: "merchant", entityId: row!.id, action: "create", after: row });
    return row!;
  });
}

export async function updateMerchant(
  db: FinDb,
  ctx: Ctx,
  id: string,
  raw: Partial<z.input<typeof merchantInput>>,
): Promise<MerchantRow> {
  const input = parse(merchantInput.partial(), raw);
  return inTransaction(db, async (tx) => {
    const before = await ownedMerchant(tx, ctx, id);
    if (before.mergedIntoId) throw new ServiceError("forbidden-state", "merged merchant");
    await assertCategory(tx, ctx, input.defaultCategoryId);
    const [row] = await tx
      .update(merchants)
      .set({ ...input, ...(input.name ? { nameKey: keyOf(input.name) } : {}) })
      .where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.id, id)))
      .returning();
    await audit(tx, ctx, { entity: "merchant", entityId: id, action: "update", before, after: row });
    return row!;
  });
}

export async function setMerchantArchived(db: FinDb, ctx: Ctx, id: string, archived: boolean): Promise<MerchantRow> {
  return inTransaction(db, async (tx) => {
    const before = await ownedMerchant(tx, ctx, id);
    const [row] = await tx
      .update(merchants)
      .set({ archivedAt: archived ? new Date() : null })
      .where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.id, id)))
      .returning();
    await audit(tx, ctx, { entity: "merchant", entityId: id, action: archived ? "archive" : "unarchive", before, after: row });
    return row!;
  });
}

/** Adds another name the merchant appears under (another language, a statement label). */
export async function addMerchantAlias(db: FinDb, ctx: Ctx, merchantId: string, alias: string): Promise<AliasRow> {
  const text = parse(label, alias);
  return inTransaction(db, async (tx) => {
    const m = await ownedMerchant(tx, ctx, merchantId);
    if (m.mergedIntoId) throw new ServiceError("forbidden-state", "merged merchant");
    const [row] = await tx
      .insert(merchantAliases)
      .values({ ownerId: ctx.ownerId, merchantId, alias: text, aliasKey: keyOf(text), source: "user" })
      .returning();
    await audit(tx, ctx, { entity: "merchant_alias", entityId: row!.id, action: "create", after: row });
    return row!;
  });
}

export async function removeMerchantAlias(db: FinDb, ctx: Ctx, aliasId: string): Promise<void> {
  await inTransaction(db, async (tx) => {
    const [before] = await tx
      .delete(merchantAliases)
      .where(and(eq(merchantAliases.ownerId, ctx.ownerId), eq(merchantAliases.id, aliasId)))
      .returning();
    if (!before) throw new ServiceError("not-found", "alias");
    await audit(tx, ctx, { entity: "merchant_alias", entityId: aliasId, action: "delete", before });
  });
}

/**
 * The active merchant a name refers to — by its own name or an alias,
 * following merges — or null. Used by quick add and imports.
 */
export async function findMerchantByName(db: Executor, ctx: Ctx, text: string): Promise<MerchantRow | null> {
  const key = nameKey(text);
  if (!key) return null;
  const [direct] = await db
    .select()
    .from(merchants)
    .where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.nameKey, key), isNull(merchants.mergedIntoId)))
    .orderBy(asc(merchants.archivedAt));
  if (direct) return direct;
  const [alias] = await db
    .select({ merchantId: merchantAliases.merchantId })
    .from(merchantAliases)
    .where(and(eq(merchantAliases.ownerId, ctx.ownerId), eq(merchantAliases.aliasKey, key)));
  if (!alias) return null;
  let m = await ownedMerchant(db, ctx, alias.merchantId);
  if (m.mergedIntoId) m = await ownedMerchant(db, ctx, m.mergedIntoId);
  return m;
}

export interface MerchantMergePreview {
  sourceId: string;
  targetId: string;
  /** Transactions re-assigned to the target (directly or through their store). */
  transactions: number;
  transactionsTotal: number;
  stores: number;
  aliases: number;
}

async function merchantImpact(db: Executor, ctx: Ctx, merchantId: string) {
  const [r] = await db
    .select({ n: sql<string>`count(*)::text`, total: sql<string>`coalesce(sum(${transactions.amount}), 0)::text` })
    .from(transactions)
    .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.merchantId, merchantId)));
  return { n: Number(r!.n), total: Number(r!.total) };
}

export async function previewMerchantMerge(db: Executor, ctx: Ctx, sourceId: string, targetId: string): Promise<MerchantMergePreview> {
  if (sourceId === targetId) throw new ServiceError("invalid", "a merchant cannot be merged into itself");
  const [source, target] = await Promise.all([ownedMerchant(db, ctx, sourceId), ownedMerchant(db, ctx, targetId)]);
  if (source.mergedIntoId || target.mergedIntoId) throw new ServiceError("forbidden-state", "already merged");
  const impact = await merchantImpact(db, ctx, sourceId);
  const [s] = await db
    .select({ n: sql<string>`count(*)::text` })
    .from(stores)
    .where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.merchantId, sourceId)));
  const [a] = await db
    .select({ n: sql<string>`count(*)::text` })
    .from(merchantAliases)
    .where(and(eq(merchantAliases.ownerId, ctx.ownerId), eq(merchantAliases.merchantId, sourceId)));
  return { sourceId, targetId, transactions: impact.n, transactionsTotal: impact.total, stores: Number(s!.n), aliases: Number(a!.n) };
}

/**
 * Merges a merchant into another: its stores (with their transactions), its
 * store-less transactions and its aliases move to the target; its own name
 * becomes an alias of the target (statements keep matching); the source is
 * archived with a pointer. Refused as stale if the preview changed.
 */
export async function mergeMerchants(
  db: FinDb,
  ctx: Ctx,
  sourceId: string,
  targetId: string,
  expected: Pick<MerchantMergePreview, "transactions" | "transactionsTotal">,
): Promise<MerchantMergePreview> {
  return inTransaction(db, async (tx) => {
    await tx
      .select({ id: merchants.id })
      .from(merchants)
      .where(and(eq(merchants.ownerId, ctx.ownerId), or(eq(merchants.id, sourceId), eq(merchants.id, targetId))))
      .for("no key update");
    const preview = await previewMerchantMerge(tx, ctx, sourceId, targetId);
    if (preview.transactions !== expected.transactions || preview.transactionsTotal !== expected.transactionsTotal) {
      throw new ServiceError("stale", "merchant changed since the preview");
    }
    const source = await ownedMerchant(tx, ctx, sourceId);
    const targetBefore = await merchantImpact(tx, ctx, targetId);

    // stores first: the composite FK cascades the merchant onto their transactions
    await tx
      .update(stores)
      .set({ merchantId: targetId })
      .where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.merchantId, sourceId)));
    await tx
      .update(transactions)
      .set({ merchantId: targetId })
      .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.merchantId, sourceId), isNull(transactions.storeId)));
    await tx
      .update(merchantAliases)
      .set({ merchantId: targetId })
      .where(and(eq(merchantAliases.ownerId, ctx.ownerId), eq(merchantAliases.merchantId, sourceId)));
    await tx
      .insert(merchantAliases)
      .values({ ownerId: ctx.ownerId, merchantId: targetId, alias: source.name, aliasKey: source.nameKey, source: "user" })
      .onConflictDoNothing();
    await tx
      .update(merchants)
      .set({ mergedIntoId: targetId, archivedAt: new Date() })
      .where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.id, sourceId)));

    const after = await merchantImpact(tx, ctx, targetId);
    if (after.n !== targetBefore.n + preview.transactions || after.total !== targetBefore.total + preview.transactionsTotal) {
      throw new Error("merchant merge did not conserve transactions");
    }
    await audit(tx, ctx, { entity: "merchant", entityId: sourceId, action: "merge", after: preview });
    return preview;
  });
}

// ── stores ───────────────────────────────────────────────────────────────────

export const storeInput = z
  .object({
    merchantId: uuid,
    name: label,
    kind: z.enum(["physical", "online"]).default("physical"),
    address: z.string().trim().max(200).nullable().default(null),
  })
  .strict();

export async function createStore(db: FinDb, ctx: Ctx, raw: z.input<typeof storeInput>): Promise<StoreRow> {
  const input = parse(storeInput, raw);
  return inTransaction(db, async (tx) => {
    const m = await ownedMerchant(tx, ctx, input.merchantId);
    if (m.mergedIntoId) throw new ServiceError("forbidden-state", "merged merchant");
    const [row] = await tx
      .insert(stores)
      .values({ ownerId: ctx.ownerId, merchantId: input.merchantId, name: input.name, nameKey: keyOf(input.name), kind: input.kind, address: input.address || null })
      .returning();
    await audit(tx, ctx, { entity: "store", entityId: row!.id, action: "create", after: row });
    return row!;
  });
}

export async function updateStore(
  db: FinDb,
  ctx: Ctx,
  id: string,
  raw: { name?: string; kind?: "physical" | "online"; address?: string | null },
): Promise<StoreRow> {
  const input = parse(storeInput.pick({ name: true, kind: true, address: true }).partial(), raw);
  return inTransaction(db, async (tx) => {
    const before = await ownedStore(tx, ctx, id);
    if (before.mergedIntoId) throw new ServiceError("forbidden-state", "merged store");
    const [row] = await tx
      .update(stores)
      .set({ ...input, ...(input.name ? { nameKey: keyOf(input.name) } : {}) })
      .where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.id, id)))
      .returning();
    await audit(tx, ctx, { entity: "store", entityId: id, action: "update", before, after: row });
    return row!;
  });
}

export async function setStoreArchived(db: FinDb, ctx: Ctx, id: string, archived: boolean): Promise<StoreRow> {
  return inTransaction(db, async (tx) => {
    const before = await ownedStore(tx, ctx, id);
    const [row] = await tx
      .update(stores)
      .set({ archivedAt: archived ? new Date() : null })
      .where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.id, id)))
      .returning();
    await audit(tx, ctx, { entity: "store", entityId: id, action: archived ? "archive" : "unarchive", before, after: row });
    return row!;
  });
}

async function storeImpact(db: Executor, ctx: Ctx, storeId: string) {
  const [r] = await db
    .select({ n: sql<string>`count(*)::text`, total: sql<string>`coalesce(sum(${transactions.amount}), 0)::text` })
    .from(transactions)
    .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.storeId, storeId)));
  return { transactions: Number(r!.n), transactionsTotal: Number(r!.total) };
}

export interface StoreImpact {
  transactions: number;
  transactionsTotal: number;
}

export async function previewStoreChange(db: Executor, ctx: Ctx, storeId: string): Promise<StoreImpact> {
  await ownedStore(db, ctx, storeId);
  return storeImpact(db, ctx, storeId);
}

/** Moves a store under another merchant; its transactions follow (same store, new merchant). */
export async function moveStore(db: FinDb, ctx: Ctx, storeId: string, merchantId: string, expected: StoreImpact): Promise<StoreRow> {
  return inTransaction(db, async (tx) => {
    await tx.select({ id: stores.id }).from(stores).where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.id, storeId))).for("no key update");
    const before = await ownedStore(tx, ctx, storeId);
    const m = await ownedMerchant(tx, ctx, merchantId);
    if (m.mergedIntoId || before.mergedIntoId) throw new ServiceError("forbidden-state", "merged");
    const impact = await storeImpact(tx, ctx, storeId);
    if (impact.transactions !== expected.transactions || impact.transactionsTotal !== expected.transactionsTotal) {
      throw new ServiceError("stale", "store changed since the preview");
    }
    const [row] = await tx
      .update(stores)
      .set({ merchantId })
      .where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.id, storeId)))
      .returning();
    await audit(tx, ctx, { entity: "store", entityId: storeId, action: "move", before, after: { store: row, impact } });
    return row!;
  });
}

/** Merges a store into another (same or other merchant): its transactions move to the target store. */
export async function mergeStores(db: FinDb, ctx: Ctx, sourceId: string, targetId: string, expected: StoreImpact): Promise<StoreImpact> {
  if (sourceId === targetId) throw new ServiceError("invalid", "a store cannot be merged into itself");
  return inTransaction(db, async (tx) => {
    await tx
      .select({ id: stores.id })
      .from(stores)
      .where(and(eq(stores.ownerId, ctx.ownerId), or(eq(stores.id, sourceId), eq(stores.id, targetId))))
      .for("no key update");
    const [source, target] = await Promise.all([ownedStore(tx, ctx, sourceId), ownedStore(tx, ctx, targetId)]);
    if (source.mergedIntoId || target.mergedIntoId) throw new ServiceError("forbidden-state", "already merged");
    const impact = await storeImpact(tx, ctx, sourceId);
    if (impact.transactions !== expected.transactions || impact.transactionsTotal !== expected.transactionsTotal) {
      throw new ServiceError("stale", "store changed since the preview");
    }
    const targetBefore = await storeImpact(tx, ctx, targetId);
    await tx
      .update(transactions)
      .set({ storeId: targetId, merchantId: target.merchantId })
      .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.storeId, sourceId)));
    await tx
      .update(stores)
      .set({ mergedIntoId: targetId, archivedAt: new Date() })
      .where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.id, sourceId)));
    const after = await storeImpact(tx, ctx, targetId);
    if (after.transactions !== targetBefore.transactions + impact.transactions || after.transactionsTotal !== targetBefore.transactionsTotal + impact.transactionsTotal) {
      throw new Error("store merge did not conserve transactions");
    }
    await audit(tx, ctx, { entity: "store", entityId: sourceId, action: "merge", after: { targetId, impact } });
    return impact;
  });
}

export async function listMerchantsWithStores(db: Executor, ctx: Ctx) {
  const [ms, ss, as] = await Promise.all([
    db.select().from(merchants).where(eq(merchants.ownerId, ctx.ownerId)).orderBy(asc(merchants.name)),
    db.select().from(stores).where(eq(stores.ownerId, ctx.ownerId)).orderBy(asc(stores.name)),
    db.select().from(merchantAliases).where(eq(merchantAliases.ownerId, ctx.ownerId)).orderBy(asc(merchantAliases.alias)),
  ]);
  return ms.map((m) => ({
    merchant: m,
    stores: ss.filter((s) => s.merchantId === m.id),
    aliases: as.filter((a) => a.merchantId === m.id),
  }));
}
