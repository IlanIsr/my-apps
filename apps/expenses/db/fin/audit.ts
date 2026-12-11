/**
 * Financial audit history (spec §33). Written by the domain services in the
 * same database transaction as the change it records. Self-contained: a
 * record stays understandable after its entity is archived or deleted
 * (`before` / `after` snapshots). Never written to ordinary logs.
 *
 * It records changes made through the services (UI, CLI, imports, closing);
 * it does not claim to capture direct SQL edits.
 */

import { sql } from "drizzle-orm";
import { bigint, check, index, jsonb, text, unique } from "drizzle-orm/pg-core";

import { fin, ts } from "./core";

export type AuditOrigin = "user" | "import" | "reconciliation" | "script" | "claude_cli" | "closing" | "restore";

export const auditLog = fin.table(
  "audit_log",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    ownerId: text("owner_id").notNull(),
    at: ts("at").notNull().defaultNow(),
    entity: text("entity").notNull(),
    entityId: text("entity_id").notNull(),
    action: text("action").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    origin: text("origin").$type<AuditOrigin>().notNull(),
    reason: text("reason"),
    /** CLI session / plan id, import batch id… */
    sessionId: text("session_id"),
    /** Months (YYYY-MM) whose figures the change affects. */
    months: text("months").array().notNull().default(sql`'{}'::text[]`),
  },
  (t) => [
    unique("audit_log_owner_id_uq").on(t.ownerId, t.id),
    check("audit_origin_ck", sql`${t.origin} IN ('user','import','reconciliation','script','claude_cli','closing','restore')`),
    index("audit_owner_at_idx").on(t.ownerId, t.at),
    index("audit_owner_entity_idx").on(t.ownerId, t.entity, t.entityId),
  ],
);
