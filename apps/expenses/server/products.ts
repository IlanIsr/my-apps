/**
 * Products, barcodes, printed labels, equivalence groups, duplicates and
 * merges (spec §16.4–16.6). Every function is scoped to `ctx.ownerId`.
 *
 * - A product's default expense category only applies to purchases saved
 *   after the change: finalised receipt items keep their frozen category.
 * - Merging moves every receipt item, barcode, label and shopping-list row
 *   onto the kept product in one transaction; the merged product stays as a
 *   `merged_into` record (history), its rejected duplicate pairs follow it.
 */

import "server-only";

import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { categories, dismissedDuplicates, equivalenceGroups, productBarcodes, productLabels, products, receiptItems, shoppingItems } from "@/db/fin";
import { AISLES, type ProductLite, productDuplicates } from "@/domain/products";
import { nameKey } from "@/domain/references";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";

export type ProductRow = typeof products.$inferSelect;

export const barcodeSchema = z.string().regex(/^[0-9]{3,32}$/);

export const productInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    unit: z.enum(["unit", "kg"]).default("unit"),
    aisle: z.enum(AISLES).nullable().default(null),
    defaultCategoryId: z.uuid().nullable().default(null),
    contentMilli: z.int().min(1).max(1_000_000).nullable().default(null),
    contentUnit: z.enum(["l", "kg"]).nullable().default(null),
    barcodes: z.array(barcodeSchema).max(10).default([]),
  })
  .strict()
  .refine((p) => (p.contentMilli === null) === (p.contentUnit === null) && (p.contentMilli === null || p.unit === "unit"), { path: ["contentMilli"], message: "content" });
export type ProductInput = z.input<typeof productInput>;

async function checkCategory(db: Executor, ctx: Ctx, id: string | null) {
  if (!id) return;
  const [c] = await db.select({ kind: categories.kind }).from(categories).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, id)));
  if (!c) throw new ServiceError("invalid-reference", "category");
  if (c.kind !== "expense") throw new ServiceError("invalid", "category-kind");
}

async function claimBarcodes(db: Executor, ctx: Ctx, productId: string, codes: readonly string[]) {
  if (!codes.length) return;
  const taken = await db
    .select()
    .from(productBarcodes)
    .where(and(eq(productBarcodes.ownerId, ctx.ownerId), inArray(productBarcodes.barcode, [...codes])));
  // per-owner uniqueness (legacy rule): a barcode already on another product is refused, never moved silently
  if (taken.some((b) => b.productId !== productId)) throw new ServiceError("conflict", "barcode-taken");
  await db
    .insert(productBarcodes)
    .values(codes.map((barcode) => ({ ownerId: ctx.ownerId, barcode, productId })))
    .onConflictDoNothing();
}

/** Creates a product (inside the caller's transaction). */
export async function insertProduct(db: Executor, ctx: Ctx, raw: ProductInput): Promise<ProductRow> {
  const p = productInput.parse(raw);
  await checkCategory(db, ctx, p.defaultCategoryId);
  const [row] = await db
    .insert(products)
    .values({ ownerId: ctx.ownerId, name: p.name, nameKey: nameKey(p.name), unit: p.unit, aisle: p.aisle, defaultCategoryId: p.defaultCategoryId, contentMilli: p.contentMilli, contentUnit: p.contentUnit })
    .returning();
  await claimBarcodes(db, ctx, row!.id, p.barcodes);
  await audit(db, ctx, { entity: "product", entityId: row!.id, action: "create", after: p });
  return row!;
}

export async function createProduct(db: FinDb, ctx: Ctx, raw: ProductInput): Promise<ProductRow> {
  return inTransaction(db, (tx) => insertProduct(tx, ctx, raw));
}

/**
 * Edits a product. Changing its default category never touches past
 * purchases (their category is frozen on the receipt items and allocations).
 */
