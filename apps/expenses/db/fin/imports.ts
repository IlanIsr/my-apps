/**
 * V1 statement imports and reconciliation (Phase 7, spec §20–21, DECISIONS
 * D-018).
 *
 * - `import_batches`: one uploaded statement of one source (a bank account,
 *   or a card with its account — composite FK keeps them consistent), its
 *   file identity (name, SHA-256, size, encoding), mapping, confirmed
 *   coverage period and status (`draft` → `applied` → `rolled_back`).
 * - `statement_lines`: every parsed line with its raw cells and normalised
 *   values; once applied, its identity `(source, fingerprint, occurrence)` is
 *   unique — the database itself refuses a second import of the same line —
 *   and its outcome and reconciliation links (transaction, settlement) stay
 *   as history, also after a rollback.
 * - `import_effects`: what applying did (created, matched, bill created or
 *   matched, settlements attached, occurrence confirmed) with the values
 *   before and the revision after, so a rollback detects later changes.
 * - `import_rejections`: (line, transaction) suggestions the user rejected.
 * - `coverage_periods`: verified statement periods per source.
 * - `import_rules`: explicit, user-confirmed classification rules.
 */

import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, jsonb, primaryKey, smallint, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { accounts, cards, categories, commitments, day, fin, merchants, ownedColumns, ts } from "./core";
import { transactionSettlements, transactions } from "./transactions";

const money = (name: string) => bigint(name, { mode: "number" });

