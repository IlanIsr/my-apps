/**
 * Month facts shared by « À vérifier » (server/quality.ts) and the monthly
 * closing (server/closing.ts): statement sources and their coverage,
 * unresolved statement lines, operations without a statement line,
 * card-bill residuals, month-end balances. Read-only, owner-scoped.
 */
import "server-only";

import { and, eq, gte, isNotNull, lte, sql } from "drizzle-orm";

import { accounts, balanceSnapshots, cardConfigVersions, cards, statementLines, transactionSettlements, transactions } from "@/db/fin";
import { type BalanceMovement, type Snapshot, coveredThrough, monthEndBalance, snapshotAt } from "@/domain/balances";
import { objectActiveIn, versionAt } from "@/domain/config-history";
import { type IsoDate, type IsoMonth, addDays, compareDates, daysBetween, monthEnd, monthStart } from "@/domain/dates";
import { type RequirementPeriod, monthCoverage } from "@/domain/imports/coverage";

import type { Ctx, Executor } from "./core";
import { coverageInputs } from "./imports";
import { getPreferences } from "./preferences";
import { postingsForRange } from "./transactions";

/** Days in a list of inclusive ranges. */
export function rangeDays(ranges: readonly { from: IsoDate; to: IsoDate }[]): number {
  return ranges.reduce((s, r) => s + daysBetween(r.from, r.to) + 1, 0);
}

export interface SourceInfo {
  key: string;
  name: string;
  kind: "card" | "bank";
  /** Deferred-debit card in that month. */
  deferred: boolean;
  liquid: boolean;
  archived: boolean;
}

/** Every statement source (bank accounts and cards) with its name and, for cards, the debit type in force in `month`. */
export async function statementSources(db: Executor, ctx: Ctx, month: IsoMonth): Promise<SourceInfo[]> {
  const [accs, cs, cfg] = await Promise.all([
    db.select().from(accounts).where(eq(accounts.ownerId, ctx.ownerId)),
    db.select().from(cards).where(eq(cards.ownerId, ctx.ownerId)),
    db.select().from(cardConfigVersions).where(eq(cardConfigVersions.ownerId, ctx.ownerId)),
  ]);
  return [
    ...accs.map((a) => ({ key: `acc:${a.id}`, name: a.name, kind: "bank" as const, deferred: false, liquid: a.liquid, archived: !!a.archivedAt })),
    ...cs.map((c) => {
      const v = versionAt(
        cfg.filter((x) => x.cardId === c.id),
        month,
      );
      return { key: `card:${c.id}`, name: c.name, kind: "card" as const, deferred: v?.debitType === "deferred", liquid: false, archived: !!c.archivedAt };
    }),
  ];
}

export interface MonthSourceCoverage {
  key: string;
  missing: number;
  unknown: number;
  required: boolean;
}

/** A month's statement coverage, overall and per required source (elapsed days only). */
export async function monthStatementCoverage(db: Executor, ctx: Ctx, month: IsoMonth, today: IsoDate, inputs?: { requirements: RequirementPeriod[]; periods: { key: string; from: IsoDate; to: IsoDate }[] }) {
  const cov = inputs ?? (await coverageInputs(db, ctx));
  const c = monthCoverage(month, cov.requirements, cov.periods, today);
  const sources: MonthSourceCoverage[] = c.sources.map((s) => ({ key: s.key, missing: rangeDays(s.missing), unknown: rangeDays(s.unknown) + s.undetermined, required: s.applicable > 0 || s.undetermined > 0 }));
  return {
    status: c.status,
    ratio: c.ratio,
    missing: sources.reduce((a, s) => a + s.missing, 0),
    unknown: sources.reduce((a, s) => a + s.unknown, 0),
    sources,
  };
}

/** Applied statement lines still « later » (unresolved) dated in the month. */
export async function unresolvedLines(db: Executor, ctx: Ctx, month: IsoMonth): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(statementLines)
    .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), eq(statementLines.outcome, "later"), gte(statementLines.date, monthStart(month)), lte(statementLines.date, monthEnd(month))));
  return r?.n ?? 0;
}