export async function updateProduct(db: FinDb, ctx: Ctx, id: string, expectedRevision: number, raw: ProductInput): Promise<ProductRow> {
  const p = productInput.parse(raw);
  return inTransaction(db, async (tx) => {
    const [before] = await tx.select().from(products).where(and(eq(products.ownerId, ctx.ownerId), eq(products.id, id))).for("update");
    if (!before) throw new ServiceError("not-found", "product");
    if (before.mergedIntoId) throw new ServiceError("forbidden-state", "merged");
    if (before.revision !== expectedRevision) throw new ServiceError("stale", "product");
    await checkCategory(tx, ctx, p.defaultCategoryId);
    const [row] = await tx
      .update(products)
      .set({ name: p.name, nameKey: nameKey(p.name), unit: p.unit, aisle: p.aisle, defaultCategoryId: p.defaultCategoryId, contentMilli: p.contentMilli, contentUnit: p.contentUnit })
      .where(and(eq(products.ownerId, ctx.ownerId), eq(products.id, id)))
      .returning();
    const had = await tx.select({ barcode: productBarcodes.barcode }).from(productBarcodes).where(and(eq(productBarcodes.ownerId, ctx.ownerId), eq(productBarcodes.productId, id)));
    const removed = had.map((b) => b.barcode).filter((b) => !p.barcodes.includes(b));
    if (removed.length) await tx.delete(productBarcodes).where(and(eq(productBarcodes.ownerId, ctx.ownerId), inArray(productBarcodes.barcode, removed)));
    await claimBarcodes(tx, ctx, id, p.barcodes);
    await audit(tx, ctx, { entity: "product", entityId: id, action: "update", before: { ...before, barcodes: had.map((b) => b.barcode) }, after: p });
    return row!;
  });
}

export async function setProductArchived(db: FinDb, ctx: Ctx, id: string, archived: boolean): Promise<void> {
  await inTransaction(db, async (tx) => {
    const [row] = await tx
      .update(products)
      .set({ archivedAt: archived ? new Date() : null })
      .where(and(eq(products.ownerId, ctx.ownerId), eq(products.id, id), isNull(products.mergedIntoId)))
      .returning({ id: products.id });
    if (!row) throw new ServiceError("not-found", "product");
    await audit(tx, ctx, { entity: "product", entityId: id, action: archived ? "archive" : "restore" });
  });
}

export interface ProductMatch {
  productId: string;
  by: "barcode" | "label" | "name";
}

/**
 * The product a printed line most probably is: its barcode, else the label
 * learned at this merchant, else an exact (normalised) name. A suggestion the
 * user confirms — uncertain lines stay flagged.
 */
export async function matchProducts(db: Executor, ctx: Ctx, merchantId: string | null, lines: readonly { barcode: string | null; label: string }[]): Promise<(ProductMatch | null)[]> {
  const codes = [...new Set(lines.flatMap((l) => (l.barcode ? [l.barcode] : [])))];
  const keys = [...new Set(lines.map((l) => nameKey(l.label)).filter(Boolean))];
  const [byCode, byLabel, byName] = await Promise.all([
    codes.length ? db.select().from(productBarcodes).where(and(eq(productBarcodes.ownerId, ctx.ownerId), inArray(productBarcodes.barcode, codes))) : [],
    merchantId && keys.length
      ? db.select().from(productLabels).where(and(eq(productLabels.ownerId, ctx.ownerId), eq(productLabels.merchantId, merchantId), inArray(productLabels.labelKey, keys)))
      : [],
    keys.length
      ? db
          .select({ id: products.id, nameKey: products.nameKey })
          .from(products)
          .where(and(eq(products.ownerId, ctx.ownerId), inArray(products.nameKey, keys), isNull(products.mergedIntoId), isNull(products.archivedAt)))
          .orderBy(asc(products.createdAt))
      : [],
  ]);
  return lines.map((l) => {
    const c = l.barcode ? byCode.find((b) => b.barcode === l.barcode) : undefined;
    if (c) return { productId: c.productId, by: "barcode" };
    const k = nameKey(l.label);
    const lb = byLabel.find((x) => x.labelKey === k);
    if (lb) return { productId: lb.productId, by: "label" };
    const n = byName.find((x) => x.nameKey === k);
    return n ? { productId: n.id, by: "name" } : null;
  });
}

