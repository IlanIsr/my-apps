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

import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { MERCHANT_KINDS, categories, dismissedDuplicates, importRules, merchantAliases, merchants, productLabels, receipts, recurringRuleVersions, stores, transactions } from "@/db/fin";
import { type DuplicateSuggestion, merchantDuplicates, pairKey } from "@/domain/duplicates";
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
  .object({
    name: label,
    kind: z.enum(MERCHANT_KINDS).default("other"),
    online: z.boolean().default(false),
    defaultCategoryId: uuid.nullable().default(null),
  })
  .strict();

export async function createMerchant(db: FinDb, ctx: Ctx, raw: z.input<typeof merchantInput>): Promise<MerchantRow> {
  const input = parse(merchantInput, raw);
  return inTransaction(db, async (tx) => {
    await assertCategory(tx, ctx, input.defaultCategoryId);
    const [row] = await tx
      .insert(merchants)
      .values({
        ownerId: ctx.ownerId,
        name: input.name,
        nameKey: keyOf(input.name),
        kind: input.kind,
        online: input.online,
        defaultCategoryId: input.defaultCategoryId,
      })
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
    // a renamed merchant keeps its old name as an alias, so statements keep matching
    if (input.name && keyOf(input.name) !== before.nameKey) {
      await tx
        .insert(merchantAliases)
        .values({ ownerId: ctx.ownerId, merchantId: id, alias: before.name, aliasKey: before.nameKey, source: "user" })
        .onConflictDoNothing();
    }
    await audit(tx, ctx, { entity: "merchant", entityId: id, action: "update", before, after: row });
    return row!;
  });
}

/**
 * Archives a merchant with its active stores (restored with it on
 * reactivation). Reactivating a merged merchant keeps the moved data in the
 * target.
 */
export async function setMerchantArchived(db: FinDb, ctx: Ctx, id: string, archived: boolean): Promise<MerchantRow> {
  return inTransaction(db, async (tx) => {
    const before = await ownedMerchant(tx, ctx, id);
    if (archived) {
      await tx
        .update(stores)
        .set({ archivedAt: new Date(), archivedWithMerchant: true })
        .where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.merchantId, id), isNull(stores.archivedAt)));
    } else {
      await tx
        .update(stores)
        .set({ archivedAt: null, archivedWithMerchant: false })
        .where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.merchantId, id), eq(stores.archivedWithMerchant, true), isNull(stores.mergedIntoId)));
    }
    const [row] = await tx
      .update(merchants)
      .set(archived ? { archivedAt: new Date() } : { archivedAt: null, mergedIntoId: null })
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

    // stores first: the composite FK cascades the merchant onto their transactions; a store whose
    // name the target already uses is renamed "name (source)" so both stay distinct
    const targetStores = await tx.select().from(stores).where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.merchantId, targetId)));
    const sourceStores = await tx.select().from(stores).where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.merchantId, sourceId)));
    for (const st of sourceStores) {
      const clash = targetStores.some((t) => t.nameKey === st.nameKey && !t.archivedAt && !t.mergedIntoId);
      const renamed = clash ? `${st.name} (${source.name})` : st.name;
      await tx
        .update(stores)
        .set({ merchantId: targetId, ...(clash ? { name: renamed, nameKey: keyOf(renamed) } : {}) })
        .where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.id, st.id)));
    }
    await tx
      .update(transactions)
      .set({ merchantId: targetId })
      .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.merchantId, sourceId), isNull(transactions.storeId)));
    await tx
      .update(merchantAliases)
      .set({ merchantId: targetId })
      .where(and(eq(merchantAliases.ownerId, ctx.ownerId), eq(merchantAliases.merchantId, sourceId)));
    // printed product labels learnt at the source: the target's own learning wins on a clash
    await tx.execute(sql`
      UPDATE fin.product_labels t SET uses = t.uses + s.uses, disabled = t.disabled AND s.disabled
        FROM fin.product_labels s
       WHERE t.owner_id = ${ctx.ownerId} AND s.owner_id = t.owner_id AND s.merchant_id = ${sourceId} AND t.merchant_id = ${targetId}
         AND t.label_key = s.label_key AND t.product_id = s.product_id`);
    await tx.execute(sql`
      DELETE FROM fin.product_labels s USING fin.product_labels t
       WHERE s.owner_id = ${ctx.ownerId} AND t.owner_id = s.owner_id AND s.merchant_id = ${sourceId} AND t.merchant_id = ${targetId}
         AND t.label_key = s.label_key AND t.product_id = s.product_id`);
    await tx
      .update(productLabels)
      .set({ merchantId: targetId })
      .where(and(eq(productLabels.ownerId, ctx.ownerId), eq(productLabels.merchantId, sourceId)));
    // REAL-045: what will act later follows too — a learned import rule or a recurring rule that named the source
    // would otherwise file its next operation under an archived, merged merchant
    await tx.update(importRules).set({ merchantId: targetId }).where(and(eq(importRules.ownerId, ctx.ownerId), eq(importRules.merchantId, sourceId)));
    await tx.update(recurringRuleVersions).set({ merchantId: targetId }).where(and(eq(recurringRuleVersions.ownerId, ctx.ownerId), eq(recurringRuleVersions.merchantId, sourceId)));
    await tx
      .insert(merchantAliases)
      .values({ ownerId: ctx.ownerId, merchantId: targetId, alias: source.name, aliasKey: source.nameKey, source: "user" })
      .onConflictDoNothing();
    // QA11-03: merchants merged earlier into the source now point to the target (merge chains of length 1)
    await tx
      .update(merchants)
      .set({ mergedIntoId: targetId })
      .where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.mergedIntoId, sourceId)));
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

