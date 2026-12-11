/**
 * Saved custom analyses (spec §23, ST-CA-02/03, O-002): a named, versioned
 * analysis configuration — relative or fixed period, perspective, filters,
 * dimension, measure, visual. Saved, edited, duplicated, deleted; pinned to
 * the dashboard (top of the layout) atomically with the layout. Deleting an
 * analysis removes its widget; transactions are never touched.
 */
import "server-only";

import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

import { savedViews } from "@/db/fin";
import { nameKey } from "@/domain/references";
import { DIMENSIONS, MEASURES, VISUALS, effectiveVisual } from "@/domain/stats/analysis";
import { pinAnalysis, unpinAnalysis } from "@/domain/stats/dashboard";
import { PERSPECTIVES } from "@/domain/stats/periods";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { updateDashboardIn } from "./preferences";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const PAYMENT = /^(cash|cibus|bank|card:[0-9a-f-]{36}|pm:[0-9a-f-]{36})$/;

export const ANALYSIS_RANGES = ["cur", "last30", "w12", "fixed"] as const;

export const analysisConfig = z
  .object({
    v: z.literal(1).default(1),
    /** Relative ranges update every day; `fixed` keeps its dates. */
    range: z.enum(ANALYSIS_RANGES).default("cur"),
    from: date.nullable().default(null),
    to: date.nullable().default(null),
    perspective: z.enum(PERSPECTIVES).default("purchase"),
    dimension: z.enum(DIMENSIONS).default("category"),
    measure: z.enum(MEASURES).default("sum"),
    visual: z.enum(VISUALS).default("bar"),
    filters: z.object({ categories: z.array(z.uuid()).max(100).default([]), payments: z.array(z.string().regex(PAYMENT)).max(50).default([]) }).strict().prefault({}),
  })
  .strict()
  .refine((c) => c.range !== "fixed" || (c.from && c.to && c.from <= c.to), { path: ["from"], message: "range" })
  // the stored visual is always one the dimension and measure allow
  .transform((c) => ({ ...c, visual: effectiveVisual(c.dimension, c.measure, c.visual).visual }));
export type AnalysisConfigStored = z.output<typeof analysisConfig>;
export type AnalysisRow = Omit<typeof savedViews.$inferSelect, "config"> & { config: AnalysisConfigStored };

const nameInput = z.string().trim().min(1).max(60);
const keyOf = (name: string) => nameKey(name) || name.toLowerCase();

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}

const own = (ctx: Ctx) => and(eq(savedViews.ownerId, ctx.ownerId), eq(savedViews.scope, "analysis"));

export async function listAnalyses(db: Executor, ctx: Ctx): Promise<AnalysisRow[]> {
  const rows = await db.select().from(savedViews).where(own(ctx)).orderBy(asc(savedViews.position), asc(savedViews.createdAt));
  return rows.flatMap((r) => {
    const c = analysisConfig.safeParse(r.config);
    return c.success ? [{ ...r, config: c.data }] : [];
  });
}

async function owned(db: Executor, ctx: Ctx, id: string) {
  const [r] = await db.select().from(savedViews).where(and(own(ctx), eq(savedViews.id, id)));
  if (!r) throw new ServiceError("not-found", "analysis");
  return r;
}

async function uniqueName(db: Executor, ctx: Ctx, name: string, except?: string) {
  const rows = await db.select({ id: savedViews.id, key: savedViews.nameKey }).from(savedViews).where(own(ctx));
  if (rows.some((r) => r.key === keyOf(name) && r.id !== except)) throw new ServiceError("conflict", "name");
}

export async function createAnalysis(db: FinDb, ctx: Ctx, raw: { name: string; config: unknown; pin?: boolean }): Promise<AnalysisRow> {
  const name = parse(nameInput, raw.name);
  const config = parse(analysisConfig, raw.config);
  return inTransaction(db, async (tx) => {
    await uniqueName(tx, ctx, name);
    const n = (await tx.select({ id: savedViews.id }).from(savedViews).where(own(ctx))).length;
    const [row] = await tx.insert(savedViews).values({ ownerId: ctx.ownerId, scope: "analysis", name, nameKey: keyOf(name), position: n, pinned: !!raw.pin, config }).returning();
    if (raw.pin) await updateDashboardIn(tx, ctx, (l) => pinAnalysis(l, row!.id));
    await audit(tx, ctx, { entity: "saved_analysis", entityId: row!.id, action: "create", after: row });
    return { ...row!, config };
  });
}

export async function updateAnalysis(db: FinDb, ctx: Ctx, id: string, raw: { name?: string; config?: unknown }): Promise<AnalysisRow> {
  const name = raw.name === undefined ? undefined : parse(nameInput, raw.name);
  const config = raw.config === undefined ? undefined : parse(analysisConfig, raw.config);
  return inTransaction(db, async (tx) => {
    const before = await owned(tx, ctx, id);
    if (name) await uniqueName(tx, ctx, name, id);
    const [row] = await tx
      .update(savedViews)
      .set({ ...(name ? { name, nameKey: keyOf(name) } : {}), ...(config ? { config } : {}) })
      .where(and(own(ctx), eq(savedViews.id, id)))
      .returning();
    await audit(tx, ctx, { entity: "saved_analysis", entityId: id, action: "update", before, after: row });
    return { ...row!, config: analysisConfig.parse(row!.config) };
  });
}

/** Pins (top of the dashboard) or unpins, with the layout, in one transaction. */
export async function setAnalysisPinned(db: FinDb, ctx: Ctx, id: string, pinned: boolean): Promise<void> {
  await inTransaction(db, async (tx) => {
    await owned(tx, ctx, id);
    await tx.update(savedViews).set({ pinned }).where(and(own(ctx), eq(savedViews.id, id)));
    await updateDashboardIn(tx, ctx, (l) => (pinned ? pinAnalysis(l, id) : unpinAnalysis(l, id)));
    await audit(tx, ctx, { entity: "saved_analysis", entityId: id, action: pinned ? "pin" : "unpin" });
  });
}

export async function duplicateAnalysis(db: FinDb, ctx: Ctx, id: string, copyLabel: string): Promise<AnalysisRow> {
  const src = await owned(db, ctx, id);
  const taken = new Set((await listAnalyses(db, ctx)).map((v) => v.nameKey));
  let name = `${src.name} (${copyLabel})`.slice(0, 60);
  for (let i = 2; taken.has(keyOf(name)); i++) name = `${src.name} (${copyLabel} ${i})`.slice(0, 60);
  return createAnalysis(db, ctx, { name, config: src.config });
}

/** Deletes the analysis and its widget; no transaction changes. */
export async function deleteAnalysis(db: FinDb, ctx: Ctx, id: string): Promise<void> {
  await inTransaction(db, async (tx) => {
    const before = await owned(tx, ctx, id);
    await tx.delete(savedViews).where(and(own(ctx), eq(savedViews.id, id)));
    await updateDashboardIn(tx, ctx, (l) => unpinAnalysis(l, id));
    await audit(tx, ctx, { entity: "saved_analysis", entityId: id, action: "delete", before });
  });
}
