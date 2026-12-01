/**
 * Service foundation: database handle, request context, errors, audit.
 *
 * Every financially significant mutation goes through a service in
 * `server/*` (UI server actions, route handlers, CLI, imports, jobs alike).
 * A service:
 * - takes `(db, ctx, input)`: `ctx.ownerId` comes from trusted server-side
 *   authentication (Clerk) or the CLI's explicit `--owner`, never from client
 *   input; every query is scoped to it;
 * - validates its input (`server/validate.ts`) and the domain rules
 *   (`domain/*`);
 * - writes in one database transaction, including its audit record;
 * - maps database errors to stable `ServiceErrorCode`s.
 */
import "server-only";

import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";

import type * as finSchema from "@/db/fin";
import { type AuditOrigin, auditLog } from "@/db/fin";
import { AccountingError } from "@/domain/accounting";
import { AllocationError } from "@/domain/allocation";
import { DateError } from "@/domain/dates";
import { MoneyError } from "@/domain/money";

type AnySchema = Record<string, unknown> & typeof finSchema;

/** Any drizzle Postgres database over the fin schema (Neon Pool in production, PGlite in tests). */
export type FinDb = PgDatabase<PgQueryResultHKT, AnySchema, ExtractTablesWithRelations<AnySchema>>;
export type FinTx = PgTransaction<PgQueryResultHKT, AnySchema, ExtractTablesWithRelations<AnySchema>>;
/** Either a database or an open transaction. */
export type Executor = FinDb | FinTx;

export interface Ctx {
  /** Clerk user id of the data owner — from trusted authentication only. */
  ownerId: string;
  origin: AuditOrigin;
  reason?: string;
  /** CLI plan / import batch / closing id. */
  sessionId?: string;
}

export type ServiceErrorCode =
  | "not-found"
  | "invalid"
  | "invalid-reference"
  | "conflict"
  | "stale"
  | "forbidden-state";

export class ServiceError extends Error {
  constructor(
    public readonly code: ServiceErrorCode,
    /** Machine detail for logs / CLI (never user data). */
    public readonly detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ServiceError";
  }
}

interface PgErrorLike {
  code?: string;
  message?: string;
  constraint?: string;
  cause?: unknown;
}

function pgError(e: unknown): PgErrorLike | null {
  let cur: unknown = e;
  for (let i = 0; i < 4 && cur; i++) {
    const x = cur as PgErrorLike;
    if (typeof x.code === "string" && /^[0-9A-Z]{5}$/.test(x.code)) return x;
    cur = x.cause;
  }
  return null;
}

/** Maps domain and Postgres errors to `ServiceError`; rethrows anything unexpected. */
export function toServiceError(e: unknown): never {
  if (e instanceof ServiceError) throw e;
  if (e instanceof AccountingError || e instanceof AllocationError || e instanceof MoneyError || e instanceof DateError) {
    throw new ServiceError("invalid", e.message);
  }
  const pg = pgError(e);
  if (pg) {
    const rule = /fin:([a-z-]+)/.exec(pg.message ?? "")?.[1];
    switch (pg.code) {
      case "23503": // foreign_key_violation: unknown or other owner's row, or still referenced
        throw new ServiceError("invalid-reference", rule ?? pg.constraint);
      case "23505":
        throw new ServiceError("conflict", rule ?? pg.constraint);
      case "23514": // check_violation, incl. our trigger rules
      case "23502":
      case "22007":
      case "22008":
        throw new ServiceError("invalid", rule ?? pg.constraint);
      case "40001":
      case "40P01":
        throw new ServiceError("conflict", "retry");
    }
  }
  throw e;
}

/** Runs `fn` in one database transaction, mapping errors. */
export async function inTransaction<T>(db: FinDb, fn: (tx: FinTx) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(fn);
  } catch (e) {
    return toServiceError(e);
  }
}

export interface AuditEntry {
  entity: string;
  entityId: string;
  action: string;
  before?: unknown;
  after?: unknown;
  months?: string[];
}

/** Appends an audit record in the caller's transaction. */
export async function audit(tx: Executor, ctx: Ctx, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLog).values({
    ownerId: ctx.ownerId,
    entity: entry.entity,
    entityId: entry.entityId,
    action: entry.action,
    before: entry.before ?? null,
    after: entry.after ?? null,
    origin: ctx.origin,
    reason: ctx.reason ?? null,
    sessionId: ctx.sessionId ?? null,
    months: [...new Set(entry.months ?? [])].sort(),
  });
}
