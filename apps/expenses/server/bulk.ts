/**
 * Bulk edits of the register (spec §24 « Bulk operations », TX-06, SET-18):
 * recategorise, set the fixed / variable nature or the recurring flag on a
 * selection. Always previewed first (records, amounts by month and by
 * current category, records left untouched with their reason, closed months
 * — none until closing exists); the apply step recomputes the preview under
 * row locks and refuses it as stale if anything changed. Amounts never
 * change. A split transaction is never recategorised by a simple bulk edit
 * (ambiguous): it is skipped and explained.
 */
import "server-only";

import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { categories, transactionAllocations, transactionLinks, transactionSettlements, transactions } from "@/db/fin";
import { monthOf } from "@/domain/dates";
import { MoneySum } from "@/domain/money";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";

export const bulkChange = z.discriminatedUnion("type", [
  z.object({ type: z.literal("category"), categoryId: z.uuid() }).strict(),
  z.object({ type: z.literal("nature"), value: z.enum(["fixed", "variable"]).nullable() }).strict(),
  z.object({ type: z.literal("recurring"), value: z.boolean() }).strict(),
  z.object({ type: z.literal("note"), value: z.string().trim().min(1).max(120) }).strict(),
  z.object({ type: z.literal("delete") }).strict(),
]);
export type BulkChange = z.infer<typeof bulkChange>;

export type SkipReason = "not-found" | "kind" | "split" | "category-kind" | "unchanged" | "too-long" | "refunded" | "reconciled";

export interface BulkPreview {
  eligible: string[];
  total: number;
  byMonth: { month: string; amount: number; count: number }[];
  /** Recategorisation: where the records come from. */
  fromCategories: { categoryId: string | null; amount: number; count: number }[];
  skipped: { id: string; reason: SkipReason }[];
  /** Closed months that would need revalidation (closing arrives in Phase 10). */
  closedMonths: string[];
}

const idList = z.array(z.uuid()).min(1).max(2000);
const CATEGORISABLE = { expense: "expense", income: "income" } as const;

async function compute(db: Executor, ctx: Ctx, ids: string[], change: BulkChange, lock: boolean): Promise<BulkPreview> {
  const sel = db.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), inArray(transactions.id, ids)));
  const txs = lock ? await sel.for("no key update") : await sel;
  const allocs = txs.length
    ? await db.select().from(transactionAllocations).where(and(eq(transactionAllocations.ownerId, ctx.ownerId), inArray(transactionAllocations.transactionId, txs.map((t) => t.id))))
    : [];
  let target: { kind: string } | null = null;
  if (change.type === "category") {
    const [c] = await db.select({ kind: categories.kind, archivedAt: categories.archivedAt }).from(categories).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, change.categoryId)));
    if (!c || c.archivedAt) throw new ServiceError("invalid-reference", "category");
    target = c;
  }
  const found = new Map(txs.map((t) => [t.id, t]));
  const [targets, billed] =
    change.type === "delete" && txs.length
      ? await Promise.all([
          db.select({ id: transactionLinks.toId }).from(transactionLinks).where(and(eq(transactionLinks.ownerId, ctx.ownerId), inArray(transactionLinks.toId, txs.map((t) => t.id)))),
          db
            .select({ id: transactionSettlements.transactionId, bill: transactionSettlements.viaCardBillId })
            .from(transactionSettlements)
            .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), inArray(transactionSettlements.transactionId, txs.map((t) => t.id)))),
        ])
      : [[], []];
  const refunded = new Set(targets.map((x) => x.id));
  const reconciled = new Set(billed.filter((x) => x.bill).map((x) => x.id));
  const out: BulkPreview = { eligible: [], total: 0, byMonth: [], fromCategories: [], skipped: [], closedMonths: [] };
  const total = new MoneySum();
  const months = new Map<string, { s: MoneySum; n: number }>();
  const froms = new Map<string | null, { s: MoneySum; n: number }>();
  for (const id of [...new Set(ids)]) {
    const t = found.get(id);
    if (!t) {
      out.skipped.push({ id, reason: "not-found" });
      continue;
    }
    const a = allocs.filter((x) => x.transactionId === id);
    let reason: SkipReason | null = null;
    if (change.type === "category") {
      const kindOfCategory = CATEGORISABLE[t.kind as keyof typeof CATEGORISABLE];
      const cats = new Set(a.map((x) => x.categoryId));
      if (!kindOfCategory) reason = "kind";
      else if (cats.size > 1) reason = "split";
      else if (kindOfCategory !== target!.kind) reason = "category-kind";
      else if (cats.size === 1 && cats.has(change.categoryId)) reason = "unchanged";
    } else if (change.type === "delete") {
      if (t.kind === "card_settlement") reason = "kind";
      else if (refunded.has(id)) reason = "refunded";
      else if (reconciled.has(id)) reason = "reconciled";
    } else if (change.type === "note") {
      if ((t.note ?? "").includes(change.value)) reason = "unchanged";
      else if ((t.note ? t.note.length + 3 : 0) + change.value.length > 300) reason = "too-long";
    } else if (change.type === "nature" ? t.fixedVariable === change.value : t.recurring === change.value) reason = "unchanged";
    if (reason) {
      out.skipped.push({ id, reason });
      continue;
    }
    out.eligible.push(id);
    total.add(t.amount);
    const m = months.get(monthOf(t.date)) ?? { s: new MoneySum(), n: 0 };
    m.s.add(t.amount);
    m.n++;
    months.set(monthOf(t.date), m);
    const from = a[0]?.categoryId ?? null;
    const f = froms.get(from) ?? { s: new MoneySum(), n: 0 };
    f.s.add(t.amount);
    f.n++;
    froms.set(from, f);
  }
  out.total = total.value();
  out.byMonth = [...months].sort(([x], [y]) => (x < y ? -1 : 1)).map(([month, v]) => ({ month, amount: v.s.value(), count: v.n }));
  out.fromCategories = [...froms].map(([categoryId, v]) => ({ categoryId, amount: v.s.value(), count: v.n }));
  return out;
}

