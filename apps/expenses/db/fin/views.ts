/**
 * V1 financial schema — user templates and saved configurations:
 * favourites (transaction templates, spec §25) and saved views (spec §27).
 * Both are owner-scoped JSON documents validated by their service; neither
 * ever holds a date, a settlement, a receipt or a reconciliation reference.
 */
import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, text, unique, uniqueIndex } from "drizzle-orm/pg-core";

import { fin, ownedColumns } from "./core";

export const favorites = fin.table(
  "favorites",
  {
    ...ownedColumns(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    position: integer("position").notNull().default(0),
    /** The retained fields (`server/favorites.ts` schema). */
    template: jsonb("template").notNull(),
  },
  (t) => [
    unique("favorites_owner_id_uq").on(t.ownerId, t.id),
    uniqueIndex("favorites_owner_name_uq").on(t.ownerId, t.nameKey),
    check("favorites_name_ck", sql`char_length(${t.name}) BETWEEN 1 AND 60`),
    check("favorites_template_ck", sql`jsonb_typeof(${t.template}) = 'object'`),
    index("favorites_owner_idx").on(t.ownerId, t.position),
  ],
);

export const savedViews = fin.table(
  "saved_views",
  {
    ...ownedColumns(),
    /** What the view configures: the transaction register, a custom analysis (Phase 8), the product catalogue or the receipts list (Phase 11). */
    scope: text("scope").$type<"transactions" | "analysis" | "products" | "receipts">().notNull(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    position: integer("position").notNull().default(0),
    pinned: boolean("pinned").notNull().default(false),
    /** Versioned configuration (`server/views.ts` schema). */
    config: jsonb("config").notNull(),
  },
  (t) => [
    unique("saved_views_owner_id_uq").on(t.ownerId, t.id),
    uniqueIndex("saved_views_owner_name_uq").on(t.ownerId, t.scope, t.nameKey),
    check("saved_views_scope_ck", sql`${t.scope} IN ('transactions','analysis','products','receipts')`),
    check("saved_views_name_ck", sql`char_length(${t.name}) BETWEEN 1 AND 60`),
    check("saved_views_config_ck", sql`jsonb_typeof(${t.config}) = 'object'`),
  ],
);
