/**
 * User preferences: schema and defaults (design: Settings › Préférences
 * générales, prototype `GEN_DEF`). Client-safe (the settings page resets to
 * these defaults); stored and validated by `server/preferences.ts`. Unknown
 * keys are rejected, missing ones default.
 *
 * Version 2 follows the validated design: the eye's level (standard /
 * strict) is separate from the current masking state and from what happens
 * at start-up (last state / always hidden / always visible).
 */

import { z } from "zod";

import { projectionSettingsSchema } from "./projection-settings";
import { dashboardSchema } from "./stats/dashboard";

export const PREFERENCES_VERSION = 2;

const days = z.int().min(1).max(365);

/** Default payment source of a new entry: cash, Cibus, one card or one custom payment method. */
/** How an expense is paid: `cash` | `cibus` | `card:<id>` | `pm:<id>` | `bank:<account id>` (direct debit / transfer). */
export const PAYMENT_PATTERN = /^(cash|cibus|card:[0-9a-f-]{36}|pm:[0-9a-f-]{36}|bank:[0-9a-f-]{36})$/;
export const paymentSource = z.string().regex(PAYMENT_PATTERN);

export const preferencesSchema = z
  .object({
    locale: z.enum(["fr", "en", "he"]).default("fr"),
    theme: z.enum(["system", "light", "dark"]).default("system"),
    display: z
      .object({
        density: z.enum(["comfortable", "compact"]).default("comfortable"),
        /** `auto`: agorot in lists, whole shekels in KPIs and charts; `always`: always 2 decimals. */
        decimals: z.enum(["auto", "always"]).default("auto"),
      })
      .strict()
      .prefault({}),
    privacy: z
      .object({
        /** Level applied by the eye icon. */
        eyeLevel: z.enum(["standard", "strict"]).default("standard"),
        /** Current state, remembered (used when `start` is `last`). */
        active: z.enum(["visible", "standard", "strict"]).default("visible"),
        /** At start-up: resume the last state, always hide, always show. */
        start: z.enum(["last", "hidden", "visible"]).default("last"),
      })
      .strict()
      .prefault({}),
    transactionDefaults: z
      .object({
        kind: z.enum(["expense", "income", "transfer"]).default("expense"),
        payment: paymentSource.default("cash"),
        categoryId: z.uuid().nullable().default(null),
        /** Used when the payment method names no account (transfer, adjustment). */
        accountId: z.uuid().nullable().default(null),
      })
      .strict()
      .prefault({}),
    register: z
      .object({
        group: z.enum(["day", "week", "month", "category", "merchant", "none"]).default("day"),
        sort: z.enum(["date_desc", "date_asc", "amount_desc", "amount_asc", "category_asc", "category_desc"]).default("date_desc"),
        /** Date basis: transaction date by default (spec §7.3). */
        perspective: z.enum(["transaction", "settlement"]).default("transaction"),
        showIncoming: z.boolean().default(false),
        showNonBudgetary: z.boolean().default(false),
      })
      .strict()
      .prefault({}),
    sections: z
      .object({
        /** `remember` each section's state, or collapse everything on mobile at opening. */
        mode: z.enum(["remember", "mobile"]).default("remember"),
        collapsed: z.record(z.string().regex(/^[a-z0-9._:-]{1,80}$/), z.boolean()).default({}),
      })
      .strict()
      .prefault({}),
    shortcuts: z.object({ enabled: z.boolean().default(true) }).strict().prefault({}),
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
    /**
     * Monthly reports (Phase 10, spec §36–§37): automatic email after a
     * closing (off by default), secure link or — only with an explicit
     * opt-in — the PDF attached; the report language (null = the app's).
     */
    reports: z
      .object({
        autoSend: z.boolean().default(false),
        mode: z.enum(["link", "attachment"]).default("link"),
        attachOptIn: z.boolean().default(false),
        locale: z.enum(["fr", "en", "he"]).nullable().default(null),
      })
      .strict()
      .prefault({}),
    /** Projection assumptions (calculation setting, Phase 9 page); see projection-settings.ts. */
    projection: projectionSettingsSchema.prefault({}),
    /**
     * Deterministic learning (D-017, spec §21): each kind can be switched
     * off; what was learnt stays visible and editable.
     */
    learning: z
      .object({
        /** Printed receipt labels → products, per merchant. */
        productLabels: z.boolean().default(true),
        /** Statement descriptions → merchant, category and kind (Phase 7). */
        importRules: z.boolean().default(true),
      })
      .strict()
      .prefault({}),
    /** Dashboard layout: KPIs, widget order and visibility (SET-04; same on every device). */
    dashboard: dashboardSchema.prefault({}),
    /**
     * Active financial tracking (D-048): the first month that is closed like any other. Earlier months are history —
     * useful, incomplete, never closed; they can only be marked « reviewed ». null = every month since the first
     * operation is tracked actively.
     */
    tracking: z
      .object({ activeFrom: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable().default(null) })
      .strict()
      .prefault({}),
    /** Statistics bar: the last period, comparison and perspective (ST-G-04). */
    statistics: z
      .object({
        period: z.enum(["month", "prev_month", "pick", "last3", "last6", "last12", "ytd", "all", "custom"]).default("month"),
        compare: z.enum(["prev", "yoy", "none"]).default("prev"),
        perspective: z.enum(["purchase", "settlement"]).default("purchase"),
      })
      .strict()
      .prefault({}),
    /** Shopping optimisation (calculation setting, design `LIST_CFG`): never changes an observed price. */
    shopping: z
      .object({
        mode: z.enum(["single", "balanced", "lowest"]).default("balanced"),
        /** Balanced: at most this many stores. */
        maxStores: z.int().min(1).max(5).default(2),
        favorites: z.array(z.uuid()).max(50).default([]),
        excluded: z.array(z.uuid()).max(200).default([]),
        /** Saving (agorot) another store must bring: 15 ₪. */
        minSaving: z.int().min(0).max(100_000).default(1500),
        /** Older prices are not used (unknown, never 0). */
        maxAgeDays: days.default(90),
        ref: z.enum(["regular", "latest", "avg"]).default("regular"),
        usePromos: z.boolean().default(true),
      })
      .strict()
      .prefault({}),
  })
  .strict();