/** Remembers how a merchant prints a product, for the next receipts. */
export async function learnLabels(db: Executor, ctx: Ctx, merchantId: string, lines: readonly { productId: string; label: string }[]) {
  const rows = lines.map((l) => ({ ownerId: ctx.ownerId, merchantId, labelKey: nameKey(l.label), productId: l.productId })).filter((r) => r.labelKey);
  if (!rows.length) return;
  await db
    .insert(productLabels)
    .values(rows)
    .onConflictDoUpdate({ target: [productLabels.ownerId, productLabels.merchantId, productLabels.labelKey], set: { productId: sql`excluded.product_id` } });
}

/** Products the user can pick (active), with their barcodes. */
export async function listProducts(db: Executor, ctx: Ctx, opts: { archived?: boolean } = {}) {
  const [rows, codes] = await Promise.all([
    db
      .select()
      .from(products)
      .where(and(eq(products.ownerId, ctx.ownerId), isNull(products.mergedIntoId), opts.archived ? undefined : isNull(products.archivedAt)))
      .orderBy(asc(products.nameKey)),
    db.select().from(productBarcodes).where(eq(productBarcodes.ownerId, ctx.ownerId)),
  ]);
  return rows.map((p) => ({ ...p, barcodes: codes.filter((c) => c.productId === p.id).map((c) => c.barcode).sort() }));
}

export async function getProduct(db: Executor, ctx: Ctx, id: string) {
  const [p] = await db.select().from(products).where(and(eq(products.ownerId, ctx.ownerId), eq(products.id, id)));
  if (!p) throw new ServiceError("not-found", "product");
  const codes = await db.select({ barcode: productBarcodes.barcode }).from(productBarcodes).where(and(eq(productBarcodes.ownerId, ctx.ownerId), eq(productBarcodes.productId, id)));
  return { ...p, barcodes: codes.map((c) => c.barcode).sort() };
}

// ── duplicates and merges ──

export async function productDuplicateSuggestions(db: Executor, ctx: Ctx) {
  const [list, dismissed] = await Promise.all([
    listProducts(db, ctx),
    db.select().from(dismissedDuplicates).where(and(eq(dismissedDuplicates.ownerId, ctx.ownerId), eq(dismissedDuplicates.entity, "product"))),
  ]);
  const lite: ProductLite[] = list.map((p) => ({ id: p.id, name: p.name, barcodes: p.barcodes, groupId: p.groupId }));
  return productDuplicates(lite, new Set(dismissed.map((d) => `${d.aId}|${d.bId}`)));
}

/** What merging `drop` into `keep` moves (shown before the explicit confirmation). */
export async function mergePreview(db: Executor, ctx: Ctx, keepId: string, dropId: string) {
  if (keepId === dropId) throw new ServiceError("invalid", "same-product");
  const [keep, drop] = await Promise.all([getProduct(db, ctx, keepId), getProduct(db, ctx, dropId)]);
  if (keep.mergedIntoId || drop.mergedIntoId) throw new ServiceError("forbidden-state", "merged");
  const count = async (id: string) =>
    (await db.select({ n: sql<number>`count(*)::int` }).from(receiptItems).where(and(eq(receiptItems.ownerId, ctx.ownerId), eq(receiptItems.productId, id))))[0]!.n;
  const [keepItems, dropItems] = await Promise.all([count(keepId), count(dropId)]);
  return { keep, drop, keepItems, dropItems, barcodes: drop.barcodes, unitConflict: keep.unit !== drop.unit };
}

