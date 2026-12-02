/**
 * V1 financial schema — budgets, envelopes, general savings and goals
 * (spec §14–15, Phase 5).
 *
 * - `budgets` (one per category) and `budget_versions` by effective month
 *   (amount null = no budget from that month; history kept).
 * - `envelopes`, `envelope_versions` (allocation, surplus and deficit
 *   policies by effective month) and `envelope_categories` (the categories
 *   whose purchases an envelope funds by default — one envelope per
 *   category).
 * - `envelope_closings`: one row per envelope, month and closing revision;
 *   rows are never deleted and exactly one revision per (month, envelope)
 *   is effective (partial unique index, DECISIONS D-007). Consistency of
 *   each row is checked by the database.
 * - `savings_allocations`: manual virtual allocations to (or releases from)
 *   general savings. Envelope closings feed savings through their
 *   effective rows. Nothing here is money moving.
 * - `goals` and `goal_versions` (monthly spending caps by effective month).
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, foreignKey, index, integer, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { categories, commitments, fin, ownedColumns, ts } from "./core";

const money = (name: string) => bigint(name, { mode: "number" });
const monthCheck = (col: unknown) => sql`${col} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`;

export type Pace = "linear" | "scheduled" | "irregular" | "none";

export const budgets = fin.table(
  "budgets",
  {
    ...ownedColumns(),
    categoryId: uuid("category_id").notNull(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("budgets_owner_id_uq").on(t.ownerId, t.id),
    unique("budgets_owner_category_uq").on(t.ownerId, t.categoryId),
    foreignKey({ columns: [t.ownerId, t.categoryId], foreignColumns: [categories.ownerId, categories.id], name: "budgets_category_fk" }),
  ],
);

export const budgetVersions = fin.table(
  "budget_versions",
  {
    ...ownedColumns(),
    budgetId: uuid("budget_id").notNull(),
    effectiveMonth: text("effective_month").notNull(),
    amount: money("amount"),
    pace: text("pace").$type<Pace>().notNull().default("linear"),
    reason: text("reason"),
  },
  (t) => [
    unique("budget_versions_owner_id_uq").on(t.ownerId, t.id),
    unique("budget_versions_month_uq").on(t.ownerId, t.budgetId, t.effectiveMonth),
    foreignKey({ columns: [t.ownerId, t.budgetId], foreignColumns: [budgets.ownerId, budgets.id], name: "budget_versions_budget_fk" }),
    check("budget_versions_month_ck", monthCheck(t.effectiveMonth)),
    check("budget_versions_amount_ck", sql`${t.amount} IS NULL OR ${t.amount} >= 0`),
    check("budget_versions_pace_ck", sql`${t.pace} IN ('linear','scheduled','irregular','none')`),
    check("budget_versions_reason_ck", sql`${t.reason} IS NULL OR char_length(${t.reason}) BETWEEN 1 AND 300`),
  ],
);

export type SurplusPolicy = "savings" | "carry_over" | "reset";
export type DeficitPolicy = "record_only" | "carry_deficit" | "deduct_from_savings";

export const envelopes = fin.table(
  "envelopes",
  {
    ...ownedColumns(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    position: integer("position").notNull().default(0),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("envelopes_owner_id_uq").on(t.ownerId, t.id),
    uniqueIndex("envelopes_active_name_uq").on(t.ownerId, t.nameKey).where(sql`${t.archivedAt} IS NULL`),
    check("envelopes_name_ck", sql`char_length(${t.name}) BETWEEN 1 AND 60`),
  ],
);

export const envelopeVersions = fin.table(
  "envelope_versions",
  {
    ...ownedColumns(),
    envelopeId: uuid("envelope_id").notNull(),
    effectiveMonth: text("effective_month").notNull(),
    allocation: money("allocation").notNull(),
    surplusPolicy: text("surplus_policy").$type<SurplusPolicy>().notNull().default("savings"),
    deficitPolicy: text("deficit_policy").$type<DeficitPolicy>().notNull().default("record_only"),
    reason: text("reason"),
  },
  (t) => [
    unique("envelope_versions_owner_id_uq").on(t.ownerId, t.id),
    unique("envelope_versions_month_uq").on(t.ownerId, t.envelopeId, t.effectiveMonth),
    foreignKey({ columns: [t.ownerId, t.envelopeId], foreignColumns: [envelopes.ownerId, envelopes.id], name: "envelope_versions_envelope_fk" }),
    check("envelope_versions_month_ck", monthCheck(t.effectiveMonth)),
    check("envelope_versions_allocation_ck", sql`${t.allocation} >= 0`),
    check("envelope_versions_surplus_ck", sql`${t.surplusPolicy} IN ('savings','carry_over','reset')`),
    check("envelope_versions_deficit_ck", sql`${t.deficitPolicy} IN ('record_only','carry_deficit','deduct_from_savings')`),
    check("envelope_versions_reason_ck", sql`${t.reason} IS NULL OR char_length(${t.reason}) BETWEEN 1 AND 300`),
  ],
);

export const envelopeCategories = fin.table(
  "envelope_categories",
  {
    ...ownedColumns(),
    envelopeId: uuid("envelope_id").notNull(),
    categoryId: uuid("category_id").notNull(),
  },
  (t) => [
    unique("envelope_categories_owner_id_uq").on(t.ownerId, t.id),
    // a category's purchases are funded by at most one envelope by default
    unique("envelope_categories_category_uq").on(t.ownerId, t.categoryId),
    foreignKey({ columns: [t.ownerId, t.envelopeId], foreignColumns: [envelopes.ownerId, envelopes.id], name: "envelope_categories_envelope_fk" }).onDelete("cascade"),
    foreignKey({ columns: [t.ownerId, t.categoryId], foreignColumns: [categories.ownerId, categories.id], name: "envelope_categories_category_fk" }),
  ],
);

export const envelopeClosings = fin.table(
  "envelope_closings",
  {
    ...ownedColumns(),
    month: text("month").notNull(),
    revision: integer("revision").notNull(),
    effective: boolean("effective").notNull(),
    envelopeId: uuid("envelope_id").notNull(),
    allocation: money("allocation").notNull(),
    carriedIn: money("carried_in").notNull(),
    spent: money("spent").notNull(),
    rest: money("rest").notNull(),
    surplusPolicy: text("surplus_policy").$type<SurplusPolicy>().notNull(),
    deficitPolicy: text("deficit_policy").$type<DeficitPolicy>().notNull(),
    toSavings: money("to_savings").notNull(),
    carryOut: money("carry_out").notNull(),
    released: money("released").notNull(),
    overspent: money("overspent").notNull(),
    deducted: money("deducted").notNull(),
    recorded: money("recorded").notNull(),
    resolution: text("resolution"),
  },
  (t) => [
    unique("envelope_closings_owner_id_uq").on(t.ownerId, t.id),
    unique("envelope_closings_revision_uq").on(t.ownerId, t.month, t.envelopeId, t.revision),
    // one effective allocation per envelope and month (D-007)
    uniqueIndex("envelope_closings_effective_uq").on(t.ownerId, t.month, t.envelopeId).where(sql`${t.effective}`),
    foreignKey({ columns: [t.ownerId, t.envelopeId], foreignColumns: [envelopes.ownerId, envelopes.id], name: "envelope_closings_envelope_fk" }),
    check("envelope_closings_month_ck", monthCheck(t.month)),
    check("envelope_closings_revision_ck", sql`${t.revision} >= 1`),
    check("envelope_closings_rest_ck", sql`${t.rest} = ${t.allocation} + ${t.carriedIn} - ${t.spent}`),
    check(
      "envelope_closings_split_ck",
      sql`${t.toSavings} >= 0 AND ${t.released} >= 0 AND ${t.overspent} >= 0 AND ${t.deducted} >= 0 AND ${t.recorded} >= 0
          AND ${t.overspent} = GREATEST(0, -${t.rest})
          AND ${t.toSavings} + ${t.released} + GREATEST(0, ${t.carryOut}) = GREATEST(0, ${t.rest})
          AND ${t.deducted} + ${t.recorded} + GREATEST(0, -${t.carryOut}) = ${t.overspent}`,
    ),
    check("envelope_closings_resolution_ck", sql`${t.resolution} IS NULL OR ${t.resolution} IN ('deduct_available','carry_deficit','record_only')`),
    index("envelope_closings_month_idx").on(t.ownerId, t.month),
  ],
);

export const savingsAllocations = fin.table(
  "savings_allocations",
  {
    ...ownedColumns(),
    month: text("month").notNull(),
    /** + allocated to general savings, − released from it. */
    amount: money("amount").notNull(),
    reason: text("reason"),
  },
  (t) => [
    unique("savings_allocations_owner_id_uq").on(t.ownerId, t.id),
    check("savings_allocations_month_ck", monthCheck(t.month)),
    check("savings_allocations_amount_ck", sql`${t.amount} <> 0`),
    check("savings_allocations_reason_ck", sql`${t.reason} IS NULL OR char_length(${t.reason}) BETWEEN 1 AND 300`),
  ],
);