export const importBatches = fin.table(
  "import_batches",
  {
    ...ownedColumns(),
    sourceKind: text("source_kind").$type<"bank" | "card">().notNull(),
    /** `acc:<account id>` or `card:<card id>`. */
    sourceKey: text("source_key").notNull(),
    accountId: uuid("account_id").notNull(),
    cardId: uuid("card_id"),
    fileName: text("file_name").notNull(),
    fileSha256: text("file_sha256").notNull(),
    fileSize: integer("file_size").notNull(),
    format: text("format").$type<"csv" | "xlsx">().notNull(),
    encoding: text("encoding"),
    headerRow: integer("header_row").notNull().default(0),
    mapping: jsonb("mapping").notNull(),
    /** The headers and data rows as read (the source of the preview; history). */
    headers: jsonb("headers").notNull(),
    /** Rows not imported, with the reason (no date, no amount…). */
    skipped: jsonb("skipped").notNull().default(sql`'[]'::jsonb`),
    /** Confirmed coverage of the statement (step 3). */
    periodFrom: day("period_from"),
    periodTo: day("period_to"),
    status: text("status").$type<"draft" | "applied" | "rolled_back">().notNull().default("draft"),
    lineCount: integer("line_count").notNull().default(0),
    appliedAt: ts("applied_at"),
    rolledBackAt: ts("rolled_back_at"),
    revision: integer("revision").notNull().default(1),
  },
  (t) => [
    unique("import_batches_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.accountId], foreignColumns: [accounts.ownerId, accounts.id], name: "import_batches_account_fk" }),
    // a card statement's account is the card's own account
    foreignKey({ columns: [t.ownerId, t.cardId, t.accountId], foreignColumns: [cards.ownerId, cards.id, cards.accountId], name: "import_batches_card_fk" }),
    check(
      "import_batches_source_ck",
      sql`(${t.sourceKind} = 'bank' AND ${t.cardId} IS NULL AND ${t.sourceKey} = 'acc:' || ${t.accountId}::text)
          OR (${t.sourceKind} = 'card' AND ${t.cardId} IS NOT NULL AND ${t.sourceKey} = 'card:' || ${t.cardId}::text)`,
    ),
    check("import_batches_status_ck", sql`${t.status} IN ('draft','applied','rolled_back')`),
    check("import_batches_format_ck", sql`${t.format} IN ('csv','xlsx')`),
    check("import_batches_period_ck", sql`(${t.periodFrom} IS NULL) = (${t.periodTo} IS NULL) AND (${t.periodFrom} IS NULL OR ${t.periodFrom} <= ${t.periodTo})`),
    check("import_batches_applied_ck", sql`${t.status} = 'draft' OR (${t.periodFrom} IS NOT NULL AND ${t.appliedAt} IS NOT NULL)`),
    check("import_batches_sha_ck", sql`${t.fileSha256} ~ '^[0-9a-f]{64}$'`),
    check("import_batches_size_ck", sql`${t.fileSize} > 0 AND ${t.fileSize} <= 5242880`),
    check("import_batches_name_ck", sql`char_length(${t.fileName}) BETWEEN 1 AND 200`),
    index("import_batches_owner_source_idx").on(t.ownerId, t.sourceKey),
  ],
);

export type LineOutcome = "matched" | "created" | "bill" | "bill_created" | "occurrence" | "already" | "ignored" | "later";

export const statementLines = fin.table(
  "statement_lines",
  {
    ...ownedColumns(),
    batchId: uuid("batch_id").notNull(),
    sourceKey: text("source_key").notNull(),
    /** 1-based row among the data rows. */
    rowIndex: integer("row_index").notNull(),
    raw: jsonb("raw").notNull(),
    date: day("date").notNull(),
    chargeDate: day("charge_date"),
    /** Signed agorot: + into the account / card, − out. */
    amount: money("amount").notNull(),
    description: text("description").notNull(),
    details: text("details").notNull().default(""),
    categoryText: text("category_text").notNull().default(""),
    reference: text("reference").notNull().default(""),
    installmentK: smallint("installment_k"),
    installmentN: smallint("installment_n"),
    fingerprint: text("fingerprint").notNull(),
    occurrence: integer("occurrence").notNull(),
    /**
     * Rank among identical lines in its own file (null = same as `occurrence`):
     * differs when a possible duplicate was declared another transaction, so a
     * re-import of that same statement stays « already imported ».
     */
    fileRank: integer("file_rank"),
    /** Final classification (proposed, or chosen by the user). */
    kind: text("kind").notNull(),
    /** `superseded` = a « later » line processed again by a newer import (kept as history). */
    state: text("state").$type<"draft" | "applied" | "rolled_back" | "superseded">().notNull().default("draft"),
    outcome: text("outcome").$type<LineOutcome>(),
    transactionId: uuid("transaction_id"),
    settlementId: uuid("settlement_id"),
    decidedAt: ts("decided_at"),
    /**
     * The loan a bank debit pays, said before its split is known (D-044). The line stays the confirmed movement —
     * its amount and its day — and stays pending: no repayment exists until principal + interest + fees are given.
     * Kept on the line that replaces it once resolved, as provenance.
     */
    commitmentId: uuid("commitment_id"),
  },
  (t) => [
    unique("statement_lines_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.commitmentId], foreignColumns: [commitments.ownerId, commitments.id], name: "statement_lines_commitment_fk" }),
    // only a debit of a bank account can be a loan payment
    check("statement_lines_commitment_ck", sql`${t.commitmentId} IS NULL OR (${t.amount} < 0 AND ${t.sourceKey} LIKE 'acc:%')`),
    index("statement_lines_commitment_idx").on(t.ownerId, t.commitmentId).where(sql`${t.commitmentId} IS NOT NULL`),
    foreignKey({ columns: [t.ownerId, t.batchId], foreignColumns: [importBatches.ownerId, importBatches.id], name: "statement_lines_batch_fk" }).onDelete("cascade"),
    foreignKey({ columns: [t.ownerId, t.transactionId], foreignColumns: [transactions.ownerId, transactions.id], name: "statement_lines_transaction_fk" }),
    foreignKey({ columns: [t.ownerId, t.settlementId], foreignColumns: [transactionSettlements.ownerId, transactionSettlements.id], name: "statement_lines_settlement_fk" }),
    check("statement_lines_state_ck", sql`${t.state} IN ('draft','applied','rolled_back','superseded')`),
    check(
      "statement_lines_outcome_ck",
      sql`(${t.state} = 'draft' AND ${t.outcome} IS NULL) OR (${t.state} <> 'draft' AND ${t.outcome} IN ('matched','created','bill','bill_created','occurrence','already','ignored','later'))`,
    ),
    check("statement_lines_link_ck", sql`${t.settlementId} IS NULL OR ${t.transactionId} IS NOT NULL`),
    check("statement_lines_amount_ck", sql`${t.amount} <> 0`),
    // the same statement line is applied once per source, whatever the file (idempotent imports)
    uniqueIndex("statement_lines_identity_uq")
      .on(t.ownerId, t.sourceKey, t.fingerprint, t.occurrence)
      .where(sql`${t.state} = 'applied' AND ${t.outcome} <> 'already'`),
    // a settlement / a transaction is reconciled with one applied line at most
    uniqueIndex("statement_lines_settlement_uq").on(t.ownerId, t.settlementId).where(sql`${t.state} = 'applied' AND ${t.settlementId} IS NOT NULL`),
    index("statement_lines_batch_idx").on(t.ownerId, t.batchId),
    index("statement_lines_transaction_idx").on(t.ownerId, t.transactionId),
  ],
);

export const importEffects = fin.table(
  "import_effects",
  {
    ...ownedColumns(),
    batchId: uuid("batch_id").notNull(),
    lineId: uuid("line_id"),
    effect: text("effect").$type<"created" | "matched" | "bill_created" | "bill_matched" | "attached" | "occurrence" | "linked_to_bill">().notNull(),
    /** No FK: an effect stays as history after its transaction is rolled back. */
    transactionId: uuid("transaction_id").notNull(),
    settlementId: uuid("settlement_id"),
    /** The values the import changed, as they were before. */
    before: jsonb("before"),
    /** The transaction's revision right after the import: a later change is detected. */
    revisionAfter: integer("revision_after").notNull(),
    rolledBack: boolean("rolled_back").notNull().default(false),
  },
  (t) => [
    unique("import_effects_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.batchId], foreignColumns: [importBatches.ownerId, importBatches.id], name: "import_effects_batch_fk" }),
    check("import_effects_effect_ck", sql`${t.effect} IN ('created','matched','bill_created','bill_matched','attached','occurrence','linked_to_bill')`),
    index("import_effects_batch_idx").on(t.ownerId, t.batchId),
    index("import_effects_transaction_idx").on(t.ownerId, t.transactionId),
  ],
);

/** A (statement line, transaction) suggestion the user rejected: never proposed again (until reset). */
export const importRejections = fin.table(
  "import_rejections",
  {
    ownerId: text("owner_id").notNull(),
    sourceKey: text("source_key").notNull(),
    /** `fingerprint#occurrence`. */
    lineKey: text("line_key").notNull(),
    transactionId: uuid("transaction_id").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.sourceKey, t.lineKey, t.transactionId], name: "import_rejections_pk" })],
);

