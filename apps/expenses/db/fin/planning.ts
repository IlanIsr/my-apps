/**
 * V1 financial schema — balances, commitment terms and recurring rules
 * (spec §11–13, Phase 4).
 *
 * - `balance_snapshots`: declared account balances. A correction is a new
 *   row (`corrects_id`, mandatory reason) and the old one points to it
 *   (`superseded_by_id`): nothing is ever overwritten or erased.
 * - `reference_rates` (Prime history, entered by the user), effective-dated
 *   `commitment_rate_terms` of a loan, and `commitment_balances`: the
 *   outstanding declared by the lender / agreed with the person, with the
 *   gap to the estimate at that time and its reason.
 * - `recurring_rules` → effective-dated `recurring_rule_versions` (a
 *   template: amount, category, merchant, how it is paid); occurrences are
 *   computed, and `recurring_occurrences` only stores what the user decided
 *   (confirmed with a transaction, ignored, adjusted) — one row per due date.
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, smallint, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { accounts, cards, categories, commitments, day, fin, merchants, ownedColumns, paymentMethods, ts } from "./core";
import { transactions } from "./transactions";

const money = (name: string) => bigint(name, { mode: "number" });

export type SnapshotSource = "manual" | "correction" | "import";

export const balanceSnapshots = fin.table(
  "balance_snapshots",
  {
    ...ownedColumns(),
    accountId: uuid("account_id").notNull(),
    date: day("date").notNull(),
    /** Signed agorot. */
    amount: money("amount").notNull(),
    source: text("source").$type<SnapshotSource>().notNull().default("manual"),
    note: text("note"),
    /** For a correction: the declaration it replaces. */
    correctsId: uuid("corrects_id"),
    /** Set on a declaration once a correction replaced it. */
    supersededById: uuid("superseded_by_id"),
    reason: text("reason"),
  },
  (t) => [
    unique("balance_snapshots_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.accountId], foreignColumns: [accounts.ownerId, accounts.id], name: "balance_snapshots_account_fk" }),
    foreignKey({ columns: [t.ownerId, t.correctsId], foreignColumns: [t.ownerId, t.id], name: "balance_snapshots_corrects_fk" }),
    foreignKey({ columns: [t.ownerId, t.supersededById], foreignColumns: [t.ownerId, t.id], name: "balance_snapshots_superseded_fk" }),
    check("balance_snapshots_source_ck", sql`${t.source} IN ('manual','correction','import')`),
    check(
      "balance_snapshots_correction_ck",
      sql`(${t.source} = 'correction') = (${t.correctsId} IS NOT NULL) AND (${t.source} <> 'correction' OR char_length(coalesce(${t.reason}, '')) BETWEEN 1 AND 300)`,
    ),
    check("balance_snapshots_self_ck", sql`${t.supersededById} IS DISTINCT FROM ${t.id} AND ${t.correctsId} IS DISTINCT FROM ${t.id}`),
    check("balance_snapshots_note_ck", sql`${t.note} IS NULL OR char_length(${t.note}) BETWEEN 1 AND 300`),
    // a declaration is corrected at most once (the correction itself can be corrected)
    uniqueIndex("balance_snapshots_corrects_uq").on(t.ownerId, t.correctsId).where(sql`${t.correctsId} IS NOT NULL`),
    index("balance_snapshots_account_idx").on(t.ownerId, t.accountId, t.date),
  ],
);

export type ReferenceName = "prime";

export const referenceRates = fin.table(
  "reference_rates",
  {
    ...ownedColumns(),
    reference: text("reference").$type<ReferenceName>().notNull(),
    effectiveDate: day("effective_date").notNull(),
    /** Percent × 10 000. */
    rate: integer("rate").notNull(),
    note: text("note"),
  },
  (t) => [
    unique("reference_rates_owner_id_uq").on(t.ownerId, t.id),
    unique("reference_rates_date_uq").on(t.ownerId, t.reference, t.effectiveDate),
    check("reference_rates_reference_ck", sql`${t.reference} IN ('prime')`),
    check("reference_rates_rate_ck", sql`${t.rate} BETWEEN -1000000 AND 1000000`),
    check("reference_rates_note_ck", sql`${t.note} IS NULL OR char_length(${t.note}) BETWEEN 1 AND 200`),
  ],
);