/** Merges `drop` into `keep`, atomically: price history, receipt lines, barcodes, labels, list and rejected pairs follow. */
export async function mergeProducts(db: FinDb, ctx: Ctx, keepId: string, dropId: string, revisions: { keep: number; drop: number }) {
  return inTransaction(db, async (tx) => {
    const locked = await tx
      .select()
      .from(products)
      .where(and(eq(products.ownerId, ctx.ownerId), inArray(products.id, [keepId, dropId])))
      .orderBy(asc(products.id))
      .for("update");
    const keep = locked.find((p) => p.id === keepId);
    const drop = locked.find((p) => p.id === dropId);
    if (!keep || !drop || keepId === dropId) throw new ServiceError("not-found", "product");
    if (keep.mergedIntoId || drop.mergedIntoId) throw new ServiceError("forbidden-state", "merged");
    if (keep.revision !== revisions.keep || drop.revision !== revisions.drop) throw new ServiceError("stale", "product");
    // a weighed product and a piece product are not the same product (prices would not compare)
    if (keep.unit !== drop.unit) throw new ServiceError("invalid", "unit-conflict");
    const moved = await tx
      .update(receiptItems)
      .set({ productId: keepId })
      .where(and(eq(receiptItems.ownerId, ctx.ownerId), eq(receiptItems.productId, dropId)))
      .returning({ id: receiptItems.id });
    await tx.update(productBarcodes).set({ productId: keepId }).where(and(eq(productBarcodes.ownerId, ctx.ownerId), eq(productBarcodes.productId, dropId)));
    // labels: the kept product's own learning wins on a clash
    await tx.execute(sql`
      DELETE FROM fin.product_labels d USING fin.product_labels k
       WHERE d.owner_id = ${ctx.ownerId} AND k.owner_id = d.owner_id AND d.product_id = ${dropId} AND k.product_id = ${keepId}
         AND k.merchant_id = d.merchant_id AND k.label_key = d.label_key`);
    await tx.update(productLabels).set({ productId: keepId }).where(and(eq(productLabels.ownerId, ctx.ownerId), eq(productLabels.productId, dropId)));
    // shopping list: one row per product, quantities added
    const rows = await tx.select().from(shoppingItems).where(and(eq(shoppingItems.ownerId, ctx.ownerId), inArray(shoppingItems.productId, [keepId, dropId])));
    const k = rows.find((r) => r.productId === keepId);
    const d = rows.find((r) => r.productId === dropId);
    if (d && k) {
      await tx.update(shoppingItems).set({ quantityMilli: k.quantityMilli + d.quantityMilli, checked: k.checked && d.checked }).where(eq(shoppingItems.id, k.id));
      await tx.delete(shoppingItems).where(eq(shoppingItems.id, d.id));
    } else if (d) await tx.update(shoppingItems).set({ productId: keepId }).where(eq(shoppingItems.id, d.id));
    // rejected pairs follow the kept product (never lost, never self-pairs)
    const pairs = await tx
      .select()
      .from(dismissedDuplicates)
      .where(and(eq(dismissedDuplicates.ownerId, ctx.ownerId), eq(dismissedDuplicates.entity, "product"), or(eq(dismissedDuplicates.aId, dropId), eq(dismissedDuplicates.bId, dropId))));
    for (const p of pairs) {
      const other = p.aId === dropId ? p.bId : p.aId;
      await tx.delete(dismissedDuplicates).where(and(eq(dismissedDuplicates.ownerId, ctx.ownerId), eq(dismissedDuplicates.entity, "product"), eq(dismissedDuplicates.aId, p.aId), eq(dismissedDuplicates.bId, p.bId)));
      if (other === keepId) continue;
      const [a, b] = other < keepId ? [other, keepId] : [keepId, other];
      await tx.insert(dismissedDuplicates).values({ ownerId: ctx.ownerId, entity: "product", aId: a, bId: b }).onConflictDoNothing();
    }
    await tx
      .update(products)
      .set({ mergedIntoId: keepId, archivedAt: new Date(), groupId: null })
      .where(and(eq(products.ownerId, ctx.ownerId), eq(products.id, dropId)));
    await audit(tx, ctx, { entity: "product", entityId: dropId, action: "merge", before: drop, after: { mergedIntoId: keepId, receiptItems: moved.length } });
    return { moved: moved.length };
  });
}

