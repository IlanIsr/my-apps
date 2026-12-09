/**
 * « À vérifier » (spec §32): the owner's open data-quality points, computed
 * from the data as it stands (nothing stored but the acknowledgements).
 * Also the source of the dashboard's critical alerts and of the closing's
 * « points À vérifier » steps.
 */
import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { cards, categories, monthClosings, receipts, reviewAcks, statementLines, transactions } from "@/db/fin";
import { operationHref } from "@/domain/stats/drill";
import { type IsoDate, addDays, compareDates, daysBetween, monthEnd, monthOf, monthStart, shiftMonth } from "@/domain/dates";
import { NO_PENDING_FILTER, pendingQuery } from "@/domain/imports/pending";
import { type QualityItem, type ReviewAck, headerCount, qualityItem, residualParts, sortItems, splitAcknowledged } from "@/domain/quality";

import { accountBalances } from "./balances";
import { budgetMonth } from "./budgets";
import { listCommitments } from "./commitments";
import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { coverageInputs, pendingLines } from "./imports";
import { billResiduals, monthStatementCoverage, statementSources, undatedSettlements } from "./month-facts";
import { getPreferences } from "./preferences";
import { productDuplicateSuggestions } from "./products";
import { plannedOccurrences } from "./recurring";
import { parseInput as parse } from "./validate";

/** Complete months looked at for statements, residuals and overdue operations. */
const LOOKBACK_MONTHS = 6;

/** Category subject: its name, or `#<default key>` (worded by the UI in the user's language). */
function categorySubject(c: { name: string | null; defaultKey: string | null } | undefined): string | null {
  return c ? (c.name ?? (c.defaultKey ? `#${c.defaultKey}` : null)) : null;
}

