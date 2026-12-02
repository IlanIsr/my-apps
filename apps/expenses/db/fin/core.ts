/**
 * V1 financial schema — reference entities (Postgres schema `fin`).
 *
 * The V1 model lives in its own Postgres schema next to the legacy `public`
 * tables, which stay untouched until the cutover restore reads them
 * (docs/v1/PLAN.md, Phase 12–13).
 *
 * Owner isolation is structural: every table has `owner_id` (the Clerk user
 * id) and a `UNIQUE (owner_id, id)`; every relationship is a composite
 * foreign key `(owner_id, x_id) → x (owner_id, id)`, so a row can never point
 * at another user's row, whatever the application code does.
 */

import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const fin = pgSchema("fin");

export const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

/** A business date (Postgres DATE, read and written as "YYYY-MM-DD"). */
export const day = (name: string) => date(name, { mode: "string" });

/**
 * Columns every owned table starts with. `updated_at` is maintained by the
 * `fin.touch_updated_at` trigger on every UPDATE (whatever the writer: app,
 * CLI or SQL), so it can never be forgotten by a code path.
 */
export const ownedColumns = () => ({
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: text("owner_id").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export type CategoryKind = "expense" | "income";
export type FixedVariable = "fixed" | "variable";

/**
 * Two-level category tree (spec §10.1). The `fin.check_category_tree`
 * trigger enforces, on INSERT and UPDATE: depth ≤ 2 (a parent has no parent,
 * a category with children gets no parent), a child has its parent's kind
 * (and a parent's kind cannot change under its children), hence no cycle.
 * Merges: `fin.check_merge_target` — no self-merge, the target is not itself
 * merged, and a row others are merged into cannot be merged (chains of
 * length 1, no cycles).
 */
export const categories = fin.table(
  "categories",
  {
    ...ownedColumns(),
    parentId: uuid("parent_id"),
    kind: text("kind").$type<CategoryKind>().notNull(),
    /** Default category key (translated until renamed); null for user-created ones. */
    defaultKey: text("default_key"),
    name: text("name"),
    icon: text("icon").notNull().default("•"),
    position: integer("position").notNull().default(0),
    /** Default nature for new transactions (overridable per transaction, never applied retroactively). */
    fixedVariable: text("fixed_variable").$type<FixedVariable>(),
    /** Default "usually recurring" hint for new transactions. */
    recurringDefault: boolean("recurring_default"),
    /** Merged categories are archived with a pointer to their target (spec §12). */
    mergedIntoId: uuid("merged_into_id"),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("categories_owner_id_uq").on(t.ownerId, t.id),
    uniqueIndex("categories_owner_default_key_uq").on(t.ownerId, t.defaultKey).where(sql`${t.defaultKey} IS NOT NULL`),
    foreignKey({ columns: [t.ownerId, t.parentId], foreignColumns: [t.ownerId, t.id], name: "categories_parent_fk" }),
    foreignKey({ columns: [t.ownerId, t.mergedIntoId], foreignColumns: [t.ownerId, t.id], name: "categories_merged_fk" }),
    check("categories_kind_ck", sql`${t.kind} IN ('expense','income')`),
    check("categories_fixed_variable_ck", sql`${t.fixedVariable} IS NULL OR ${t.fixedVariable} IN ('fixed','variable')`),
    check("categories_not_own_parent_ck", sql`${t.parentId} IS NULL OR ${t.parentId} <> ${t.id}`),
    check("categories_not_merged_into_self_ck", sql`${t.mergedIntoId} IS NULL OR ${t.mergedIntoId} <> ${t.id}`),
    index("categories_owner_idx").on(t.ownerId),
  ],
);

export type AccountType = "bank" | "joint" | "cash" | "savings" | "cibus" | "other";

/** A financial account: its balance is declared by the user (spec §11). */
export const accounts = fin.table(
  "accounts",
  {
    ...ownedColumns(),
    name: text("name").notNull(),
    type: text("type").$type<AccountType>().notNull(),
    /** Bank or provider (free text, optional). */
    institution: text("institution"),
    /** Last four digits of the account number only — never the full number. */
    numberLast4: text("number_last4"),
    /** Counted in available liquidity and projections (savings accounts: no by default). */
    liquid: boolean("liquid").notNull().default(true),
    /** Its statements are required for a month's data coverage (spec §20.7). */
    statementsRequired: boolean("statements_required").notNull().default(false),
    /** Coverage is required from this day (null = always: earlier months stay uncovered until imported). */
    statementsFrom: day("statements_from"),
    position: integer("position").notNull().default(0),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("accounts_owner_id_uq").on(t.ownerId, t.id),
    check("accounts_type_ck", sql`${t.type} IN ('bank','joint','cash','savings','cibus','other')`),
    check("accounts_number_ck", sql`${t.numberLast4} IS NULL OR ${t.numberLast4} ~ '^[0-9]{4}$'`),
    index("accounts_owner_idx").on(t.ownerId),
  ],
);

export type DebitType = "immediate" | "deferred";

/** A payment card, attached to the account it is debited from. Last four digits only, never the full number. */
export const cards = fin.table(
  "cards",
  {
    ...ownedColumns(),
    accountId: uuid("account_id").notNull(),
    name: text("name").notNull(),
    last4: text("last4"),
    /** Its statements are required for a month's data coverage (spec §20.7). */
    statementsRequired: boolean("statements_required").notNull().default(false),
    statementsFrom: day("statements_from"),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("cards_owner_id_uq").on(t.ownerId, t.id),
    unique("cards_owner_id_account_uq").on(t.ownerId, t.id, t.accountId),
    foreignKey({ columns: [t.ownerId, t.accountId], foreignColumns: [accounts.ownerId, accounts.id], name: "cards_account_fk" }),
    check("cards_last4_ck", sql`${t.last4} IS NULL OR ${t.last4} ~ '^[0-9]{4}$'`),
    index("cards_owner_idx").on(t.ownerId),
  ],
);

/**
 * A card's debit configuration, versioned by effective month (spec §11.4
 * "historical configuration"): a month reads the version in force then
 * (`domain/config-history.ts`). The only place debit type and day live.
 */
export const cardConfigVersions = fin.table(
  "card_config_versions",
  {
    ...ownedColumns(),
    cardId: uuid("card_id").notNull(),
    effectiveMonth: text("effective_month").notNull(),
    debitType: text("debit_type").$type<DebitType>().notNull(),
    /** Day of the month a deferred card is debited (1–31, clamped to the month). */
    debitDay: smallint("debit_day"),
  },
  (t) => [
    unique("card_config_versions_owner_id_uq").on(t.ownerId, t.id),
    unique("card_config_versions_month_uq").on(t.ownerId, t.cardId, t.effectiveMonth),
    foreignKey({ columns: [t.ownerId, t.cardId], foreignColumns: [cards.ownerId, cards.id], name: "card_config_versions_card_fk" }),
    check("card_config_versions_month_ck", sql`${t.effectiveMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check("card_config_versions_debit_type_ck", sql`${t.debitType} IN ('immediate','deferred')`),
    // explicit NULL handling: `NULL BETWEEN 1 AND 31` is NULL, which a CHECK would accept
    check(
      "card_config_versions_debit_day_ck",
      sql`(${t.debitType} = 'deferred' AND ${t.debitDay} IS NOT NULL AND ${t.debitDay} >= 1 AND ${t.debitDay} <= 31) OR (${t.debitType} = 'immediate' AND ${t.debitDay} IS NULL)`,
    ),
  ],
);

export const MERCHANT_KINDS = ["supermarket", "pharmacy", "fuel", "cafe", "restaurant", "online_delivery", "market", "department_store", "other"] as const;
export type MerchantKind = (typeof MERCHANT_KINDS)[number];

/** A commercial entity or brand (Rami Levy). */
export const merchants = fin.table(
  "merchants",
  {
    ...ownedColumns(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    /** Merchant type (supermarket, pharmacy…), see MERCHANT_KINDS. */
    kind: text("kind").$type<MerchantKind>().notNull().default("other"),
    online: boolean("online").notNull().default(false),
    defaultCategoryId: uuid("default_category_id"),
    mergedIntoId: uuid("merged_into_id"),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("merchants_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.defaultCategoryId], foreignColumns: [categories.ownerId, categories.id], name: "merchants_category_fk" }),
    foreignKey({ columns: [t.ownerId, t.mergedIntoId], foreignColumns: [t.ownerId, t.id], name: "merchants_merged_fk" }),
    check("merchants_not_merged_into_self_ck", sql`${t.mergedIntoId} IS NULL OR ${t.mergedIntoId} <> ${t.id}`),
    check("merchants_kind_ck", sql`${t.kind} IN ('supermarket','pharmacy','fuel','cafe','restaurant','online_delivery','market','department_store','other')`),
    index("merchants_owner_key_idx").on(t.ownerId, t.nameKey),
    // one active merchant per name (archived / merged ones keep their name for history)
    uniqueIndex("merchants_active_name_uq").on(t.ownerId, t.nameKey).where(sql`${t.archivedAt} IS NULL AND ${t.mergedIntoId} IS NULL`),
  ],
);

/** Other names a merchant appears under (languages, statement labels). */
export const merchantAliases = fin.table(
  "merchant_aliases",
  {
    ...ownedColumns(),
    merchantId: uuid("merchant_id").notNull(),
    alias: text("alias").notNull(),
    aliasKey: text("alias_key").notNull(),
    /** "user" = explicitly confirmed; "legacy" = imported from the old learned rules. */
    source: text("source").$type<"user" | "legacy" | "import">().notNull().default("user"),
  },
  (t) => [
    unique("merchant_aliases_owner_id_uq").on(t.ownerId, t.id),
    unique("merchant_aliases_owner_key_uq").on(t.ownerId, t.aliasKey),
    check("merchant_aliases_source_ck", sql`${t.source} IN ('user','legacy','import')`),
    foreignKey({ columns: [t.ownerId, t.merchantId], foreignColumns: [merchants.ownerId, merchants.id], name: "merchant_aliases_merchant_fk" }).onDelete("cascade"),
  ],
);

export type StoreKind = "physical" | "online";

/** A specific point of sale of one merchant (Rami Levy · Talpiot). Never invented. */
export const stores = fin.table(
  "stores",
  {
    ...ownedColumns(),
    merchantId: uuid("merchant_id").notNull(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    kind: text("kind").$type<StoreKind>().notNull().default("physical"),
    /** Street address or URL (optional, free text). */
    address: text("address"),
    /** Archived together with its merchant (restored with it). */
    archivedWithMerchant: boolean("archived_with_merchant").notNull().default(false),
    mergedIntoId: uuid("merged_into_id"),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("stores_owner_id_uq").on(t.ownerId, t.id),
    // lets a transaction's (store, merchant) pair be checked by one composite FK
    unique("stores_owner_id_merchant_uq").on(t.ownerId, t.id, t.merchantId),
    foreignKey({ columns: [t.ownerId, t.merchantId], foreignColumns: [merchants.ownerId, merchants.id], name: "stores_merchant_fk" }),
    foreignKey({ columns: [t.ownerId, t.mergedIntoId], foreignColumns: [t.ownerId, t.id], name: "stores_merged_fk" }),
    check("stores_not_merged_into_self_ck", sql`${t.mergedIntoId} IS NULL OR ${t.mergedIntoId} <> ${t.id}`),
    check("stores_kind_ck", sql`${t.kind} IN ('physical','online')`),
    index("stores_owner_merchant_idx").on(t.ownerId, t.merchantId),
    uniqueIndex("stores_active_name_uq").on(t.ownerId, t.merchantId, t.nameKey).where(sql`${t.archivedAt} IS NULL AND ${t.mergedIntoId} IS NULL`),
  ],
);

export type CommitmentType = "loan" | "debt" | "receivable" | "installment";

/** Loans, personal debts, receivables and instalment purchases (spec §12). Details grow in Phase 4. */
export const commitments = fin.table(
  "commitments",
  {
    ...ownedColumns(),
    type: text("type").$type<CommitmentType>().notNull(),
    name: text("name").notNull(),
    counterparty: text("counterparty"),
    startDate: day("start_date"),
    expectedEndDate: day("expected_end_date"),
    archivedAt: ts("archived_at"),
    closed: boolean("closed").notNull().default(false),
    /** Loans: initial principal (informative; the outstanding of reference is declared). */
    initialPrincipal: bigint("initial_principal", { mode: "number" }),
    /** Loans: current monthly payment declared by the lender. */
    monthlyPayment: bigint("monthly_payment", { mode: "number" }),
    /** Account the commitment is paid from / into (optional). */
    accountId: uuid("account_id"),
    /** Agreed plan, free text (« 500 ₪ le 1er »): a reminder, never computed. */
    plan: text("plan"),
    revision: integer("revision").notNull().default(1),
  },
  (t) => [
    unique("commitments_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.accountId], foreignColumns: [accounts.ownerId, accounts.id], name: "commitments_account_fk" }),
    check("commitments_principal_ck", sql`(${t.initialPrincipal} IS NULL OR ${t.initialPrincipal} > 0) AND (${t.monthlyPayment} IS NULL OR ${t.monthlyPayment} > 0)`),
    check("commitments_name_ck", sql`char_length(${t.name}) BETWEEN 1 AND 120`),
    unique("commitments_owner_id_type_uq").on(t.ownerId, t.id, t.type),
    check("commitments_type_ck", sql`${t.type} IN ('loan','debt','receivable','installment')`),
    check("commitments_dates_ck", sql`${t.expectedEndDate} IS NULL OR ${t.startDate} IS NULL OR ${t.expectedEndDate} >= ${t.startDate}`),
    index("commitments_owner_idx").on(t.ownerId),
  ],
);

/**
 * Per-user preferences (theme, language, privacy level, defaults, freshness
 * thresholds, collapsed sections, shortcuts…). One validated JSON document
 * (`server/preferences.ts` owns its schema and versions it).
 */
export const userPreferences = fin.table("user_preferences", {
  ownerId: text("owner_id").primaryKey(),
  version: integer("version").notNull().default(1),
  prefs: jsonb("prefs").notNull().default(sql`'{}'::jsonb`),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/**
 * Other payment methods the user adds (Bit, PayBox…), debited immediately
 * from one account. Cards, cash and Cibus are built in.
 */
export const paymentMethods = fin.table(
  "payment_methods",
  {
    ...ownedColumns(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    accountId: uuid("account_id").notNull(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("payment_methods_owner_id_uq").on(t.ownerId, t.id),
    unique("payment_methods_owner_id_account_uq").on(t.ownerId, t.id, t.accountId),
    uniqueIndex("payment_methods_active_name_uq").on(t.ownerId, t.nameKey).where(sql`${t.archivedAt} IS NULL`),
    foreignKey({ columns: [t.ownerId, t.accountId], foreignColumns: [accounts.ownerId, accounts.id], name: "payment_methods_account_fk" }),
    // a payment method name never carries a full number (spec §11.4)
    check("payment_methods_no_number_ck", sql`${t.name} !~ '[0-9]{5,}'`),
  ],
);

export type DuplicateEntity = "merchant" | "store" | "product";

/**
 * Pairs the user said are not duplicates (spec §16.6, §21): never suggested
 * again until reset in Settings › Automatisation. `a_id < b_id`.
 */
export const dismissedDuplicates = fin.table(
  "dismissed_duplicates",
  {
    ownerId: text("owner_id").notNull(),
    entity: text("entity").$type<DuplicateEntity>().notNull(),
    aId: uuid("a_id").notNull(),
    bId: uuid("b_id").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.entity, t.aId, t.bId], name: "dismissed_duplicates_pk" }),
    check("dismissed_duplicates_order_ck", sql`${t.aId} < ${t.bId}`),
    check("dismissed_duplicates_entity_ck", sql`${t.entity} IN ('merchant','store','product')`),
  ],
);