export async function dismissProductPair(db: FinDb, ctx: Ctx, x: string, y: string) {
  if (x === y) throw new ServiceError("invalid", "same-product");
  const [a, b] = x < y ? [x, y] : [y, x];
  await inTransaction(db, async (tx) => {
    const found = await tx.select({ id: products.id }).from(products).where(and(eq(products.ownerId, ctx.ownerId), inArray(products.id, [a, b])));
    if (found.length !== 2) throw new ServiceError("not-found", "product");
    await tx.insert(dismissedDuplicates).values({ ownerId: ctx.ownerId, entity: "product", aId: a, bId: b }).onConflictDoNothing();
    await audit(tx, ctx, { entity: "product", entityId: a, action: "duplicate-dismissed", after: { other: b } });
  });
}

// ── equivalence groups (not duplicates: each product keeps its identity) ──

export const groupInput = z.object({ name: z.string().trim().min(1).max(80), per: z.enum(["unit", "kg", "l"]), productIds: z.array(z.uuid()).min(2).max(50) }).strict();

export async function listGroups(db: Executor, ctx: Ctx) {
  return db.select().from(equivalenceGroups).where(and(eq(equivalenceGroups.ownerId, ctx.ownerId), isNull(equivalenceGroups.archivedAt))).orderBy(asc(equivalenceGroups.name));
}

/** Products a group's measure can compare: weighed (kg), or pieces with content in that measure (any piece for `unit`). */
function comparable(p: Pick<ProductRow, "unit" | "contentUnit" | "contentMilli">, per: "unit" | "kg" | "l") {
  if (per === "unit") return p.unit === "unit";
  if (per === "kg" && p.unit === "kg") return true;
  return p.unit === "unit" && p.contentUnit === per && !!p.contentMilli;
}

export async function saveGroup(db: FinDb, ctx: Ctx, id: string | null, raw: z.input<typeof groupInput>) {
  const g = groupInput.parse(raw);
  return inTransaction(db, async (tx) => {
    const ps = await tx.select().from(products).where(and(eq(products.ownerId, ctx.ownerId), inArray(products.id, g.productIds), isNull(products.mergedIntoId)));
    if (ps.length !== new Set(g.productIds).size) throw new ServiceError("invalid-reference", "product");
    if (ps.some((p) => !comparable(p, g.per))) throw new ServiceError("invalid", "incomparable");
    let groupId = id;
    if (groupId) {
      const [row] = await tx
        .update(equivalenceGroups)
        .set({ name: g.name, per: g.per })
        .where(and(eq(equivalenceGroups.ownerId, ctx.ownerId), eq(equivalenceGroups.id, groupId)))
        .returning({ id: equivalenceGroups.id });
      if (!row) throw new ServiceError("not-found", "group");
      await tx.update(products).set({ groupId: null }).where(and(eq(products.ownerId, ctx.ownerId), eq(products.groupId, groupId)));
    } else {
      const [row] = await tx.insert(equivalenceGroups).values({ ownerId: ctx.ownerId, name: g.name, per: g.per }).returning({ id: equivalenceGroups.id });
      groupId = row!.id;
    }
    await tx.update(products).set({ groupId }).where(and(eq(products.ownerId, ctx.ownerId), inArray(products.id, g.productIds)));
    await audit(tx, ctx, { entity: "equivalence_group", entityId: groupId, action: id ? "update" : "create", after: g });
    return groupId;
  });
}

export async function removeGroup(db: FinDb, ctx: Ctx, id: string) {
  await inTransaction(db, async (tx) => {
    await tx.update(products).set({ groupId: null }).where(and(eq(products.ownerId, ctx.ownerId), eq(products.groupId, id)));
    const [row] = await tx
      .update(equivalenceGroups)
      .set({ archivedAt: new Date() })
      .where(and(eq(equivalenceGroups.ownerId, ctx.ownerId), eq(equivalenceGroups.id, id)))
      .returning({ id: equivalenceGroups.id });
    if (!row) throw new ServiceError("not-found", "group");
    await tx.delete(shoppingItems).where(and(eq(shoppingItems.ownerId, ctx.ownerId), eq(shoppingItems.groupId, id)));
    await audit(tx, ctx, { entity: "equivalence_group", entityId: id, action: "archive" });
  });
}
