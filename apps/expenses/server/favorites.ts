/**
 * Favourites (spec §25, SET-12): independent transaction templates. A
 * favourite keeps only the fields the user chose — never a date, a debit,
 * a receipt or a reconciliation — and using one always opens a prefilled
 * form to confirm (`domain/entry.ts` `draftFromFavorite`). Owner-scoped,
 * every reference checked, audited.
 */
import "server-only";

import { PAYMENT_PATTERN } from "@/domain/preferences";

import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { accounts, cards, categories, favorites, merchants, paymentMethods, stores, envelopes } from "@/db/fin";
import { ENTRY_KINDS, type FavoriteTemplate } from "@/domain/entry";
import { nameKey } from "@/domain/references";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";

const id = z.uuid().nullable().default(null);

export const favoriteTemplate = z
  .object({
    kind: z.enum(ENTRY_KINDS),
    amount: z.string().max(20).nullable().default(null),
    categoryId: id,
    merchantId: id,
    storeId: id,
    payment: z.string().regex(PAYMENT_PATTERN).nullable().default(null),
    accountId: id,
    toAccountId: id,
    counterparty: z.string().trim().max(120).nullable().default(null),
    fixedVariable: z.enum(["fixed", "variable"]).nullable().default(null),
    recurring: z.boolean().default(false),
    note: z.string().trim().max(300).nullable().default(null),
    envelopeId: id,
  })
  .strict();

const nameInput = z.string().trim().min(1).max(60);

export type FavoriteRow = Omit<typeof favorites.$inferSelect, "template"> & { template: FavoriteTemplate };

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}

/** Every id a template names must be the owner's. */
async function assertReferences(db: Executor, ctx: Ctx, t: FavoriteTemplate) {
  const check = async (table: typeof categories | typeof merchants | typeof stores | typeof accounts | typeof cards | typeof paymentMethods | typeof envelopes, ids: (string | null)[], what: string) => {
    const want = ids.filter((x): x is string => !!x);
    if (!want.length) return;
    const found = await db.select({ id: table.id }).from(table).where(and(eq(table.ownerId, ctx.ownerId), inArray(table.id, want)));
    if (found.length !== new Set(want).size) throw new ServiceError("invalid-reference", what);
  };
  const pay = t.payment?.split(":") ?? [];
  await Promise.all([
    check(categories, [t.categoryId], "category"),
    check(merchants, [t.merchantId], "merchant"),
    check(stores, [t.storeId], "store"),
    check(accounts, [t.accountId, t.toAccountId, pay[0] === "bank" ? pay[1]! : null], "account"),
    check(envelopes, [t.envelopeId ?? null], "envelope"),
    check(cards, [pay[0] === "card" ? pay[1]! : null], "card"),
    check(paymentMethods, [pay[0] === "pm" ? pay[1]! : null], "payment method"),
  ]);
  if (t.storeId && !t.merchantId) throw new ServiceError("invalid", "store without merchant");
}

export async function listFavorites(db: Executor, ctx: Ctx): Promise<FavoriteRow[]> {
  const rows = await db.select().from(favorites).where(eq(favorites.ownerId, ctx.ownerId)).orderBy(asc(favorites.position), asc(favorites.createdAt));
  return rows.map((r) => ({ ...r, template: favoriteTemplate.parse(r.template) }));
}

async function owned(db: Executor, ctx: Ctx, favId: string) {
  const [r] = await db.select().from(favorites).where(and(eq(favorites.ownerId, ctx.ownerId), eq(favorites.id, favId)));
  if (!r) throw new ServiceError("not-found", "favorite");
  return r;
}

/**
 * UI-026 — a favourite asked for with a new operation is checked before the
 * operation is created: its name is valid and not taken (so a failure never
 * leaves an operation created behind an error, retried into a duplicate).
 */
export async function assertFavoriteName(db: Executor, ctx: Ctx, rawName: string): Promise<void> {
  const name = parse(nameInput, rawName);
  const key = nameKey(name) || name.toLowerCase();
  const [clash] = await db.select({ id: favorites.id }).from(favorites).where(and(eq(favorites.ownerId, ctx.ownerId), eq(favorites.nameKey, key)));
  if (clash) throw new ServiceError("conflict", "favorite-name");
}

