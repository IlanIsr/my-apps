/**
 * « Reviewed — incomplete history » (D-048): the explicit review of a month before active tracking began.
 * It records — immutably — what was acknowledged as missing at that time; it never closes the month, never marks a line
 * or an operation reconciled, never freezes a report, sends nothing and moves no envelope. A later change of the month's
 * situation makes the latest review « outdated »; reviewing again adds a revision.
 */
import "server-only";

import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { z } from "zod";

import { monthReviews, statementLines } from "@/db/fin";
import { type IsoDate, type IsoMonth, compareDates, monthEnd, monthOf, monthStart } from "@/domain/dates";
import { type MonthReviewFacts, isHistoricalMonth, monthReviewState, reviewFingerprint } from "@/domain/month-review";

import { closingFacts } from "./closing";
import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { getPreferences } from "./preferences";
import { statsFrame } from "./stats";

const monthInput = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const reviewInput = z.object({ fingerprint: z.string().min(1).max(20_000), note: z.string().trim().min(1).max(500).nullable() }).strict();

/** What is known to be missing in the month, as it stands now. */
export async function monthReviewFacts(db: Executor, ctx: Ctx, m: IsoMonth, today: IsoDate): Promise<MonthReviewFacts> {
  const [{ facts }, frame, pending] = await Promise.all([
    closingFacts(db, ctx, m, today, null),
    statsFrame(db, ctx, { period: { key: "pick", month: m, from: null, to: null }, compare: "none", perspective: "purchase" }, today),
    db
      .select({ source: sql<"bank" | "card">`CASE WHEN ${statementLines.sourceKey} LIKE 'card:%' THEN 'card' ELSE 'bank' END`, kind: statementLines.kind, count: sql<number>`count(*)::int`, amount: sql<string>`coalesce(sum(${statementLines.amount}), 0)` })
      .from(statementLines)
      .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), eq(statementLines.outcome, "later"), gte(statementLines.date, monthStart(m)), lte(statementLines.date, monthEnd(m))))
      .groupBy(sql`1`, statementLines.kind),
  ]);
  const groups = pending.map((g) => ({ source: g.source, kind: g.kind, count: g.count, amount: Number(g.amount) }));
  return {
    month: m,
    pendingLines: { count: groups.reduce((s, g) => s + g.count, 0), amount: groups.reduce((s, g) => s + g.amount, 0), groups },
    unreconciled: facts.unreconciled,
    billResiduals: facts.billResiduals,
    unallocatedRepayments: { count: facts.unallocatedRepayments.count, amount: facts.unallocatedRepayments.amount },
    coverage: facts.coverage,
    outsideStatements: frame.outsideStatements,
    unknownBalances: facts.missingBalances,
    estimatedBalances: facts.estimatedBalances.map((b) => b.name),
  };
}

export interface MonthReviewView {
  month: IsoMonth;
  /** Before active tracking (only such a month is reviewed), and over. */
  reviewable: boolean;
  activeFrom: IsoMonth | null;
  facts: MonthReviewFacts;
  fingerprint: string;
  state: ReturnType<typeof monthReviewState>;
  history: { revision: number; reviewedAt: string; note: string | null; facts: MonthReviewFacts }[];
}

export async function monthReviewView(db: Executor, ctx: Ctx, m: string, today: IsoDate): Promise<MonthReviewView> {
  const month = monthInput.parse(m);
  const [prefs, facts, rows] = await Promise.all([
    getPreferences(db, ctx),
    monthReviewFacts(db, ctx, month, today),
    db.select().from(monthReviews).where(and(eq(monthReviews.ownerId, ctx.ownerId), eq(monthReviews.month, month))).orderBy(desc(monthReviews.revision)),
  ]);
  const activeFrom = prefs.tracking.activeFrom;
  return {
    month,
    reviewable: isHistoricalMonth(month, activeFrom) && compareDates(monthEnd(month), today) < 0,
    activeFrom,
    facts,
    fingerprint: reviewFingerprint(facts),
    state: monthReviewState(rows[0] ?? null, facts),
    history: rows.map((r) => ({ revision: r.revision, reviewedAt: r.reviewedAt.toISOString(), note: r.note, facts: r.facts as unknown as MonthReviewFacts })),
  };
}

/**
 * The user's explicit review: recorded only when the situation is the one the user saw (`fingerprint`), for a month
 * before active tracking. A new revision each time; nothing else is written.
 */
export async function reviewMonth(db: FinDb, ctx: Ctx, m: string, raw: unknown, today: IsoDate): Promise<{ revision: number }> {
  const month = monthInput.parse(m);
  const input = reviewInput.parse(raw);
  return inTransaction(db, async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`month-review:${ctx.ownerId}:${month}`}))`);
    const prefs = await getPreferences(tx, ctx);
    if (!isHistoricalMonth(month, prefs.tracking.activeFrom)) throw new ServiceError("forbidden-state", "actively-tracked");
    if (compareDates(monthEnd(month), today) >= 0 || monthOf(today) <= month) throw new ServiceError("forbidden-state", "not-over");
    const facts = await monthReviewFacts(tx, ctx, month, today);
    const fingerprint = reviewFingerprint(facts);
    if (fingerprint !== input.fingerprint) throw new ServiceError("conflict", "stale-review");
    const [last] = await tx.select({ revision: monthReviews.revision }).from(monthReviews).where(and(eq(monthReviews.ownerId, ctx.ownerId), eq(monthReviews.month, month))).orderBy(desc(monthReviews.revision)).limit(1);
    const revision = (last?.revision ?? 0) + 1;
    const [row] = await tx
      .insert(monthReviews)
      .values({ ownerId: ctx.ownerId, month, revision, facts: facts as unknown as Record<string, unknown>, fingerprint, note: input.note })
      .returning();
    await audit(tx, ctx, { entity: "month_review", entityId: row!.id, action: "create", before: null, after: { month, revision }, months: [month] });
    return { revision };
  });
}
