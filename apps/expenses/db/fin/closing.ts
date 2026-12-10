/**
 * V1 monthly closing, reports, delivery and data quality (Phase 10, spec
 * §31–§38, DECISIONS D-024).
 *
 * - `review_acks`: « À vérifier » points the user acknowledged (« je sais, je
 *   ne corrige pas maintenant »), with the fingerprint of what was
 *   acknowledged — a point whose content changes opens again.
 * - `month_closings`: one row per closed or closing month: its state
 *   (`in_progress` → `closed` → `revalidate` …), the revision in force, the
 *   acknowledged warnings, reviewed steps, deficit resolutions and notes of
 *   the closing being prepared. `data_rev` counts the changes to the month's
 *   data since the row exists: the database triggers of migration 0028 bump
 *   it — and turn a `closed` month and every later closed month into
 *   `revalidate` — whenever a financial row of that month or an earlier one
 *   changes, whoever writes (UI, imports, rollback, receipts, settings, CLI).
 * - `closing_versions`: one immutable row per confirmed revision — the
 *   frozen snapshot (figures, period, assumptions, coverage, status,
 *   acknowledged warnings, notes) and its SHA-256. Never updated or deleted
 *   (trigger). Reports are rendered from it only.
 * - `report_versions`: the report of one closing revision in one language;
 *   its PDF is generated once (job) and then immutable (trigger).
 * - `jobs`: durable outbox (report generation, email delivery), claimed with
 *   SKIP LOCKED, idempotent by `key`.
 * - `email_recipients` (one verified address per owner, token hash only)
 *   and `email_deliveries` (one row per attempt, idempotency key unique).
 */

import { sql } from "drizzle-orm";
import { bigint, check, customType, foreignKey, index, integer, jsonb, primaryKey, smallint, text, unique, uuid } from "drizzle-orm/pg-core";

import { fin, ownedColumns, ts } from "./core";

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array | Buffer | string }>({
  dataType: () => "bytea",
  toDriver: (v) => (Buffer.isBuffer(v) ? v : Buffer.from(v)),
  fromDriver: (v) => {
    if (typeof v === "string") return new Uint8Array(Buffer.from(v.startsWith("\\x") ? v.slice(2) : v, "hex"));
    return new Uint8Array(v);
  },
});
const monthCheck = (col: unknown) => sql`${col} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`;

export type ReviewSeverity = "critical" | "warning" | "info";