export async function previewBulk(db: Executor, ctx: Ctx, rawIds: string[], rawChange: BulkChange): Promise<BulkPreview> {
  const ids = idList.parse(rawIds);
  const change = bulkChange.parse(rawChange);
  return compute(db, ctx, ids, change, false);
}

/** Applies a previewed bulk edit; `expected` is what the preview showed. */
export async function applyBulk(
  db: FinDb,
  ctx: Ctx,
  rawIds: string[],
  rawChange: BulkChange,
  expected: { eligible: number; total: number },
): Promise<BulkPreview> {
  const ids = idList.parse(rawIds);
  const change = bulkChange.parse(rawChange);
  return inTransaction(db, async (tx) => {
    const p = await compute(tx, ctx, ids, change, true);
    if (p.eligible.length !== expected.eligible || p.total !== expected.total) throw new ServiceError("stale", "selection changed since the preview");
    if (p.eligible.length === 0) return p;
    if (change.type === "category") {
      await tx
        .update(transactionAllocations)
        .set({ categoryId: change.categoryId })
        .where(and(eq(transactionAllocations.ownerId, ctx.ownerId), inArray(transactionAllocations.transactionId, p.eligible)));
    } else if (change.type === "delete") {
      for (const id of p.eligible) {
        const [before] = await tx.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, id)));
        await tx.delete(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, id)));
        await audit(tx, { ...ctx, reason: ctx.reason ?? "bulk delete" }, { entity: "transaction", entityId: id, action: "delete", before, months: [monthOf(before!.date)] });
      }
      return p;
    } else if (change.type === "note") {
      for (const id of p.eligible) {
        const [t] = await tx.select({ note: transactions.note }).from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, id)));
        await tx
          .update(transactions)
          .set({ note: t!.note ? `${t!.note} · ${change.value}` : change.value })
          .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, id)));
      }
    } else {
      await tx
        .update(transactions)
        .set(change.type === "nature" ? { fixedVariable: change.value } : { recurring: change.value })
        .where(and(eq(transactions.ownerId, ctx.ownerId), inArray(transactions.id, p.eligible)));
    }
    for (const id of p.eligible) {
      await audit(tx, { ...ctx, reason: ctx.reason ?? `bulk ${change.type}` }, { entity: "transaction", entityId: id, action: `bulk-${change.type}`, after: change, months: p.byMonth.map((m) => m.month) });
    }
    return p;
  });
}