/** Every point, open or not (acknowledgements applied by `reviewState`). */
export async function qualityItems(db: Executor, ctx: Ctx, today: IsoDate): Promise<QualityItem[]> {
  const cur = monthOf(today);
  const from = monthStart(shiftMonth(cur, -LOOKBACK_MONTHS));
  const prefs = await getPreferences(db, ctx);
  const [balances, budget, cats, stale, pend, cov, sources, residuals, undated, commitments, occ, pendingRefunds, drafts, productDupes, dupes] = await Promise.all([
    accountBalances(db, ctx, today),
    budgetMonth(db, ctx, cur, today),
    db.select({ id: categories.id, name: categories.name, defaultKey: categories.defaultKey }).from(categories).where(eq(categories.ownerId, ctx.ownerId)),
    db.select({ month: monthClosings.month }).from(monthClosings).where(and(eq(monthClosings.ownerId, ctx.ownerId), eq(monthClosings.status, "revalidate"))),
    pendingLines(db, ctx),
    coverageInputs(db, ctx),
    statementSources(db, ctx, cur),
    billResiduals(db, ctx, from, today),
    undatedSettlements(db, ctx),
    listCommitments(db, ctx, today),
    plannedOccurrences(db, ctx, addDays(today, -366), today, today),
    db.select({ id: transactions.id, date: transactions.date, amount: transactions.amount }).from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.kind, "refund"), eq(transactions.status, "pending"))),
    db.select({ n: sql<number>`count(*)::int` }).from(receipts).where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.status, "draft"))),
    productDuplicateSuggestions(db, ctx),
    possibleDuplicates(db, ctx, from),
  ]);
  const catById = new Map(cats.map((c) => [c.id, c]));
  // the card each unexplained settlement belongs to (shown beside the alert)
  const billCards = residuals.length
    ? await db
        .select({ id: transactions.id, cardId: cards.id, name: cards.name, last4: cards.last4 })
        .from(transactions)
        .innerJoin(cards, and(eq(cards.ownerId, transactions.ownerId), eq(cards.id, transactions.cardId)))
        .where(and(eq(transactions.ownerId, ctx.ownerId), inArray(transactions.id, residuals.map((r) => r.billId))))
    : [];
  const cardOf = new Map(billCards.map((c) => [c.id, c.last4 ? `${c.name} ••${c.last4}` : c.name]));
  // REAL-028: what the card's own statement still holds for each of those debit days (lines left « later »)
  const waiting = billCards.length
    ? await db
        .select({ sourceKey: statementLines.sourceKey, chargeDate: statementLines.chargeDate, amount: statementLines.amount })
        .from(statementLines)
        .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), eq(statementLines.outcome, "later"), inArray(statementLines.sourceKey, [...new Set(billCards.map((c) => `card:${c.cardId}`))])))
    : [];
  const cardIdOf = new Map(billCards.map((c) => [c.id, c.cardId]));
  const partsOf = (r: { billId: string; date: IsoDate | null; signed: number }) => {
    const source = cardIdOf.has(r.billId) ? `card:${cardIdOf.get(r.billId)}` : null;
    const lines = source && r.date ? waiting.filter((l) => l.sourceKey === source && l.chargeDate === r.date) : [];
    // a statement line is signed from the card's side: a purchase is negative, a credit positive
    return { source, parts: residualParts(r.signed, { count: lines.length, net: lines.reduce((s, l) => s - l.amount, 0) }) };
  };
  const name = new Map(sources.map((s) => [s.key, s.name]));
  const items: QualityItem[] = [];
  const add = (d: Parameters<typeof qualityItem>[0]) => items.push(qualityItem(d));

  // finance: liquid accounts projected below zero this month; budgets over
  for (const b of balances.filter((x) => x.liquid && !x.archived && x.projection.projected !== null && x.projection.projected < 0)) {
    add({ key: `neg:${b.accountId}`, kind: "negative-projection", subject: b.name, amount: b.projection.projected, date: b.projection.until, months: [cur], href: `/statistics/finances/accounts/${b.accountId}` });
  }
  for (const l of budget.lines.filter((x) => x.state === "over")) {
    add({ key: `budget:${l.budgetId}:${cur}`, kind: "budget-over", subject: categorySubject(catById.get(l.categoryId)), amount: l.spent - l.amount, months: [cur], href: `/statistics/budgets?month=${cur}` });
  }
  // closings changed after confirmation
  for (const s of stale) add({ key: `closing:${s.month}`, kind: "stale-closing", subject: s.month, months: [s.month], href: `/statistics/closings/${s.month}` });
  // reconciliation: lines left « later », card bills not explained
  const later = new Map<string, number>();
  for (const p of pend) later.set(p.month, (later.get(p.month) ?? 0) + p.n);
  // each alert opens what it is about (REAL-029): the month's pending lines, the card settlement itself in its context
  for (const [m, n] of later) add({ key: `later:${m}`, kind: "deferred-lines", count: n, months: [m], href: `/transactions/imports?from=${monthStart(m)}&to=${monthEnd(m)}#pending` });
  for (const r of residuals) {
    const { source, parts } = partsOf(r);
    add({
      key: `bill:${r.billId}`,
      kind: "card-bill-residual",
      context: cardOf.get(r.billId) ?? null,
      amount: r.amount,
      date: r.date,
      months: r.date ? [monthOf(r.date)] : [],
      parts,
      // what can be acted on first: the statement lines still waiting for that debit day; otherwise the debit itself
      href:
        parts.pending && source && r.date
          ? `/transactions/imports${pendingQuery({ ...NO_PENDING_FILTER, source, charge: r.date })}#pending`
          : operationHref(r.billId, r.date ? { from: r.date, to: r.date, perspective: "settlement", kinds: ["card_bill"] } : undefined),
    });
  }
  // statements: missing / undetermined days of the elapsed months
  for (let k = LOOKBACK_MONTHS; k >= 0; k--) {
    const m = shiftMonth(cur, -k);
    const c = await monthStatementCoverage(db, ctx, m, today, cov);
    for (const s of c.sources) {
      if (s.missing > 0) add({ key: `coverage:${s.key}:${m}`, kind: "missing-statements", subject: name.get(s.key) ?? null, count: s.missing, months: [m], href: `/transactions/imports?cov=${m}` });
      else if (s.unknown > 0) add({ key: `undetermined:${s.key}:${m}`, kind: "undetermined-statements", subject: name.get(s.key) ?? null, count: s.unknown, months: [m], href: `/transactions/imports?cov=${m}` });
    }
  }
  if (undated > 0) add({ key: "undated", kind: "undated-settlements", count: undated, href: "/transactions?settlement=unknown" });
  // balances: liquid accounts never declared or declared too long ago
  for (const b of balances.filter((x) => x.liquid && !x.archived)) {
    const f = b.estimate.freshness;
    if (f.status === "never") add({ key: `bal:${b.accountId}`, kind: "balance-never", subject: b.name, href: `/statistics/finances/accounts/${b.accountId}` });
    else if (f.status === "old") add({ key: `bal:${b.accountId}`, kind: "balance-old", subject: b.name, count: f.ageDays, date: b.declared?.date ?? null, href: `/statistics/finances/accounts/${b.accountId}` });
  }
  // loans, debts, receivables not confirmed within the reliability threshold
  for (const c of commitments.commitments.filter((x) => !x.archived && !x.closed && x.type !== "installment")) {
    const age = c.lastDeclared ? daysBetween(c.lastDeclared.date, today) : null;
    if (age === null || age > prefs.freshness.balanceUnreliableDays) {
      add({ key: `commit:${c.id}`, kind: "commitment-unconfirmed", subject: c.name, count: age, date: c.lastDeclared?.date ?? null, href: `/statistics/finances/commitments/${c.id}` });
    }
  }
  // planned operations past their date, never confirmed
  for (const o of occ.filter((x) => x.state === "awaiting")) {
    add({ key: `occ:${o.ruleId}:${o.dueDate}`, kind: "awaiting-occurrence", subject: o.ruleName, amount: o.amount, date: o.dueDate, months: [monthOf(o.dueDate)], href: "/transactions/planned" });
  }
  // duplicates, receipts, refunds, products
  for (const d of dupes) add({ key: `dup:${d.a}:${d.b}`, kind: "possible-duplicate", subject: d.merchant, amount: d.amount, date: d.date, months: [monthOf(d.date)], href: operationHref(d.a) });
  if (drafts[0]!.n > 0) add({ key: "receipt-drafts", kind: "receipt-draft", count: drafts[0]!.n, href: "/commerce/stores" });
  for (const r of pendingRefunds) add({ key: `refund:${r.id}`, kind: "pending-refund", amount: r.amount, date: r.date, href: operationHref(r.id) });
  if (productDupes.length) add({ key: "product-duplicates", kind: "product-duplicates", count: productDupes.length, href: "/commerce/products?dupes=1" });
  return sortItems(items);
}

