/**
 * Per-user preferences (Settings › Général). One validated, versioned JSON
 * document; unknown keys are rejected, missing ones take their defaults.
 */
import "server-only";

import { eq, sql } from "drizzle-orm";

import { userPreferences } from "@/db/fin";
import {
  DEFAULT_PREFERENCES,
  type DeepPartial,
  PREFERENCES_VERSION,
  type Preferences,
  preferencesSchema,
  upgradePreferences,
} from "@/domain/preferences";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";

export { DEFAULT_PREFERENCES, type DeepPartial, type Preferences, preferencesSchema };

/** The owner's preferences, defaults filled in. */
export async function getPreferences(db: Executor, ctx: Ctx): Promise<Preferences> {
  const [row] = await db.select().from(userPreferences).where(eq(userPreferences.ownerId, ctx.ownerId));
  if (!row) return DEFAULT_PREFERENCES;
  const parsed = preferencesSchema.safeParse(row.version < PREFERENCES_VERSION ? upgradePreferences(row.prefs) : row.prefs);
  // a stored document that no longer validates falls back to defaults, never crashes a page
  return parsed.success ? parsed.data : DEFAULT_PREFERENCES;
}

/**
 * Preferences are read, changed and written as one document: concurrent
 * changes of one owner are serialised (else a pin or a layout change could
 * be lost — real-Neon test).
 */
async function lockPreferences(tx: Executor, ctx: Ctx) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"prefs:" + ctx.ownerId}))`);
}

function merge<T>(base: T, patch: DeepPartial<T>): T {
  if (typeof base !== "object" || base === null || Array.isArray(base)) return (patch as T) ?? base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (v === undefined) continue;
    const cur = out[k];
    out[k] =
      typeof v === "object" && v !== null && !Array.isArray(v) && typeof cur === "object" && cur !== null
        ? merge(cur, v as DeepPartial<typeof cur>)
        : v;
  }
  return out as T;
}

/** Applies a partial update; the whole result is validated before it is stored. */
export async function updatePreferences(db: FinDb, ctx: Ctx, patch: DeepPartial<Preferences>): Promise<Preferences> {
  return inTransaction(db, async (tx) => {
    await lockPreferences(tx, ctx);
    const before = await getPreferences(tx, ctx);
    const parsed = preferencesSchema.safeParse(merge(before, patch));
    if (!parsed.success) throw new ServiceError("invalid", parsed.error.issues[0]?.path.join(".") || "preferences");
    await tx
      .insert(userPreferences)
      .values({ ownerId: ctx.ownerId, version: PREFERENCES_VERSION, prefs: parsed.data })
      .onConflictDoUpdate({ target: userPreferences.ownerId, set: { prefs: parsed.data, version: PREFERENCES_VERSION } });
    await audit(tx, ctx, { entity: "preferences", entityId: ctx.ownerId, action: "update", before, after: parsed.data });
    return parsed.data;
  });
}

/** Replaces whole sections (used by resets: a deep merge could never remove a remembered key). */
export async function replacePreferenceSections(
  db: FinDb,
  ctx: Ctx,
  sections: Partial<Preferences>,
): Promise<Preferences> {
  return inTransaction(db, async (tx) => {
    await lockPreferences(tx, ctx);
    const before = await getPreferences(tx, ctx);
    const parsed = preferencesSchema.safeParse({ ...before, ...sections });
    if (!parsed.success) throw new ServiceError("invalid", parsed.error.issues[0]?.path.join(".") || "preferences");
    await tx
      .insert(userPreferences)
      .values({ ownerId: ctx.ownerId, version: PREFERENCES_VERSION, prefs: parsed.data })
      .onConflictDoUpdate({ target: userPreferences.ownerId, set: { prefs: parsed.data, version: PREFERENCES_VERSION } });
    await audit(tx, ctx, { entity: "preferences", entityId: ctx.ownerId, action: "reset", before, after: parsed.data });
    return parsed.data;
  });
}

/**
 * Changes the dashboard layout inside a caller's transaction (pinning an
 * analysis updates the analysis and the layout atomically).
 */
export async function updateDashboardIn(tx: Executor, ctx: Ctx, change: (l: Preferences["dashboard"]) => Preferences["dashboard"]): Promise<Preferences["dashboard"]> {
  await lockPreferences(tx, ctx);
  const before = await getPreferences(tx, ctx);
  const parsed = preferencesSchema.safeParse({ ...before, dashboard: change(before.dashboard) });
  if (!parsed.success) throw new ServiceError("invalid", parsed.error.issues[0]?.path.join(".") || "dashboard");
  await tx
    .insert(userPreferences)
    .values({ ownerId: ctx.ownerId, version: PREFERENCES_VERSION, prefs: parsed.data })
    .onConflictDoUpdate({ target: userPreferences.ownerId, set: { prefs: parsed.data, version: PREFERENCES_VERSION } });
  await audit(tx, ctx, { entity: "preferences", entityId: ctx.ownerId, action: "update", before: { dashboard: before.dashboard }, after: { dashboard: parsed.data.dashboard } });
  return parsed.data.dashboard;
}