export const commitmentRateTerms = fin.table(
  "commitment_rate_terms",
  {
    ...ownedColumns(),
    commitmentId: uuid("commitment_id").notNull(),
    commitmentType: text("commitment_type").notNull().default("loan"),
    effectiveDate: day("effective_date").notNull(),
    kind: text("kind").$type<"fixed" | "variable">().notNull(),
    fixedRate: integer("fixed_rate"),
    margin: integer("margin"),
    reference: text("reference").$type<ReferenceName>(),
    reason: text("reason"),
  },
  (t) => [
    unique("commitment_rate_terms_owner_id_uq").on(t.ownerId, t.id),
    unique("commitment_rate_terms_date_uq").on(t.ownerId, t.commitmentId, t.effectiveDate),
    foreignKey({
      columns: [t.ownerId, t.commitmentId, t.commitmentType],
      foreignColumns: [commitments.ownerId, commitments.id, commitments.type],
      name: "commitment_rate_terms_commitment_fk",
    }),
    check("commitment_rate_terms_type_ck", sql`${t.commitmentType} = 'loan'`),
    check(
      "commitment_rate_terms_kind_ck",
      sql`(${t.kind} = 'fixed' AND ${t.fixedRate} IS NOT NULL AND ${t.margin} IS NULL AND ${t.reference} IS NULL) OR (${t.kind} = 'variable' AND ${t.fixedRate} IS NULL AND ${t.margin} IS NOT NULL AND ${t.reference} IN ('prime'))`,
    ),
    check("commitment_rate_terms_range_ck", sql`coalesce(${t.fixedRate}, 0) BETWEEN 0 AND 1000000 AND coalesce(${t.margin}, 0) BETWEEN -1000000 AND 1000000`),
  ],
);

export type CommitmentBalanceKind = "declared" | "statement" | "confirmation";