/** Verified statement coverage of one source (inactive after its import is rolled back). */
export const coveragePeriods = fin.table(
  "coverage_periods",
  {
    ...ownedColumns(),
    sourceKey: text("source_key").notNull(),
    batchId: uuid("batch_id"),
    from: day("from").notNull(),
    to: day("to").notNull(),
    active: boolean("active").notNull().default(true),
  },
  (t) => [
    unique("coverage_periods_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.batchId], foreignColumns: [importBatches.ownerId, importBatches.id], name: "coverage_periods_batch_fk" }),
    check("coverage_periods_range_ck", sql`${t.from} <= ${t.to}`),
    index("coverage_periods_owner_source_idx").on(t.ownerId, t.sourceKey),
  ],
);

/** Explicit classification rules for statement lines (spec §21): never created by a one-time correction. */
export const importRules = fin.table(
  "import_rules",
  {
    ...ownedColumns(),
    /** Normalised text the description must contain. */
    pattern: text("pattern").notNull(),
    sourceKind: text("source_kind").$type<"bank" | "card">(),
    kind: text("kind"),
    merchantId: uuid("merchant_id"),
    categoryId: uuid("category_id"),
    enabled: boolean("enabled").notNull().default(true),
    origin: text("origin").$type<"user" | "legacy">().notNull().default("user"),
    hits: integer("hits").notNull().default(0),
    lastUsedAt: ts("last_used_at"),
    revision: integer("revision").notNull().default(1),
  },
  (t) => [
    unique("import_rules_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.merchantId], foreignColumns: [merchants.ownerId, merchants.id], name: "import_rules_merchant_fk" }),
    foreignKey({ columns: [t.ownerId, t.categoryId], foreignColumns: [categories.ownerId, categories.id], name: "import_rules_category_fk" }),
    check("import_rules_pattern_ck", sql`char_length(${t.pattern}) BETWEEN 3 AND 120`),
    check("import_rules_source_ck", sql`${t.sourceKind} IS NULL OR ${t.sourceKind} IN ('bank','card')`),
    check("import_rules_origin_ck", sql`${t.origin} IN ('user','legacy')`),
    check("import_rules_effect_ck", sql`${t.kind} IS NOT NULL OR ${t.merchantId} IS NOT NULL OR ${t.categoryId} IS NOT NULL`),
    uniqueIndex("import_rules_pattern_uq").on(t.ownerId, t.pattern, sql`coalesce(${t.sourceKind}, '*')`),
  ],
);

/**
 * When a source's statements are required for coverage (D-019): explicit,
 * effective-dated periods (start, optional end), never inferred from
 * opening / closing dates. Periods are kept as history: ending a requirement
 * sets the end of the open period; earlier periods never change.
 */
export const statementRequirements = fin.table(
  "statement_requirements",
  {
    ...ownedColumns(),
    sourceKey: text("source_key").notNull(),
    from: day("from").notNull(),
    to: day("to"),
    /**
     * false = `from` only records when the source was added to Expenses (its
     * real start is unknown, D-021): days before it are undetermined, not
     * « not applicable ». Set by an explicit start or a confirmation.
     */
    startConfirmed: boolean("start_confirmed").notNull().default(true),
  },
  (t) => [
    unique("statement_requirements_owner_id_uq").on(t.ownerId, t.id),
    check("statement_requirements_source_ck", sql`${t.sourceKey} ~ '^(acc|card):[0-9a-f-]{36}$'`),
    check("statement_requirements_range_ck", sql`${t.to} IS NULL OR ${t.from} <= ${t.to}`),
    // one open requirement per source
    uniqueIndex("statement_requirements_open_uq").on(t.ownerId, t.sourceKey).where(sql`${t.to} IS NULL`),
    index("statement_requirements_owner_source_idx").on(t.ownerId, t.sourceKey),
  ],
);
