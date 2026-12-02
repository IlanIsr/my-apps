/**
 * Commerce › Magasins reads (spec §16, CM-02/06/07): personal spending per
 * merchant and per store, from the user's own purchases only (funding
 * personal, kind expense) — external receipts never have a transaction, so
 * they cannot reach these figures; their receipts are counted apart.
 */

import "server-only";

import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";

import { merchantAliases, merchants, receipts, stores, transactions } from "@/db/fin";
import { daysBetween } from "@/domain/dates";

import { type Ctx, type Executor, ServiceError } from "./core";

export interface SpendFigures {
  total: number;
  count: number;
  average: number | null;
  /** Average days between purchase days; null with fewer than two. */
  frequency: number | null;
  last: string | null;
}

function figures(rows: readonly { date: string; amount: number }[]): SpendFigures {
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const days = [...new Set(rows.map((r) => r.date))].sort();
  return {
    total,
    count: rows.length,
    average: rows.length ? Math.round(total / rows.length) : null,
    frequency: days.length > 1 ? Math.round(daysBetween(days[0]!, days.at(-1)!) / (days.length - 1)) : null,
    last: days.at(-1) ?? null,
  };
}

const personalPurchases = (ctx: Ctx) => and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.kind, "expense"), eq(transactions.funding, "personal"));

export async function merchantSummaries(db: Executor, ctx: Ctx) {
  const [ms, ss, as, txs, rc] = await Promise.all([
    db.select().from(merchants).where(and(eq(merchants.ownerId, ctx.ownerId), isNull(merchants.mergedIntoId), isNull(merchants.archivedAt))).orderBy(asc(merchants.nameKey)),
    db.select().from(stores).where(and(eq(stores.ownerId, ctx.ownerId), isNull(stores.mergedIntoId), isNull(stores.archivedAt))).orderBy(asc(stores.nameKey)),
    db.select({ merchantId: merchantAliases.merchantId, alias: merchantAliases.alias }).from(merchantAliases).where(eq(merchantAliases.ownerId, ctx.ownerId)),
    db.select({ merchantId: transactions.merchantId, storeId: transactions.storeId, date: transactions.date, amount: transactions.amount }).from(transactions).where(personalPurchases(ctx)),
    db
      .select({ merchantId: receipts.merchantId, n: sql<number>`count(*)::int` })
      .from(receipts)
      .where(eq(receipts.ownerId, ctx.ownerId))
      .groupBy(receipts.merchantId),
  ]);
  return ms.map((m) => {
    const mine = txs.filter((t) => t.merchantId === m.id);
    return {
      id: m.id,
      name: m.name,
      kind: m.kind,
      online: m.online,
      aliases: as.filter((a) => a.merchantId === m.id).map((a) => a.alias),
      stores: ss.filter((s) => s.merchantId === m.id).map((s) => ({ id: s.id, name: s.name, kind: s.kind, address: s.address, ...figures(mine.filter((t) => t.storeId === s.id)) })),
      unknownBranch: figures(mine.filter((t) => !t.storeId)),
      receipts: rc.find((r) => r.merchantId === m.id)?.n ?? 0,
      ...figures(mine),
    };
  });
}

export async function merchantDetail(db: Executor, ctx: Ctx, id: string) {
  const all = await merchantSummaries(db, ctx);
  const m = all.find((x) => x.id === id);
  if (!m) throw new ServiceError("not-found", "merchant");
  const [recent, recs] = await Promise.all([
    db
      .select({ id: transactions.id, date: transactions.date, amount: transactions.amount, storeId: transactions.storeId, receiptId: transactions.receiptId, method: transactions.method })
      .from(transactions)
      .where(and(personalPurchases(ctx), eq(transactions.merchantId, id)))
      .orderBy(desc(transactions.date), desc(transactions.createdAt))
      .limit(20),
    db
      .select({ id: receipts.id, date: receipts.date, kind: receipts.kind, status: receipts.status, storeId: receipts.storeId })
      .from(receipts)
      .where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.merchantId, id)))
      .orderBy(sql`${receipts.date} DESC NULLS FIRST`)
      .limit(20),
  ]);
  return { merchant: m, recent, receipts: recs };
}

/** Every active store with its merchant (pickers). */
export async function storeChoices(db: Executor, ctx: Ctx) {
  return db
    .select({ id: stores.id, name: stores.name, merchantId: merchants.id, merchant: merchants.name })
    .from(stores)
    .innerJoin(merchants, and(eq(merchants.ownerId, stores.ownerId), eq(merchants.id, stores.merchantId)))
    .where(and(eq(stores.ownerId, ctx.ownerId), isNull(stores.archivedAt), isNull(stores.mergedIntoId)))
    .orderBy(asc(merchants.nameKey), asc(stores.nameKey));
}