/**
 * Operations of the month paid from a source whose statements are required
 * that day, with no applied statement line (directly, on one of their
 * settlements, or through a reconciled card bill) — « transactions sans
 * ligne de relevé ». Cash and third-party payments have no statement.
 */
export async function unreconciledOperations(db: Executor, ctx: Ctx, month: IsoMonth, today: IsoDate, requirements: readonly RequirementPeriod[]): Promise<{ count: number; amount: number; ids: string[] }> {
  const to = compareDates(monthEnd(month), today) < 0 ? monthEnd(month) : today;
  if (compareDates(monthStart(month), to) > 0) return { count: 0, amount: 0, ids: [] };
  const rows = await db
    .select({ id: transactions.id, date: transactions.date, amount: transactions.amount, accountId: transactions.accountId, cardId: transactions.cardId })
    .from(transactions)
    .where(
      and(
        eq(transactions.ownerId, ctx.ownerId),
        gte(transactions.date, monthStart(month)),
        lte(transactions.date, to),
        eq(transactions.funding, "personal"),
        sql`${transactions.kind} <> 'card_settlement'`,
        sql`(${transactions.cardId} IS NOT NULL OR ${transactions.accountId} IS NOT NULL)`,
        sql`NOT EXISTS (SELECT 1 FROM fin.statement_lines l WHERE l.owner_id = ${transactions.ownerId} AND l.state = 'applied' AND l.transaction_id = ${transactions.id})`,
        sql`NOT EXISTS (SELECT 1 FROM fin.transaction_settlements s JOIN fin.statement_lines l ON l.owner_id = s.owner_id AND l.settlement_id = s.id AND l.state = 'applied' WHERE s.owner_id = ${transactions.ownerId} AND s.transaction_id = ${transactions.id})`,
        sql`NOT EXISTS (SELECT 1 FROM fin.transaction_settlements s WHERE s.owner_id = ${transactions.ownerId} AND s.transaction_id = ${transactions.id} AND s.via_card_bill_id IS NOT NULL)`,
      ),
    );
  const required = (key: string, d: IsoDate) => requirements.some((r) => r.key === key && compareDates(r.from, d) <= 0 && (r.to === null || compareDates(d, r.to) <= 0));
  const out = rows.filter((r) => required(r.cardId ? `card:${r.cardId}` : `acc:${r.accountId}`, r.date));
  return { count: out.length, amount: out.reduce((s, r) => s + Math.abs(r.amount), 0), ids: out.map((r) => r.id) };
}

/** Card-bill debits of a range not explained by their linked operations (one per bill). */
export async function billResiduals(db: Executor, ctx: Ctx, from: IsoDate, to: IsoDate): Promise<{ billId: string; date: IsoDate | null; amount: number; signed: number }[]> {
  const { postings } = await postingsForRange(db, ctx, from, to);
  const by = new Map<string, { date: IsoDate | null; amount: number; signed: number }>();
  for (const p of postings.filter((x) => x.measure === "external_cash" && x.unreconciled)) {
    const e = by.get(p.sourceId) ?? { date: p.date, amount: 0, signed: 0 };
    e.amount += Math.abs(p.amount);
    // with its sign: positive when the bank debited more than the linked operations explain, negative when less
    e.signed -= p.amount;
    by.set(p.sourceId, e);
  }
  return [...by].map(([billId, e]) => ({ billId, ...e })).filter((x) => x.amount !== 0);
}

/** The latest active declaration of each account dated on or before `asOf`. */
export async function declaredAt(db: Executor, ctx: Ctx, asOf: IsoDate): Promise<Map<string, { amount: number; date: IsoDate }>> {
  const rows = await db
    .select({ accountId: balanceSnapshots.accountId, amount: balanceSnapshots.amount, date: balanceSnapshots.date })
    .from(balanceSnapshots)
    .where(and(eq(balanceSnapshots.ownerId, ctx.ownerId), lte(balanceSnapshots.date, asOf), sql`${balanceSnapshots.supersededById} IS NULL`))
    .orderBy(balanceSnapshots.date);
  const out = new Map<string, { amount: number; date: IsoDate }>();
  for (const r of rows) out.set(r.accountId, { amount: r.amount, date: r.date });
  return out;
}

