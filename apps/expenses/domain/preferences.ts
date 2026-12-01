/**
 * User preferences: schema and defaults. Client-safe (the settings page
 * resets sections to these defaults); stored and validated by
 * `server/preferences.ts`. Unknown keys are rejected, missing ones default.
 */

import { z } from "zod";

export const PREFERENCES_VERSION = 1;

const days = z.int().min(1).max(3650);

export const preferencesSchema = z
  .object({
    theme: z.enum(["system", "light", "dark"]).default("system"),
    locale: z.enum(["fr", "en", "he"]).default("fr"),
    display: z
      .object({
        density: z.enum(["comfortable", "compact"]).default("comfortable"),
        /** Show agorot in lists (KPIs and charts always round to the shekel). */
        showDecimals: z.boolean().default(true),
      })
      .strict()
      .prefault({}),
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
        kind: z.enum(["expense", "income", "refund", "transfer"]).default("expense"),
        categoryId: z.uuid().nullable().default(null),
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
        /** Statistics date basis: transaction date by default (spec §7.3). */
        perspective: z.enum(["transaction", "settlement"]).default("transaction"),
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


export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends unknown[] ? T[K] : DeepPartial<T[K]>) : T[K] };

