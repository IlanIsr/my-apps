/**
 * Saved views of the Commerce lists (Phase 11: SET-15, P7-04, CM-09): the
 * product catalogue (search text, aisle) and the receipts list (kind,
 * status) — named, versioned configurations, owner-scoped and audited, in
 * the same table as the register and analysis views (`scope`). Open,
 * rename, duplicate, delete; a name is unique per scope.
 */
import "server-only";

import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

import { savedViews } from "@/db/fin";
import { nameKey } from "@/domain/references";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";

export const LIST_VIEW_SCOPES = ["products", "receipts"] as const;
export type ListViewScope = (typeof LIST_VIEW_SCOPES)[number];

export const listViewConfigs = {
  products: z.object({ v: z.literal(1).default(1), q: z.string().trim().max(80).default(""), aisle: z.string().max(40).default("") }).strict(),
  receipts: z
    .object({ v: z.literal(1).default(1), kind: z.enum(["all", "personal", "third_party", "external"]).default("all"), status: z.enum(["all", "draft", "final"]).default("all") })
    .strict(),
} as const;
export type ListViewConfig<S extends ListViewScope> = z.output<(typeof listViewConfigs)[S]>;
export interface ListView<S extends ListViewScope = ListViewScope> {
  id: string;
  scope: S;
  name: string;
  config: ListViewConfig<S>;
}

const scopeInput = z.enum(LIST_VIEW_SCOPES);
const nameInput = z.string().trim().min(1).max(60);
const keyOf = (name: string) => nameKey(name) || name.toLowerCase();

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}

const toView = (r: typeof savedViews.$inferSelect): ListView => ({ id: r.id, scope: r.scope as ListViewScope, name: r.name, config: listViewConfigs[r.scope as ListViewScope].parse(r.config) as ListView["config"] });

export async function listListViews(db: Executor, ctx: Ctx, rawScope: ListViewScope): Promise<ListView[]> {
  const scope = parse(scopeInput, rawScope);
  const rows = await db.select().from(savedViews).where(and(eq(savedViews.ownerId, ctx.ownerId), eq(savedViews.scope, scope))).orderBy(asc(savedViews.position), asc(savedViews.createdAt));
  return rows.map(toView);
}

async function owned(db: Executor, ctx: Ctx, id: string) {
  const [r] = await db.select().from(savedViews).where(and(eq(savedViews.ownerId, ctx.ownerId), eq(savedViews.id, id)));
  if (!r || !(LIST_VIEW_SCOPES as readonly string[]).includes(r.scope)) throw new ServiceError("not-found", "view");
  return r;
}

async function nameFree(db: Executor, ctx: Ctx, scope: ListViewScope, key: string, except?: string) {
  const [x] = await db.select({ id: savedViews.id }).from(savedViews).where(and(eq(savedViews.ownerId, ctx.ownerId), eq(savedViews.scope, scope), eq(savedViews.nameKey, key)));
  if (x && x.id !== except) throw new ServiceError("conflict", "view-name");
}

export async function createListView(db: FinDb, ctx: Ctx, rawScope: ListViewScope, rawName: string, rawConfig: unknown): Promise<ListView> {
  const scope = parse(scopeInput, rawScope);
  const name = parse(nameInput, rawName);
  const config = parse(listViewConfigs[scope] as z.ZodType<unknown>, rawConfig);
  return inTransaction(db, async (tx) => {
    await nameFree(tx, ctx, scope, keyOf(name));
    const n = (await tx.select({ id: savedViews.id }).from(savedViews).where(and(eq(savedViews.ownerId, ctx.ownerId), eq(savedViews.scope, scope)))).length;
    const [row] = await tx.insert(savedViews).values({ ownerId: ctx.ownerId, scope, name, nameKey: keyOf(name), position: n, config: config as object }).returning();
    await audit(tx, ctx, { entity: "saved_view", entityId: row!.id, action: "create", after: { scope, name, config } });
    return toView(row!);
  });
}

export async function renameListView(db: FinDb, ctx: Ctx, id: string, rawName: string): Promise<ListView> {
  const name = parse(nameInput, rawName);
  return inTransaction(db, async (tx) => {
    const before = await owned(tx, ctx, id);
    await nameFree(tx, ctx, before.scope as ListViewScope, keyOf(name), id);
    const [row] = await tx.update(savedViews).set({ name, nameKey: keyOf(name) }).where(and(eq(savedViews.ownerId, ctx.ownerId), eq(savedViews.id, id))).returning();
    await audit(tx, ctx, { entity: "saved_view", entityId: id, action: "rename", before: { name: before.name }, after: { name } });
    return toView(row!);
  });
}

export async function duplicateListView(db: FinDb, ctx: Ctx, id: string, copyLabel: string): Promise<ListView> {
  const src = await owned(db, ctx, id);
  const scope = src.scope as ListViewScope;
  const taken = new Set((await db.select({ k: savedViews.nameKey }).from(savedViews).where(and(eq(savedViews.ownerId, ctx.ownerId), eq(savedViews.scope, scope)))).map((x) => x.k));
  let name = `${src.name} (${copyLabel})`.slice(0, 60);
  for (let i = 2; taken.has(keyOf(name)); i++) name = `${src.name} (${i})`.slice(0, 60);
  return createListView(db, ctx, scope, name, src.config);
}

export async function deleteListView(db: FinDb, ctx: Ctx, id: string): Promise<void> {
  await inTransaction(db, async (tx) => {
    const before = await owned(tx, ctx, id);
    await tx.delete(savedViews).where(and(eq(savedViews.ownerId, ctx.ownerId), eq(savedViews.id, id)));
    await audit(tx, ctx, { entity: "saved_view", entityId: id, action: "delete", before: { scope: before.scope, name: before.name } });
  });
}
