/**
 * Saved views of the transaction register (spec §27, SET-15): a named,
 * versioned configuration (perspective, toggles, sort, grouping, filters,
 * relative or fixed period). Owner-scoped, audited.
 */
import "server-only";

import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

import { savedViews } from "@/db/fin";
import { VIEW_RANGES } from "@/domain/views";
import { nameKey } from "@/domain/references";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { registerQuery } from "./register";

export const viewConfig = registerQuery
  .omit({ offset: true, limit: true })
  .extend({ v: z.literal(1).default(1), range: z.enum(VIEW_RANGES).default("all") })
  .strict();
export type ViewConfig = z.output<typeof viewConfig>;
export type ViewRow = Omit<typeof savedViews.$inferSelect, "config"> & { config: ViewConfig };

const nameInput = z.string().trim().min(1).max(60);
const keyOf = (name: string) => nameKey(name) || name.toLowerCase();

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}

export async function listViews(db: Executor, ctx: Ctx): Promise<ViewRow[]> {
  const rows = await db
    .select()
    .from(savedViews)
    .where(and(eq(savedViews.ownerId, ctx.ownerId), eq(savedViews.scope, "transactions")))
    .orderBy(asc(savedViews.position), asc(savedViews.createdAt));
  return rows.map((r) => ({ ...r, config: viewConfig.parse(r.config) }));
}

async function owned(db: Executor, ctx: Ctx, id: string) {
  const [r] = await db.select().from(savedViews).where(and(eq(savedViews.ownerId, ctx.ownerId), eq(savedViews.scope, "transactions"), eq(savedViews.id, id)));
  if (!r) throw new ServiceError("not-found", "view");
  return r;
}

export async function createView(db: FinDb, ctx: Ctx, rawName: string, rawConfig: unknown): Promise<ViewRow> {
  const name = parse(nameInput, rawName);
  const config = parse(viewConfig, rawConfig);
  return inTransaction(db, async (tx) => {
    const n = (await tx.select({ id: savedViews.id }).from(savedViews).where(and(eq(savedViews.ownerId, ctx.ownerId), eq(savedViews.scope, "transactions")))).length;
    const [row] = await tx.insert(savedViews).values({ ownerId: ctx.ownerId, scope: "transactions", name, nameKey: keyOf(name), position: n, config }).returning();
    await audit(tx, ctx, { entity: "saved_view", entityId: row!.id, action: "create", after: row });
    return { ...row!, config };
  });
}

export async function updateView(db: FinDb, ctx: Ctx, id: string, raw: { name?: string; config?: unknown; pinned?: boolean }): Promise<ViewRow> {
  const name = raw.name === undefined ? undefined : parse(nameInput, raw.name);
  const config = raw.config === undefined ? undefined : parse(viewConfig, raw.config);
  return inTransaction(db, async (tx) => {
    const before = await owned(tx, ctx, id);
    const [row] = await tx
      .update(savedViews)
      .set({ ...(name ? { name, nameKey: keyOf(name) } : {}), ...(config ? { config } : {}), ...(raw.pinned === undefined ? {} : { pinned: raw.pinned }) })
      .where(and(eq(savedViews.ownerId, ctx.ownerId), eq(savedViews.id, id)))
      .returning();
    await audit(tx, ctx, { entity: "saved_view", entityId: id, action: "update", before, after: row });
    return { ...row!, config: viewConfig.parse(row!.config) };
  });
}

export async function duplicateView(db: FinDb, ctx: Ctx, id: string, copyLabel: string): Promise<ViewRow> {
  const src = await owned(db, ctx, id);
  const taken = new Set((await listViews(db, ctx)).map((v) => v.nameKey));
  let name = `${src.name} (${copyLabel})`.slice(0, 60);
  for (let i = 2; taken.has(keyOf(name)); i++) name = `${src.name} (${i})`.slice(0, 60);
  return createView(db, ctx, name, src.config);
}

export async function deleteView(db: FinDb, ctx: Ctx, id: string): Promise<void> {
  await inTransaction(db, async (tx) => {
    const before = await owned(tx, ctx, id);
    await tx.delete(savedViews).where(and(eq(savedViews.ownerId, ctx.ownerId), eq(savedViews.id, id)));
    await audit(tx, ctx, { entity: "saved_view", entityId: id, action: "delete", before });
  });
}