export const reviewAcks = fin.table(
  "review_acks",
  {
    ownerId: text("owner_id").notNull(),
    itemKey: text("item_key").notNull(),
    /** What was acknowledged; a different fingerprint = the point is open again. */
    fingerprint: text("fingerprint").notNull(),
    note: text("note"),
    ackedAt: ts("acked_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "review_acks_pk", columns: [t.ownerId, t.itemKey] }), check("review_acks_note_ck", sql`${t.note} IS NULL OR length(${t.note}) <= 300`)],
);

export type ClosingStatus = "in_progress" | "closed" | "revalidate";

/** One acknowledged warning of a closing in preparation (or frozen in a version). */
export interface ClosingAck {
  /** Step key + warning key. */
  key: string;
  fingerprint: string;
  at: string;
}

export const monthClosings = fin.table(
  "month_closings",
  {
    ...ownedColumns(),
    month: text("month").notNull(),
    status: text("status").$type<ClosingStatus>().notNull().default("in_progress"),
    /** Revision in force (0 = never confirmed). */
    revision: integer("revision").notNull().default(0),
    /** Changes to the month's data (or an earlier month's) since the row exists — trigger-maintained. */
    dataRev: bigint("data_rev", { mode: "number" }).notNull().default(0),
    startedAt: ts("started_at").notNull().defaultNow(),
    /** First confirmation. */
    closedAt: ts("closed_at"),
    /** Latest confirmation (or unchanged revalidation). */
    confirmedAt: ts("confirmed_at"),
    invalidatedAt: ts("invalidated_at"),
    /** `direct`: the month's own data changed; `dependent`: an earlier month's. */
    invalidation: text("invalidation").$type<"direct" | "dependent">(),
    /** Tables whose changes invalidated the closing (no row content). */
    invalidationSources: text("invalidation_sources").array().notNull().default(sql`'{}'::text[]`),
    notes: text("notes"),
    acks: jsonb("acks").$type<ClosingAck[]>().notNull().default(sql`'[]'::jsonb`),
    /** Review steps marked as reviewed: step key → ISO time. */
    reviewed: jsonb("reviewed").$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    /** Envelope deficit resolutions chosen at step 12: envelope id → resolution. */
    resolutions: jsonb("resolutions").$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    /** Why the month is revalidated (shown in the revised report). */
    reason: text("reason"),
  },
  (t) => [
    unique("month_closings_owner_id_uq").on(t.ownerId, t.id),
    unique("month_closings_owner_month_uq").on(t.ownerId, t.month),
    check("month_closings_month_ck", monthCheck(t.month)),
    check("month_closings_status_ck", sql`${t.status} IN ('in_progress','closed','revalidate')`),
    check("month_closings_revision_ck", sql`${t.revision} >= 0`),
    check("month_closings_closed_ck", sql`${t.status} = 'in_progress' OR ${t.revision} >= 1`),
    check("month_closings_notes_ck", sql`${t.notes} IS NULL OR length(${t.notes}) <= 4000`),
    check("month_closings_reason_ck", sql`${t.reason} IS NULL OR length(${t.reason}) <= 300`),
    check("month_closings_invalidation_ck", sql`${t.invalidation} IS NULL OR ${t.invalidation} IN ('direct','dependent')`),
  ],
);

export type ClosingQuality = "reconciled" | "limited";

export const closingVersions = fin.table(
  "closing_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: text("owner_id").notNull(),
    month: text("month").notNull(),
    revision: integer("revision").notNull(),
    quality: text("quality").$type<ClosingQuality>().notNull(),
    confirmedAt: ts("confirmed_at").notNull().defaultNow(),
    origin: text("origin").notNull(),
    /** Frozen snapshot (domain/closing/snapshot.ts, versioned schema). */
    snapshot: jsonb("snapshot").notNull(),
    snapshotSha256: text("snapshot_sha256").notNull(),
    reason: text("reason"),
  },
  (t) => [
    unique("closing_versions_owner_id_uq").on(t.ownerId, t.id),
    unique("closing_versions_revision_uq").on(t.ownerId, t.month, t.revision),
    foreignKey({ columns: [t.ownerId, t.month], foreignColumns: [monthClosings.ownerId, monthClosings.month], name: "closing_versions_closing_fk" }),
    check("closing_versions_revision_ck", sql`${t.revision} >= 1`),
    check("closing_versions_quality_ck", sql`${t.quality} IN ('reconciled','limited')`),
    check("closing_versions_sha_ck", sql`${t.snapshotSha256} ~ '^[0-9a-f]{64}$'`),
  ],
);

export type ReportStatus = "queued" | "ready" | "failed";
export type ReportLocale = "fr" | "en" | "he";

export const reportVersions = fin.table(
  "report_versions",
  {
    ...ownedColumns(),
    closingVersionId: uuid("closing_version_id").notNull(),
    month: text("month").notNull(),
    revision: integer("revision").notNull(),
    locale: text("locale").$type<ReportLocale>().notNull(),
    status: text("status").$type<ReportStatus>().notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    errorCode: text("error_code"),
    /** SHA-256 of the rendered HTML (deterministic from the snapshot + language). */
    htmlSha256: text("html_sha256"),
    pdf: bytea("pdf"),
    pdfSha256: text("pdf_sha256"),
    pdfBytes: integer("pdf_bytes"),
    pages: smallint("pages"),
    generatedAt: ts("generated_at"),
  },
  (t) => [
    unique("report_versions_owner_id_uq").on(t.ownerId, t.id),
    unique("report_versions_locale_uq").on(t.ownerId, t.closingVersionId, t.locale),
    foreignKey({ columns: [t.ownerId, t.closingVersionId], foreignColumns: [closingVersions.ownerId, closingVersions.id], name: "report_versions_closing_fk" }),
    check("report_versions_locale_ck", sql`${t.locale} IN ('fr','en','he')`),
    check("report_versions_status_ck", sql`${t.status} IN ('queued','ready','failed')`),
    check("report_versions_ready_ck", sql`${t.status} <> 'ready' OR (${t.pdf} IS NOT NULL AND ${t.pdfSha256} IS NOT NULL AND ${t.generatedAt} IS NOT NULL)`),
    index("report_versions_month_idx").on(t.ownerId, t.month),
  ],
);

/** `closing_check` (D-025): recompute later closed months marked « dependent » and restore those whose validated content did not change. */
export type JobKind = "report" | "email" | "closing_check";
export type JobStatus = "queued" | "running" | "done" | "failed" | "dead";

export const jobs = fin.table(
  "jobs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    ownerId: text("owner_id").notNull(),
    kind: text("kind").$type<JobKind>().notNull(),
    /** Idempotency key: one job per key, ever (`report:<id>`, `email:<delivery id>`); `closing-check` is one per owner, queued again by each change. */
    key: text("key").notNull(),
    /** The report / delivery (null for the owner-wide closing check). */
    refId: uuid("ref_id"),
    status: text("status").$type<JobStatus>().notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    runAfter: ts("run_after").notNull().defaultNow(),
    lockedUntil: ts("locked_until"),
    errorCode: text("error_code"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("jobs_key_uq").on(t.ownerId, t.key),
    check("jobs_kind_ck", sql`${t.kind} IN ('report','email','closing_check')`),
    check("jobs_ref_ck", sql`(${t.kind} = 'closing_check') = (${t.refId} IS NULL)`),
    check("jobs_status_ck", sql`${t.status} IN ('queued','running','done','failed','dead')`),
    index("jobs_due_idx").on(t.status, t.runAfter),
  ],
);

export const emailRecipients = fin.table(
  "email_recipients",
  {
    ownerId: text("owner_id").primaryKey(),
    address: text("address").notNull(),
    /** SHA-256 of the pending verification token (the token itself is never stored). */
    tokenHash: text("token_hash"),
    tokenExpiresAt: ts("token_expires_at"),
    verifiedAt: ts("verified_at"),
    /** Verification emails sent in the current window (rate limit). */
    sentInWindow: integer("sent_in_window").notNull().default(0),
    windowStart: ts("window_start"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("email_recipients_address_ck", sql`${t.address} ~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' AND length(${t.address}) <= 254 AND ${t.address} = lower(${t.address})`),
    check("email_recipients_token_ck", sql`(${t.tokenHash} IS NULL) = (${t.tokenExpiresAt} IS NULL)`),
  ],
);

export type DeliveryKind = "auto" | "revised" | "retry" | "manual";
export type DeliveryStatus = "queued" | "sending" | "sent" | "failed" | "blocked" | "unknown";

export const emailDeliveries = fin.table(
  "email_deliveries",
  {
    ...ownedColumns(),
    reportVersionId: uuid("report_version_id").notNull(),
    kind: text("kind").$type<DeliveryKind>().notNull(),
    /** Sent to the provider as its Idempotency-Key; unique per owner. */
    idempotencyKey: text("idempotency_key").notNull(),
    attempt: integer("attempt").notNull().default(1),
    retryOf: uuid("retry_of"),
    status: text("status").$type<DeliveryStatus>().notNull().default("queued"),
    mode: text("mode").$type<"link" | "attachment">().notNull(),
    /** The verified address at request time (the owner's own; never logged). */
    address: text("address"),
    providerId: text("provider_id"),
    errorCode: text("error_code"),
    sendingAt: ts("sending_at"),
    sentAt: ts("sent_at"),
  },
  (t) => [
    unique("email_deliveries_owner_id_uq").on(t.ownerId, t.id),
    unique("email_deliveries_key_uq").on(t.ownerId, t.idempotencyKey),
    foreignKey({ columns: [t.ownerId, t.reportVersionId], foreignColumns: [reportVersions.ownerId, reportVersions.id], name: "email_deliveries_report_fk" }),
    foreignKey({ columns: [t.ownerId, t.retryOf], foreignColumns: [t.ownerId, t.id], name: "email_deliveries_retry_fk" }),
    check("email_deliveries_kind_ck", sql`${t.kind} IN ('auto','revised','retry','manual')`),
    check("email_deliveries_status_ck", sql`${t.status} IN ('queued','sending','sent','failed','blocked','unknown')`),
    check("email_deliveries_mode_ck", sql`${t.mode} IN ('link','attachment')`),
    check("email_deliveries_retry_ck", sql`(${t.kind} = 'retry') = (${t.retryOf} IS NOT NULL)`),
    index("email_deliveries_report_idx").on(t.ownerId, t.reportVersionId),
  ],
);

/**
 * « Reviewed — incomplete history » (D-048): the user's explicit statement, for a month before active tracking began,
 * that what is available was looked at — never a closing. Each row is an immutable record of what was acknowledged as
 * it stood (`facts`: statement lines still waiting, accounts without statements, unknown balances…); reviewing again
 * adds a revision. A later change of the month's situation (another fingerprint) makes the latest review outdated.
 * No snapshot, no report, no email, no envelope movement comes from it.
 */
export const monthReviews = fin.table(
  "month_reviews",
  {
    ...ownedColumns(),
    month: text("month").notNull(),
    revision: integer("revision").notNull(),
    reviewedAt: ts("reviewed_at").notNull().defaultNow(),
    facts: jsonb("facts").$type<Record<string, unknown>>().notNull(),
    fingerprint: text("fingerprint").notNull(),
    note: text("note"),
  },
  (t) => [
    unique("month_reviews_owner_id_uq").on(t.ownerId, t.id),
    unique("month_reviews_revision_uq").on(t.ownerId, t.month, t.revision),
    check("month_reviews_month_ck", sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check("month_reviews_revision_ck", sql`${t.revision} > 0`),
    check("month_reviews_note_ck", sql`${t.note} IS NULL OR char_length(${t.note}) BETWEEN 1 AND 500`),
  ],
);
