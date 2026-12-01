/**
 * Per-user preferences (Settings › Général). One validated, versioned JSON
 * document; unknown keys are rejected, missing ones take their defaults.
 */
import "server-only";

import { eq } from "drizzle-orm";
import { z } from "zod";

import { userPreferences } from "@/db/fin";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";

export const PREFERENCES_VERSION = 1;

const days = z.int().min(1).max(3650);

export const preferencesSchema = z
  .object({
    theme: z.enum(["system", "light", "dark"]).default("system"),
    locale: z.enum(["fr", "en", "he"]).default("fr"),
    privacy: z
      .object({
        level: z.enum(["visible", "standard", "strict"]).default("visible"),
        /** Open the app masked. */
        hideAtLaunch: z.boolean().default(false),
      })
      .strict()
      .prefault({}),
    freshness: z
      .object({
        balanceAttentionDays: days.default(7),
        balanceUnreliableDays: days.default(30),
        priceRecentDays: days.default(30),
        priceVerifyDays: days.default(90),
      })
      .strict()
      .refine((f) => f.balanceAttentionDays < f.balanceUnreliableDays, { path: ["balanceUnreliableDays"], message: "order" })
      .refine((f) => f.priceRecentDays < f.priceVerifyDays, { path: ["priceVerifyDays"], message: "order" })
      .prefault({}),
    transactionDefaults: z
      .object({
        method: z.enum(["cash", "card", "bank", "cibus", "other"]).default("card"),
        accountId: z.uuid().nullable().default(null),
        cardId: z.uuid().nullable().default(null),
      })
      .strict()
      .prefault({}),
    register: z
      .object({
        sort: z.enum(["date_desc", "date_asc", "amount_desc", "amount_asc", "category_asc", "category_desc"]).default("date_desc"),
        group: z.enum(["day", "week", "month", "category", "merchant", "none"]).default("day"),
        showIncoming: z.boolean().default(false),
        showNonBudgetary: z.boolean().default(false),
      })
      .strict()
      .prefault({}),
    sections: z
      .object({
        /** Collapsed state per section id. */
        collapsed: z.record(z.string().regex(/^[a-z0-9._-]{1,80}$/), z.boolean()).default({}),
        collapseAllOnMobile: z.boolean().default(false),
      })
      .strict()
      .prefault({}),
    shortcuts: z
      .object({
        enabled: z.boolean().default(true),
        quickAdd: z.string().regex(/^[a-z]$/).default("n"),
        privacy: z.string().regex(/^[a-z]$/).default("m"),
      })
      .strict()
      .refine((s) => s.quickAdd !== s.privacy, { path: ["privacy"], message: "distinct" })
      .prefault({}),
  })
  .strict();

export type Preferences = z.output<typeof preferencesSchema>;

export const DEFAULT_PREFERENCES: Preferences = preferencesSchema.parse({});

/** The owner's preferences, defaults filled in. */
export async function getPreferences(db: Executor, ctx: Ctx): Promise<Preferences> {
  const [row] = await db.select().from(userPreferences).where(eq(userPreferences.ownerId, ctx.ownerId));
  if (!row) return DEFAULT_PREFERENCES;
  const parsed = preferencesSchema.safeParse(row.prefs);
  // a stored document that no longer validates falls back to defaults, never crashes a page
  return parsed.success ? parsed.data : DEFAULT_PREFERENCES;
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends unknown[] ? T[K] : DeepPartial<T[K]>) : T[K] };

function merge<T>(base: T, patch: DeepPartial<T>): T {
  if (typeof base !== "object" || base === null || Array.isArray(base)) return (patch as T) ?? base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (v === undefined) continue;
    const cur = out[k];
    out[k] =
      typeof v === "object" && v !== null && !Array.isArray(v) && typeof cur === "object" && cur !== null && k !== "collapsed"
        ? merge(cur, v as DeepPartial<typeof cur>)
        : v;
  }
  return out as T;
}

/** Applies a partial update; the whole result is validated before it is stored. */
export async function updatePreferences(db: FinDb, ctx: Ctx, patch: DeepPartial<Preferences>): Promise<Preferences> {
  return inTransaction(db, async (tx) => {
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