export async function createFavorite(db: FinDb, ctx: Ctx, rawName: string, rawTemplate: unknown): Promise<FavoriteRow> {
  const name = parse(nameInput, rawName);
  const template = parse(favoriteTemplate, rawTemplate);
  return inTransaction(db, async (tx) => {
    await assertReferences(tx, ctx, template);
    const existing = await tx.select({ position: favorites.position }).from(favorites).where(eq(favorites.ownerId, ctx.ownerId));
    const [row] = await tx
      .insert(favorites)
      .values({ ownerId: ctx.ownerId, name, nameKey: nameKey(name) || name.toLowerCase(), position: existing.length ? Math.max(...existing.map((e) => e.position)) + 1 : 0, template })
      .returning();
    await audit(tx, ctx, { entity: "favorite", entityId: row!.id, action: "create", after: row });
    return { ...row!, template };
  });
}

export async function updateFavorite(db: FinDb, ctx: Ctx, favId: string, raw: { name?: string; template?: unknown }): Promise<FavoriteRow> {
  const name = raw.name === undefined ? undefined : parse(nameInput, raw.name);
  const template = raw.template === undefined ? undefined : parse(favoriteTemplate, raw.template);
  return inTransaction(db, async (tx) => {
    const before = await owned(tx, ctx, favId);
    if (template) await assertReferences(tx, ctx, template);
    const [row] = await tx
      .update(favorites)
      .set({ ...(name ? { name, nameKey: nameKey(name) || name.toLowerCase() } : {}), ...(template ? { template } : {}) })
      .where(and(eq(favorites.ownerId, ctx.ownerId), eq(favorites.id, favId)))
      .returning();
    await audit(tx, ctx, { entity: "favorite", entityId: favId, action: "update", before, after: row });
    return { ...row!, template: favoriteTemplate.parse(row!.template) };
  });
}

/** A copy named "<name> (copie)" (or "(2)", "(3)"… when taken), placed right after the original. */
export async function duplicateFavorite(db: FinDb, ctx: Ctx, favId: string, copyLabel: string): Promise<FavoriteRow> {
  const src = await owned(db, ctx, favId);
  const taken = new Set((await listFavorites(db, ctx)).map((f) => f.nameKey));
  let name = `${src.name} (${copyLabel})`.slice(0, 60);
  for (let i = 2; taken.has(nameKey(name) || name.toLowerCase()); i++) name = `${src.name} (${i})`.slice(0, 60);
  const copy = await createFavorite(db, ctx, name, src.template);
  const ids = (await listFavorites(db, ctx)).map((f) => f.id).filter((x) => x !== copy.id);
  ids.splice(ids.indexOf(favId) + 1, 0, copy.id);
  await reorderFavorites(db, ctx, ids);
  return copy;
}

export async function reorderFavorites(db: FinDb, ctx: Ctx, orderedIds: string[]): Promise<void> {
  const ids = parse(z.array(z.uuid()).max(500), orderedIds);
  await inTransaction(db, async (tx) => {
    const mine = await tx.select({ id: favorites.id }).from(favorites).where(eq(favorites.ownerId, ctx.ownerId));
    if (mine.length !== ids.length || !mine.every((m) => ids.includes(m.id))) throw new ServiceError("stale", "favorites changed");
    for (const [position, favId] of ids.entries()) {
      await tx.update(favorites).set({ position }).where(and(eq(favorites.ownerId, ctx.ownerId), eq(favorites.id, favId)));
    }
    await audit(tx, ctx, { entity: "favorite", entityId: "order", action: "reorder", after: ids });
  });
}

export async function deleteFavorite(db: FinDb, ctx: Ctx, favId: string): Promise<void> {
  await inTransaction(db, async (tx) => {
    const before = await owned(tx, ctx, favId);
    await tx.delete(favorites).where(and(eq(favorites.ownerId, ctx.ownerId), eq(favorites.id, favId)));
    await audit(tx, ctx, { entity: "favorite", entityId: favId, action: "delete", before });
  });
}