export type Preferences = z.output<typeof preferencesSchema>;
export type PrivacyLevel = Preferences["privacy"]["active"];

export const DEFAULT_PREFERENCES: Preferences = preferencesSchema.parse({});

/** Single-key shortcuts (design `SHORTCUTS`); only on/off is configurable. */
export const SHORTCUTS = [
  { keys: ["n"], action: "quickAdd" },
  { keys: ["/"], action: "search" },
  { keys: ["h"], action: "privacy" },
  { keys: ["g", "t"], action: "goTransactions" },
] as const;

/**
 * `<html data-privacy>` value per masking level (the CSS masks charts and
 * percentages from it). Server-safe: the root layout renders it first byte.
 */
export const PRIVACY_ATTR: Record<PrivacyLevel, string> = { visible: "off", standard: "on", strict: "strict" };

/** The masking state to render at start-up. */
export function startPrivacy(p: Preferences["privacy"]): PrivacyLevel {
  if (p.start === "hidden") return p.eyeLevel;
  if (p.start === "visible") return "visible";
  return p.active;
}

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends unknown[] ? T[K] : DeepPartial<T[K]>) : T[K] };

/**
 * Upgrades a stored version-1 document (Phase 2 first cut) to version 2.
 * Unknown shapes return null (the caller falls back to defaults).
 */
export function upgradePreferences(doc: unknown): unknown {
  if (!doc || typeof doc !== "object") return null;
  const d = doc as Record<string, Record<string, unknown> | string | undefined>;
  const priv = (d.privacy ?? {}) as Record<string, unknown>;
  if (!("level" in priv) && !("hideAtLaunch" in priv)) return doc;
  const level = priv.level as string | undefined;
  const reg = (d.register ?? {}) as Record<string, unknown>;
  const def = (d.transactionDefaults ?? {}) as Record<string, unknown>;
  const disp = (d.display ?? {}) as Record<string, unknown>;
  const sec = (d.sections ?? {}) as Record<string, unknown>;
  const sh = (d.shortcuts ?? {}) as Record<string, unknown>;
  return {
    locale: d.locale,
    theme: d.theme,
    display: { density: disp.density, decimals: disp.showDecimals === false ? "auto" : "auto" },
    privacy: {
      eyeLevel: level === "strict" ? "strict" : "standard",
      active: level ?? "visible",
      start: priv.hideAtLaunch ? "hidden" : "last",
    },
    transactionDefaults: {
      kind: def.kind === "income" || def.kind === "transfer" ? def.kind : "expense",
      payment: def.cardId ? `card:${def.cardId as string}` : def.method === "cibus" ? "cibus" : "cash",
      categoryId: def.categoryId ?? null,
      accountId: def.accountId ?? null,
    },
    register: reg,
    sections: { mode: sec.collapseAllOnMobile ? "mobile" : "remember", collapsed: sec.collapsed ?? {} },
    shortcuts: { enabled: sh.enabled ?? true },
    freshness: d.freshness,
  };
}
