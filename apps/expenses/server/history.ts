/**
 * The modification history (FW-18 / SET-19): the owner's audit trail, newest
 * first, filtered by date, record type, operation, source and financial
 * period; each entry with what changed (before → after, money marked for the
 * privacy-aware display), its reason and the closed periods it touches.
 * Read-only; owner-scoped like every service.
 */
import "server-only";

import { and, desc, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";
import { z } from "zod";

import { accounts, auditLog, cards, categories, commitments, envelopes, merchants, monthClosings, paymentMethods, products, stores } from "@/db/fin";
import type { Locale } from "@/domain/format";
import { HISTORY_ORIGINS, presentChanges, referencedIds } from "@/domain/history";
import { v1Dictionary } from "@/i18n/v1";

import type { Ctx, Executor } from "./core";
import { parseInput as parse } from "./validate";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const historyFilter = z
  .object({
    from: day.nullish(),
    to: day.nullish(),
    entity: z.string().regex(/^[a-z_]{1,40}$/).nullish(),
    action: z.string().regex(/^[a-z_-]{1,40}$/).nullish(),
    origin: z.enum(HISTORY_ORIGINS as [string, ...string[]]).nullish(),
    month: z.string().regex(/^\d{4}-\d{2}$/).nullish(),
    cursor: z.int().positive().nullish(),
    limit: z.int().min(1).max(100).default(50),
  })
  .strict();
export type HistoryFilter = z.input<typeof historyFilter>;

/** Names of the owner's records referenced by the listed entries (categories with their translated default name). */
async function referenceNames(db: Executor, ctx: Ctx, ids: string[], locale: Locale): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (!ids.length) return names;
  const dict = v1Dictionary(locale).categories.names as Record<string, string>;
  const named = [accounts, cards, merchants, stores, envelopes, products, commitments, paymentMethods] as const;
  const [cats, ...rest] = await Promise.all([
    db.select({ id: categories.id, name: categories.name, defaultKey: categories.defaultKey }).from(categories).where(and(eq(categories.ownerId, ctx.ownerId), inArray(categories.id, ids))),
    ...named.map((t) => db.select({ id: t.id, name: t.name }).from(t as typeof accounts).where(and(eq(t.ownerId, ctx.ownerId), inArray(t.id, ids)))),
  ]);
  for (const c of cats) names.set(c.id, c.name ?? (c.defaultKey ? (dict[c.defaultKey] ?? c.defaultKey) : ""));
  for (const list of rest) for (const r of list) if (r.name) names.set(r.id, r.name);
  return names;
}

export async function historyList(db: Executor, ctx: Ctx, raw: HistoryFilter, locale: Locale = "fr") {
  const f = parse(historyFilter, raw);
  const where = and(
    eq(auditLog.ownerId, ctx.ownerId),
    f.from ? gte(auditLog.at, new Date(`${f.from}T00:00:00Z`)) : undefined,
    f.to ? lte(auditLog.at, new Date(`${f.to}T23:59:59.999Z`)) : undefined,
    f.entity ? eq(auditLog.entity, f.entity) : undefined,
    f.action ? eq(auditLog.action, f.action) : undefined,
    f.origin ? eq(auditLog.origin, f.origin as (typeof HISTORY_ORIGINS)[number]) : undefined,
    f.month ? sql`${f.month} = ANY(${auditLog.months})` : undefined,
    f.cursor ? lt(auditLog.id, f.cursor) : undefined,
  );
  const [rows, entities, closings] = await Promise.all([
    db.select().from(auditLog).where(where).orderBy(desc(auditLog.id)).limit(f.limit + 1),
    db.selectDistinct({ entity: auditLog.entity }).from(auditLog).where(eq(auditLog.ownerId, ctx.ownerId)).orderBy(auditLog.entity),
    db.select({ month: monthClosings.month, status: monthClosings.status }).from(monthClosings).where(and(eq(monthClosings.ownerId, ctx.ownerId), inArray(monthClosings.status, ["closed", "revalidate"]))),
  ]);
  const closed = new Map(closings.map((c) => [c.month, c.status]));
  const page = rows.slice(0, f.limit);
  const names = await referenceNames(db, ctx, referencedIds(...page.flatMap((r) => [r.before, r.after])), locale);
  return {
    rows: page.map((r) => ({
      id: r.id,
      at: r.at.toISOString(),
      entity: r.entity,
      entityId: r.entityId,
      action: r.action,
      origin: r.origin,
      reason: r.reason,
      months: r.months,
      /** Months of the entry that were closed (or to revalidate) when listed. */
      closedMonths: r.months.filter((m) => closed.has(m)).map((m) => ({ month: m, status: closed.get(m)! })),
      /** Typed values only — the raw before/after never reaches the browser (QA11-01/10). */
      ...presentChanges(r.before, r.after, { names }),
    })),
    next: rows.length > f.limit ? page.at(-1)!.id : null,
    entities: entities.map((e) => e.entity),
  };
}