export type GoalKind = "spending" | "savings" | "debt" | "other";

export const goals = fin.table(
  "goals",
  {
    ...ownedColumns(),
    name: text("name").notNull(),
    kind: text("kind").$type<GoalKind>().notNull(),
    /** Spending goals: everything, or one payment method. */
    scope: text("scope").$type<"total" | "method">(),
    method: text("method").$type<"cash" | "card" | "bank" | "cibus">(),
    /** Savings: the amount to reach; debt: the outstanding to come down to. */
    targetAmount: money("target_amount"),
    targetDate: date("target_date", { mode: "string" }),
    commitmentId: uuid("commitment_id"),
    /** Debt goals: the outstanding when the goal was set (progress base). */
    startAmount: money("start_amount"),
    /** Other goals: the objective in words. */
    note: text("note"),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("goals_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.commitmentId], foreignColumns: [commitments.ownerId, commitments.id], name: "goals_commitment_fk" }),
    check("goals_kind_ck", sql`${t.kind} IN ('spending','savings','debt','other')`),
    check("goals_name_ck", sql`char_length(${t.name}) BETWEEN 1 AND 80`),
    check(
      "goals_shape_ck",
      sql`(${t.kind} = 'spending' AND ${t.scope} IN ('total','method') AND (${t.scope} = 'method') = (${t.method} IS NOT NULL))
          OR (${t.kind} = 'savings' AND ${t.scope} IS NULL AND ${t.targetAmount} > 0)
          OR (${t.kind} = 'debt' AND ${t.scope} IS NULL AND ${t.commitmentId} IS NOT NULL AND ${t.targetAmount} >= 0)
          OR (${t.kind} = 'other' AND ${t.scope} IS NULL AND char_length(coalesce(${t.note}, '')) BETWEEN 1 AND 300)`,
    ),
    check("goals_method_ck", sql`${t.method} IS NULL OR ${t.method} IN ('cash','card','bank','cibus')`),
  ],
);

export const goalVersions = fin.table(
  "goal_versions",
  {
    ...ownedColumns(),
    goalId: uuid("goal_id").notNull(),
    effectiveMonth: text("effective_month").notNull(),
    /** Monthly cap; null = no cap from this month. */
    amount: money("amount"),
  },
  (t) => [
    unique("goal_versions_owner_id_uq").on(t.ownerId, t.id),
    unique("goal_versions_month_uq").on(t.ownerId, t.goalId, t.effectiveMonth),
    foreignKey({ columns: [t.ownerId, t.goalId], foreignColumns: [goals.ownerId, goals.id], name: "goal_versions_goal_fk" }),
    check("goal_versions_month_ck", monthCheck(t.effectiveMonth)),
    check("goal_versions_amount_ck", sql`${t.amount} IS NULL OR ${t.amount} >= 0`),
  ],
);