/** "Unknown branch" is a display concept, never a store (spec §16.2). */
const FICTITIOUS = /inconnu|non précisé|non precise|unknown|לא ידוע/i;

export const storeInput = z
  .object({
    merchantId: uuid,
    name: label.refine((n) => !FICTITIOUS.test(n), "fictitious-store"),
    kind: z.enum(["physical", "online"]).default("physical"),
    address: z.string().trim().max(200).nullable().default(null),
  })
  .refine((s) => s.kind === "online" || !!s.address?.trim(), { path: ["address"], message: "address-required" })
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
  const input = parse(
    z
      .object({
        name: label.refine((n) => !FICTITIOUS.test(n), "fictitious-store").optional(),
        kind: z.enum(["physical", "online"]).optional(),
        address: z.string().trim().max(200).nullable().optional(),
      })
      .strict(),
    raw,
  );
  return inTransaction(db, async (tx) => {
    const before = await ownedStore(tx, ctx, id);
    if (before.mergedIntoId) throw new ServiceError("forbidden-state", "merged store");
    const kind = input.kind ?? before.kind;
    const address = input.address !== undefined ? input.address : before.address;
    if (kind === "physical" && !address?.trim()) throw new ServiceError("invalid", "address-required");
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
    if (!archived) {
      const m = await ownedMerchant(tx, ctx, before.merchantId);
      if (m.archivedAt) throw new ServiceError("forbidden-state", "reactivate the merchant first");
    }
    const [row] = await tx
      .update(stores)
      .set(archived ? { archivedAt: new Date() } : { archivedAt: null, archivedWithMerchant: false, mergedIntoId: null })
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
    const [clash] = await tx
      .select({ id: stores.id })
      .from(stores)
      .where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.merchantId, merchantId), eq(stores.nameKey, before.nameKey), isNull(stores.archivedAt)));
    if (clash) throw new ServiceError("conflict", "the target merchant already has a store with this name");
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
    if (source.merchantId !== target.merchantId) {
      throw new ServiceError("forbidden-state", "stores of different merchants: move the store first");
    }
    const impact = await storeImpact(tx, ctx, sourceId);
    if (impact.transactions !== expected.transactions || impact.transactionsTotal !== expected.transactionsTotal) {
      throw new ServiceError("stale", "store changed since the preview");
    }
    const targetBefore = await storeImpact(tx, ctx, targetId);
    await tx
      .update(transactions)
      .set({ storeId: targetId, merchantId: target.merchantId })
      .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.storeId, sourceId)));
    // receipts follow (their prices become the target store's observations; history kept on the merged row)
    await tx
      .update(receipts)
      .set({ storeId: targetId, merchantId: target.merchantId })
      .where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.storeId, sourceId)));
    // QA11-03: stores merged earlier into the source now point to the target (merge chains of length 1)
    await tx
      .update(stores)
      .set({ mergedIntoId: targetId })
      .where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.mergedIntoId, sourceId)));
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
  const [ms, ss, as, counts] = await Promise.all([
    db.select().from(merchants).where(eq(merchants.ownerId, ctx.ownerId)).orderBy(asc(merchants.name)),
    db.select().from(stores).where(eq(stores.ownerId, ctx.ownerId)).orderBy(asc(stores.name)),
    db.select().from(merchantAliases).where(eq(merchantAliases.ownerId, ctx.ownerId)).orderBy(asc(merchantAliases.alias)),
    db
      .select({ merchantId: transactions.merchantId, storeId: transactions.storeId, n: sql<string>`count(*)::text` })
      .from(transactions)
      .where(and(eq(transactions.ownerId, ctx.ownerId), sql`${transactions.merchantId} IS NOT NULL`))
      .groupBy(transactions.merchantId, transactions.storeId),
  ]);
  const byMerchant = new Map<string, number>();
  const byStore = new Map<string, number>();
  for (const c of counts) {
    byMerchant.set(c.merchantId!, (byMerchant.get(c.merchantId!) ?? 0) + Number(c.n));
    if (c.storeId) byStore.set(c.storeId, Number(c.n));
  }
  return ms.map((m) => ({
    merchant: m,
    transactions: byMerchant.get(m.id) ?? 0,
    stores: ss.filter((s) => s.merchantId === m.id).map((s) => ({ store: s, transactions: byStore.get(s.id) ?? 0 })),
    aliases: as.filter((a) => a.merchantId === m.id),
  }));
}