/**
 * Same merchant, same amount, same day, two personal expenses, neither
 * reconciled with a statement line — never assumed to be a duplicate: the
 * user decides (acknowledging keeps both).
 */
async function possibleDuplicates(db: Executor, ctx: Ctx, from: IsoDate) {
  const rows = await db.execute<{ a: string; b: string; date: string; amount: string; merchant: string | null }>(sql`
    SELECT a.id AS a, b.id AS b, a.date::text AS date, a.amount::text AS amount, m.name AS merchant
      FROM fin.transactions a
      JOIN fin.transactions b ON b.owner_id = a.owner_id AND b.date = a.date AND b.amount = a.amount AND b.merchant_id = a.merchant_id AND b.kind = a.kind AND a.id < b.id
      LEFT JOIN fin.merchants m ON m.owner_id = a.owner_id AND m.id = a.merchant_id
     WHERE a.owner_id = ${ctx.ownerId} AND a.kind = 'expense' AND a.funding = 'personal' AND a.date >= ${from}::date AND a.merchant_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM fin.statement_lines l WHERE l.owner_id = a.owner_id AND l.state = 'applied' AND l.transaction_id IN (a.id, b.id))
     ORDER BY a.date DESC LIMIT 50`);
  const list = (Array.isArray(rows) ? rows : (rows as { rows: unknown[] }).rows) as { a: string; b: string; date: string; amount: string; merchant: string | null }[];
  return list.map((r) => ({ a: r.a, b: r.b, date: r.date, amount: Number(r.amount), merchant: r.merchant }));
}

export async function reviewAcksOf(db: Executor, ctx: Ctx): Promise<ReviewAck[]> {
  const rows = await db.select().from(reviewAcks).where(eq(reviewAcks.ownerId, ctx.ownerId));
  return rows.map((r) => ({ itemKey: r.itemKey, fingerprint: r.fingerprint, note: r.note, ackedAt: r.ackedAt.toISOString() }));
}

/** Open and acknowledged points, and the header count. */
export async function reviewState(db: Executor, ctx: Ctx, today: IsoDate) {
  const [items, acks] = await Promise.all([qualityItems(db, ctx, today), reviewAcksOf(db, ctx)]);
  const { open, acknowledged } = splitAcknowledged(items, acks);
  return { open, acknowledged, count: headerCount(open) };
}

export const ackInput = z.object({ key: z.string().min(1).max(200), fingerprint: z.string().min(1).max(500), note: z.string().trim().max(300).default("") }).strict();

/** Acknowledges a point as it is now (refused for a critical accounting inconsistency or a point that changed meanwhile). */
export async function acknowledgeItem(db: FinDb, ctx: Ctx, raw: z.input<typeof ackInput>, today: IsoDate) {
  const input = parse(ackInput, raw);
  const item = (await qualityItems(db, ctx, today)).find((i) => i.key === input.key);
  if (!item) throw new ServiceError("not-found", "item");
  if (!item.ackable) throw new ServiceError("forbidden-state", "not-ackable");
  if (item.fingerprint !== input.fingerprint) throw new ServiceError("stale", "item-changed");
  return inTransaction(db, async (tx) => {
    await tx
      .insert(reviewAcks)
      .values({ ownerId: ctx.ownerId, itemKey: item.key, fingerprint: item.fingerprint, note: input.note || null })
      .onConflictDoUpdate({ target: [reviewAcks.ownerId, reviewAcks.itemKey], set: { fingerprint: item.fingerprint, note: input.note || null, ackedAt: new Date() } });
    await audit(tx, ctx, { entity: "review_item", entityId: item.key, action: "acknowledge", after: { kind: item.kind, fingerprint: item.fingerprint }, months: item.months });
    return item;
  });
}

export async function reopenItem(db: FinDb, ctx: Ctx, key: string) {
  return inTransaction(db, async (tx) => {
    const [r] = await tx.delete(reviewAcks).where(and(eq(reviewAcks.ownerId, ctx.ownerId), eq(reviewAcks.itemKey, key))).returning();
    if (!r) throw new ServiceError("not-found", "ack");
    await audit(tx, ctx, { entity: "review_item", entityId: key, action: "reopen", before: { fingerprint: r.fingerprint } });
  });
}

/** Points concerning a month (closing steps 8–9). */
export function itemsOfMonth(items: readonly QualityItem[], month: string): QualityItem[] {
  return items.filter((i) => i.months.includes(month) || (i.months.length === 0 && false));
}

/** Months whose end is before today (closable candidates). */
export function isPastMonth(month: string, today: IsoDate): boolean {
  return compareDates(monthEnd(month), today) < 0;
}