/** The outstanding of a commitment declared at a date (lender's statement, agreement with the person). */
export const commitmentBalances = fin.table(
  "commitment_balances",
  {
    ...ownedColumns(),
    commitmentId: uuid("commitment_id").notNull(),
    date: day("date").notNull(),
    amount: money("amount").notNull(),
    kind: text("kind").$type<CommitmentBalanceKind>().notNull(),
    /** The estimate at that date when it was recorded (null = unknown), and the gap. */
    estimate: money("estimate"),
    gap: money("gap"),
    reason: text("reason"),
    /** Where the figure comes from (« Relevé Leumi », « appli »). */
    source: text("source"),
    supersededById: uuid("superseded_by_id"),
  },
  (t) => [
    unique("commitment_balances_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.commitmentId], foreignColumns: [commitments.ownerId, commitments.id], name: "commitment_balances_commitment_fk" }),
    foreignKey({ columns: [t.ownerId, t.supersededById], foreignColumns: [t.ownerId, t.id], name: "commitment_balances_superseded_fk" }),
    check("commitment_balances_kind_ck", sql`${t.kind} IN ('declared','statement','confirmation')`),
    check("commitment_balances_amount_ck", sql`${t.amount} >= 0`),
    check("commitment_balances_gap_ck", sql`(${t.gap} IS NULL OR ${t.gap} = 0 OR char_length(coalesce(${t.reason}, '')) BETWEEN 1 AND 300) AND (${t.gap} IS NULL OR ${t.estimate} IS NOT NULL)`),
    check("commitment_balances_text_ck", sql`(${t.reason} IS NULL OR char_length(${t.reason}) <= 300) AND (${t.source} IS NULL OR char_length(${t.source}) <= 120)`),
    index("commitment_balances_idx").on(t.ownerId, t.commitmentId, t.date),
  ],
);

export const recurringRules = fin.table(
  "recurring_rules",
  {
    ...ownedColumns(),
    name: text("name").notNull(),
    endDate: day("end_date"),
    disabledAt: ts("disabled_at"),
    archivedAt: ts("archived_at"),
    revision: integer("revision").notNull().default(1),
  },
  (t) => [
    unique("recurring_rules_owner_id_uq").on(t.ownerId, t.id),
    check("recurring_rules_name_ck", sql`char_length(${t.name}) BETWEEN 1 AND 80`),
    index("recurring_rules_owner_idx").on(t.ownerId),
  ],
);

export const recurringRuleVersions = fin.table(
  "recurring_rule_versions",
  {
    ...ownedColumns(),
    ruleId: uuid("rule_id").notNull(),
    effectiveDate: day("effective_date").notNull(),
    frequency: text("frequency").notNull(),
    anchor: day("anchor").notNull(),
    day: smallint("day"),
    every: smallint("every").notNull().default(1),
    unit: text("unit").notNull().default("month"),
    kind: text("kind").notNull(),
    amount: money("amount").notNull(),
    amountKnown: boolean("amount_known").notNull().default(true),
    categoryId: uuid("category_id"),
    merchantId: uuid("merchant_id"),
    paymentKind: text("payment_kind").notNull(),
    accountId: uuid("account_id"),
    cardId: uuid("card_id"),
    paymentMethodId: uuid("payment_method_id"),
    commitmentId: uuid("commitment_id"),
    reason: text("reason"),
  },
  (t) => [
    unique("recurring_rule_versions_owner_id_uq").on(t.ownerId, t.id),
    unique("recurring_rule_versions_date_uq").on(t.ownerId, t.ruleId, t.effectiveDate),
    foreignKey({ columns: [t.ownerId, t.ruleId], foreignColumns: [recurringRules.ownerId, recurringRules.id], name: "recurring_rule_versions_rule_fk" }),
    foreignKey({ columns: [t.ownerId, t.categoryId], foreignColumns: [categories.ownerId, categories.id], name: "recurring_rule_versions_category_fk" }),
    foreignKey({ columns: [t.ownerId, t.merchantId], foreignColumns: [merchants.ownerId, merchants.id], name: "recurring_rule_versions_merchant_fk" }),
    foreignKey({ columns: [t.ownerId, t.accountId], foreignColumns: [accounts.ownerId, accounts.id], name: "recurring_rule_versions_account_fk" }),
    foreignKey({ columns: [t.ownerId, t.cardId], foreignColumns: [cards.ownerId, cards.id], name: "recurring_rule_versions_card_fk" }),
    foreignKey({ columns: [t.ownerId, t.paymentMethodId], foreignColumns: [paymentMethods.ownerId, paymentMethods.id], name: "recurring_rule_versions_method_fk" }),
    foreignKey({ columns: [t.ownerId, t.commitmentId], foreignColumns: [commitments.ownerId, commitments.id], name: "recurring_rule_versions_commitment_fk" }),
    check("recurring_rule_versions_frequency_ck", sql`${t.frequency} IN ('w1','m1','m2','m3','y1','custom')`),
    check("recurring_rule_versions_interval_ck", sql`${t.unit} IN ('day','week','month') AND ${t.every} BETWEEN 1 AND 99`),
    check("recurring_rule_versions_day_ck", sql`${t.day} IS NULL OR ${t.day} BETWEEN 1 AND 31`),
    check("recurring_rule_versions_kind_ck", sql`${t.kind} IN ('expense','income','loan_pay','debt_pay','recv_pay')`),
    check("recurring_rule_versions_amount_ck", sql`${t.amount} > 0`),
    check(
      "recurring_rule_versions_payment_ck",
      sql`${t.paymentKind} IN ('account','card','pm','cash','cibus') AND (${t.paymentKind} = 'card') = (${t.cardId} IS NOT NULL) AND (${t.paymentKind} = 'pm') = (${t.paymentMethodId} IS NOT NULL) AND (${t.paymentKind} = 'account' OR ${t.accountId} IS NULL)`,
    ),
    check("recurring_rule_versions_income_ck", sql`${t.kind} = 'expense' OR ${t.paymentKind} = 'account'`),
    check("recurring_rule_versions_commitment_ck", sql`(${t.kind} IN ('loan_pay','debt_pay','recv_pay')) = (${t.commitmentId} IS NOT NULL)`),
    check("recurring_rule_versions_reason_ck", sql`${t.reason} IS NULL OR char_length(${t.reason}) BETWEEN 1 AND 300`),
  ],
);

export const recurringOccurrences = fin.table(
  "recurring_occurrences",
  {
    ...ownedColumns(),
    ruleId: uuid("rule_id").notNull(),
    dueDate: day("due_date").notNull(),
    resolution: text("resolution").$type<"confirmed" | "ignored">(),
    how: text("how").$type<"created" | "matched">(),
    transactionId: uuid("transaction_id"),
    amountOverride: money("amount_override"),
    dateOverride: day("date_override"),
    reason: text("reason"),
    resolvedAt: ts("resolved_at"),
  },
  (t) => [
    unique("recurring_occurrences_owner_id_uq").on(t.ownerId, t.id),
    // one decision per due date: confirming twice is refused by the database
    unique("recurring_occurrences_due_uq").on(t.ownerId, t.ruleId, t.dueDate),
    foreignKey({ columns: [t.ownerId, t.ruleId], foreignColumns: [recurringRules.ownerId, recurringRules.id], name: "recurring_occurrences_rule_fk" }),
    // deleting the transaction puts the occurrence back to « expected »
    foreignKey({ columns: [t.ownerId, t.transactionId], foreignColumns: [transactions.ownerId, transactions.id], name: "recurring_occurrences_transaction_fk" }).onDelete("cascade"),
    // a transaction confirms at most one occurrence
    uniqueIndex("recurring_occurrences_transaction_uq").on(t.ownerId, t.transactionId).where(sql`${t.transactionId} IS NOT NULL`),
    check("recurring_occurrences_resolution_ck", sql`${t.resolution} IS NULL OR ${t.resolution} IN ('confirmed','ignored')`),
    check(
      "recurring_occurrences_link_ck",
      sql`(${t.resolution} IS NOT DISTINCT FROM 'confirmed') = (${t.transactionId} IS NOT NULL) AND (${t.transactionId} IS NULL) = (${t.how} IS NULL) AND (${t.how} IS NULL OR ${t.how} IN ('created','matched'))`,
    ),
    check("recurring_occurrences_override_ck", sql`${t.amountOverride} IS NULL OR ${t.amountOverride} > 0`),
    check("recurring_occurrences_reason_ck", sql`${t.reason} IS NULL OR char_length(${t.reason}) BETWEEN 1 AND 300`),
  ],
);