/** Probable duplicate merchants / stores, minus the pairs the user dismissed. */
export async function listDuplicateSuggestions(db: Executor, ctx: Ctx): Promise<DuplicateSuggestion[]> {
  const [ms, ss, as, dismissed] = await Promise.all([
    db.select().from(merchants).where(and(eq(merchants.ownerId, ctx.ownerId), isNull(merchants.mergedIntoId))),
    db.select().from(stores).where(and(eq(stores.ownerId, ctx.ownerId), isNull(stores.mergedIntoId))),
    db.select().from(merchantAliases).where(eq(merchantAliases.ownerId, ctx.ownerId)),
    db.select().from(dismissedDuplicates).where(and(eq(dismissedDuplicates.ownerId, ctx.ownerId), inArray(dismissedDuplicates.entity, ["merchant", "store"]))),
  ]);
  return merchantDuplicates(
    ms.map((m) => ({ id: m.id, name: m.name, archived: !!m.archivedAt, aliases: as.filter((a) => a.merchantId === m.id).map((a) => a.alias) })),
    ss.map((s) => ({ id: s.id, merchantId: s.merchantId, name: s.name, address: s.address, kind: s.kind, archived: !!s.archivedAt })),
    new Set(dismissed.map((d) => pairKey(d.entity, d.aId, d.bId))),
  );
}

/** "These are not duplicates": the pair is never suggested again (until reset). */
export async function dismissDuplicate(db: FinDb, ctx: Ctx, entity: "merchant" | "store", x: string, y: string): Promise<void> {
  const [aId, bId] = x < y ? [x, y] : [y, x];
  if (aId === bId) throw new ServiceError("invalid", "same record");
  await inTransaction(db, async (tx) => {
    if (entity === "merchant") {
      await ownedMerchant(tx, ctx, aId);
      await ownedMerchant(tx, ctx, bId);
    } else {
      await ownedStore(tx, ctx, aId);
      await ownedStore(tx, ctx, bId);
    }
    await tx.insert(dismissedDuplicates).values({ ownerId: ctx.ownerId, entity, aId, bId }).onConflictDoNothing();
    await audit(tx, ctx, { entity: `${entity}_duplicate`, entityId: `${aId}|${bId}`, action: "dismiss" });
  });
}

export const merchantEditorInput = merchantInput.extend({ aliases: z.array(label).max(50).default([]) });

/**
 * The merchant editor's save (design `msave`): fields and alias list in one
 * transaction. Aliases are unique across the owner's merchants; a rename
 * keeps the old name as an alias.
 */
export async function saveMerchant(
  db: FinDb,
  ctx: Ctx,
  id: string | null,
  raw: z.input<typeof merchantEditorInput>,
): Promise<MerchantRow> {
  const input = parse(merchantEditorInput, raw);
  return inTransaction(db, async (tx) => {
    await assertCategory(tx, ctx, input.defaultCategoryId);
    let row: MerchantRow;
    let before: MerchantRow | null = null;
    const fields = {
      name: input.name,
      nameKey: keyOf(input.name),
      kind: input.kind,
      online: input.online,
      defaultCategoryId: input.defaultCategoryId,
    };
    if (id) {
      before = await ownedMerchant(tx, ctx, id);
      if (before.mergedIntoId) throw new ServiceError("forbidden-state", "merged merchant");
      [row] = (await tx.update(merchants).set(fields).where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.id, id))).returning()) as [MerchantRow];
    } else {
      [row] = (await tx.insert(merchants).values({ ownerId: ctx.ownerId, ...fields }).returning()) as [MerchantRow];
    }
    const wanted = new Map(input.aliases.map((a) => [keyOf(a), a]));
    if (before && before.nameKey !== row.nameKey && !wanted.has(before.nameKey)) wanted.set(before.nameKey, before.name);
    wanted.delete(row.nameKey);
    const existing = await tx
      .select()
      .from(merchantAliases)
      .where(and(eq(merchantAliases.ownerId, ctx.ownerId), eq(merchantAliases.merchantId, row.id)));
    const gone = existing.filter((a) => !wanted.has(a.aliasKey)).map((a) => a.id);
    if (gone.length) await tx.delete(merchantAliases).where(and(eq(merchantAliases.ownerId, ctx.ownerId), inArray(merchantAliases.id, gone)));
    const have = new Set(existing.map((a) => a.aliasKey));
    const add = [...wanted].filter(([k]) => !have.has(k));
    if (add.length) {
      await tx
        .insert(merchantAliases)
        .values(add.map(([aliasKey, alias]) => ({ ownerId: ctx.ownerId, merchantId: row.id, alias, aliasKey, source: "user" as const })));
    }
    await audit(tx, ctx, { entity: "merchant", entityId: row.id, action: id ? "update" : "create", before, after: { ...row, aliases: [...wanted.values()] } });
    return row;
  });
}