/**
 * Month-end balance of every account that existed in the month (D-025):
 * declared for the last day (exact, possibly typed in afterwards), else
 * estimated from the latest earlier declaration + the confirmed movements
 * after it, with the statement coverage of those days; unknown when nothing
 * was declared on or before the month end.
 */
export async function monthEndBalances(db: Executor, ctx: Ctx, month: IsoMonth, cov?: { periods: { key: string; from: IsoDate; to: IsoDate }[] }) {
  const end = monthEnd(month);
  const [accs, snaps, prefs, coverage] = await Promise.all([
    db.select().from(accounts).where(eq(accounts.ownerId, ctx.ownerId)),
    db.select().from(balanceSnapshots).where(eq(balanceSnapshots.ownerId, ctx.ownerId)),
    getPreferences(db, ctx),
    cov ? Promise.resolve(cov) : coverageInputs(db, ctx),
  ]);
  const thresholds = { attentionDays: prefs.freshness.balanceAttentionDays, unreliableDays: prefs.freshness.balanceUnreliableDays };
  const live = accs.filter((a) => objectActiveIn(a.archivedAt, month));
  const snapsOf = (id: string): Snapshot[] => snaps.filter((x) => x.accountId === id).map((x) => ({ id: x.id, date: x.date, amount: x.amount, supersededBy: x.supersededById }));
  const bases = new Map(live.map((a) => [a.id, snapshotAt(snapsOf(a.id), end)]));
  const starts = [...bases.values()].filter((x): x is Snapshot => !!x && x.date !== end).map((x) => x.date).sort();
  const ledger = starts.length ? await postingsForRange(db, ctx, starts[0]!, end) : { postings: [], undated: [], recognisedOn: {} as Record<string, IsoDate> };
  return live.map((a) => {
    const base = bases.get(a.id) ?? null;
    const after = (d: IsoDate | null) => !!base && d !== null && compareDates(d, base.date) > 0;
    const moves: BalanceMovement[] = [
      ...ledger.postings
        .filter((p) => p.measure === "account_cash" && p.accountId === a.id)
        .map((p) => ({ date: p.date, amount: p.amount, certainty: p.certainty === "confirmed" ? ("confirmed" as const) : p.certainty === "expected" ? ("expected" as const) : ("unknown" as const), sourceId: p.sourceId })),
      ...ledger.undated
        .filter((p) => p.measure === "account_cash" && p.accountId === a.id && after(ledger.recognisedOn[p.sourceId] ?? null))
        .map((p) => ({ date: null, amount: p.amount, certainty: "unknown" as const, sourceId: p.sourceId })),
    ];
    const unassigned = ledger.undated.concat(ledger.postings).filter((p) => p.measure === "account_cash" && !p.accountId && after(p.date ?? ledger.recognisedOn[p.sourceId] ?? null));
    const periods = coverage.periods.filter((p) => p.key === `acc:${a.id}`);
    // the days after the declaration covered by imported statements: none imported → no statement; else up to the first gap
    const coverageEnd = !base ? undefined : !periods.length ? null : (coveredThrough(periods, addDays(base.date, 1), end) ?? base.date);
    const r = monthEndBalance(snapsOf(a.id), moves, end, thresholds, { coverageEnd, unassigned: { count: unassigned.length, amount: unassigned.reduce((x, p) => x + p.amount, 0) } });
    return { accountId: a.id, name: a.name, type: a.type, liquid: a.liquid, ...r };
  });
}

export type MonthEndRow = Awaited<ReturnType<typeof monthEndBalances>>[number];

/** Settlements with no known date (shown as such, never placed on an invented date). */
export async function undatedSettlements(db: Executor, ctx: Ctx): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(transactionSettlements)
    .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), sql`${transactionSettlements.date} IS NULL`, isNotNull(transactionSettlements.transactionId)));
  return r?.n ?? 0;
}
