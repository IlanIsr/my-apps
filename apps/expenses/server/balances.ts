/**
 * Account balances (spec §11.1–11.3): declared snapshots (the only
 * authoritative balance), corrections that supersede without erasing, and
 * the derived estimated and projected balances with their gaps.
 *
 * Movements come from the ledger's postings (account cash at its debit
 * date); projections add unresolved recurring occurrences. Nothing computed
 * is ever stored as a balance. Owner-scoped, audited.
 */
import "server-only";

import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

import { accounts, balanceSnapshots } from "@/db/fin";
import { type BalanceMovement, type Estimate, type Projection, type Snapshot, estimateBalance, projectBalance, snapshotAt } from "@/domain/balances";
import { objectActiveIn } from "@/domain/config-history";
import { type IsoDate, addDays, compareDates, isIsoDate, monthEnd, monthOf } from "@/domain/dates";
import { occurrenceMovement } from "@/domain/occurrences";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { entryContext } from "./entry";
import { emptyDraft } from "@/domain/entry";
import { getPreferences } from "./preferences";
import { likelyEnteredOccurrences, loadRules, planned } from "./recurring";
import { postingsForRange } from "./transactions";

export type SnapshotRow = typeof balanceSnapshots.$inferSelect;

const date = z.string().refine(isIsoDate, "date");

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}

export const declareInput = z
  .object({
    accountId: z.uuid(),
    date,
    /** Signed agorot (an overdrawn account is negative). */
    amount: z.number().int().safe(),
    note: z.string().trim().max(300).default(""),
  })
  .strict();

/** Declares the balance read on the bank at a date (never in the future). History is kept. */
export async function declareBalance(db: FinDb, ctx: Ctx, raw: z.input<typeof declareInput>, today: IsoDate): Promise<SnapshotRow> {
  const input = parse(declareInput, raw);
  if (compareDates(input.date, today) > 0) throw new ServiceError("invalid", "date");
  return inTransaction(db, async (tx) => {
    const [a] = await tx.select().from(accounts).where(and(eq(accounts.ownerId, ctx.ownerId), eq(accounts.id, input.accountId)));
    if (!a) throw new ServiceError("not-found", "account");
    // a balance dated while the account still existed can be declared afterwards (an exact month-end, D-025)
    if (!objectActiveIn(a.archivedAt, monthOf(input.date))) throw new ServiceError("forbidden-state", "archived account");
    const [row] = await tx
      .insert(balanceSnapshots)
      .values({ ownerId: ctx.ownerId, accountId: a.id, date: input.date, amount: input.amount, note: input.note || null })
      .returning();
    await audit(tx, ctx, { entity: "account", entityId: a.id, action: "declare-balance", after: row, months: [monthOf(input.date)] });
    return row!;
  });
}

export const correctInput = z.object({ snapshotId: z.uuid(), amount: z.number().int().safe(), reason: z.string().trim().min(1).max(300) }).strict();

/**
 * Corrects a declaration: a new row (same account and date, the reason
 * mandatory) replaces it; the old value stays, marked as corrected.
 */
export async function correctBalance(db: FinDb, ctx: Ctx, raw: z.input<typeof correctInput>): Promise<SnapshotRow> {
  const input = parse(correctInput, raw);
  return inTransaction(db, async (tx) => {
    const [old] = await tx
      .select()
      .from(balanceSnapshots)
      .where(and(eq(balanceSnapshots.ownerId, ctx.ownerId), eq(balanceSnapshots.id, input.snapshotId)))
      .for("update");
    if (!old) throw new ServiceError("not-found", "snapshot");
    if (old.supersededById) throw new ServiceError("conflict", "already corrected");
    if (old.amount === input.amount) throw new ServiceError("invalid", "amount");
    const [row] = await tx
      .insert(balanceSnapshots)
      .values({ ownerId: ctx.ownerId, accountId: old.accountId, date: old.date, amount: input.amount, source: "correction", correctsId: old.id, reason: input.reason, note: old.note })
      .returning();
    await tx.update(balanceSnapshots).set({ supersededById: row!.id }).where(eq(balanceSnapshots.id, old.id));
    await audit(tx, ctx, { entity: "account", entityId: old.accountId, action: "correct-balance", before: old, after: row, months: [monthOf(old.date)] });
    return row!;
  });
}

export interface AccountBalance {
  accountId: string;
  name: string;
  type: string;
  liquid: boolean;
  archived: boolean;
  /** When it was archived (ISO), for history: an account still counts in the months before (D-025). */
  archivedAt: string | null;
  declared: { id: string; date: IsoDate; amount: number; source: string; note: string | null } | null;
  estimate: Estimate;
  projection: Projection & { until: IsoDate; occurrences: number; awaitingExcluded: number; possiblyEntered: number };
  /** Confirmed movements included in the estimate (newest first). */
  moves: { sourceId: string; date: IsoDate; amount: number }[];
  /** Every declaration, newest first, corrections included. */
  history: { id: string; date: IsoDate; amount: number; source: string; note: string | null; reason: string | null; supersededById: string | null; correctsId: string | null; createdAt: string }[];
}

/**
 * The three balances of every account at `today`, projected to `until`
 * (default: the end of the month). Each estimate lists its gaps; statement
 * coverage is not tracked before imports exist (Phase 7), so every estimate
 * says no statement was imported.
 */
export async function accountBalances(db: Executor, ctx: Ctx, today: IsoDate, until: IsoDate = monthEnd(monthOf(today)), only?: string): Promise<AccountBalance[]> {
  const [accs, snaps, prefs, rules] = await Promise.all([
    db
      .select()
      .from(accounts)
      .where(only ? and(eq(accounts.ownerId, ctx.ownerId), eq(accounts.id, only)) : eq(accounts.ownerId, ctx.ownerId))
      .orderBy(asc(accounts.position), asc(accounts.createdAt)),
    db.select().from(balanceSnapshots).where(eq(balanceSnapshots.ownerId, ctx.ownerId)).orderBy(asc(balanceSnapshots.date), asc(balanceSnapshots.createdAt)),
    getPreferences(db, ctx),
    loadRules(db, ctx),
  ]);
  const thresholds = { attentionDays: prefs.freshness.balanceAttentionDays, unreliableDays: prefs.freshness.balanceUnreliableDays };
  const toSnap = (s: SnapshotRow): Snapshot => ({ id: s.id, date: s.date, amount: s.amount, supersededBy: s.supersededById });
  const latest = new Map(accs.map((a) => [a.id, snapshotAt(snaps.filter((s) => s.accountId === a.id).map(toSnap), today)]));
  const starts = [...latest.values()].filter((s): s is Snapshot => !!s).map((s) => s.date);
  // from the earliest declaration's own day: its same-day movements are shown as an uncertainty
  const from = starts.length ? starts.reduce((a, b) => (compareDates(a, b) <= 0 ? a : b)) : today;
  const ledger = compareDates(from, until) <= 0 ? await postingsForRange(db, ctx, from, until) : { postings: [], undated: [], recognisedOn: {} };
  const cash = ledger.postings.filter((p) => p.measure === "account_cash");

  // occurrences still expected, as movements of their account
  const payCtx = await entryContext(db, ctx, emptyDraft("expense", today, "cash"), today);
  const upcoming = planned(rules, addDays(today, 1), until, today).filter((o) => o.state === "upcoming");
  // an occurrence already entered as a transaction (not yet matched) is counted once, through that transaction
  const entered = await likelyEnteredOccurrences(db, ctx, upcoming);
  const occ = upcoming.filter((o) => !entered.has(`${o.ruleId}:${o.dueDate}`));
  const awaitingAll = planned(rules, today, today, today).filter((o) => o.state === "awaiting");
  // QA-FINAL-01: a planned operation due today is still to come — projected (unless probably entered); earlier ones stay excluded
  const dueToday = awaitingAll.filter((o) => o.date === today);
  const enteredToday = await likelyEnteredOccurrences(db, ctx, dueToday);
  const awaiting = awaitingAll.filter((o) => o.date !== today);
  const occMoves = [...occ, ...dueToday.filter((o) => !enteredToday.has(`${o.ruleId}:${o.dueDate}`))].flatMap((o) => {
    const rule = rules.find((r) => r.row.id === o.ruleId)!;
    const m = occurrenceMovement(rule.rule.versions[o.version]!, o.date, o.amount, payCtx);
    return m ? [{ ...m, sourceId: `${o.ruleId}:${o.dueDate}` }] : [];
  });

  return accs.map((a) => {
    const s = latest.get(a.id) ?? null;
    const after = (d: IsoDate | null) => !!s && d !== null && compareDates(d, s.date) > 0;
    const mine: BalanceMovement[] = cash
      .filter((p) => p.accountId === a.id)
      .map((p) => ({ date: p.date, amount: p.amount, certainty: p.certainty === "confirmed" ? "confirmed" : p.certainty === "expected" ? "expected" : "unknown", sourceId: p.sourceId }));
    const undated: BalanceMovement[] = ledger.undated
      .filter((p) => p.measure === "account_cash" && p.accountId === a.id && after(ledger.recognisedOn[p.sourceId] ?? null))
      .map((p) => ({ date: null, amount: p.amount, certainty: "unknown", sourceId: p.sourceId }));
    const unassigned = ledger.undated
      .concat(ledger.postings)
      .filter((p) => p.measure === "account_cash" && !p.accountId && after(p.date ?? ledger.recognisedOn[p.sourceId] ?? null));
    const estimate = estimateBalance(s, [...mine, ...undated], today, thresholds, {
      unassigned: { count: unassigned.length, amount: unassigned.reduce((x, p) => x + p.amount, 0) },
      coverageEnd: null,
    });
    // the movements still to come: future ones, and unconfirmed ones whose date has come (carried or listed by
    // projectBalance against the declaration — QA-FINAL-01); confirmed ones up to today are in the estimate
    const future: BalanceMovement[] = [
      ...mine.filter((m) => m.date !== null && (compareDates(m.date, today) > 0 || m.certainty !== "confirmed")),
      ...occMoves.filter((m) => m.accountId === a.id).map((m) => ({ date: m.date, amount: m.amount, certainty: "expected" as const, sourceId: m.sourceId })),
    ];
    const projection = projectBalance(estimate, future, today, until);
    const declared = s ? snaps.find((x) => x.id === s.id)! : null;
    return {
      accountId: a.id,
      name: a.name,
      type: a.type,
      liquid: a.liquid,
      archived: !!a.archivedAt,
      archivedAt: a.archivedAt?.toISOString() ?? null,
      declared: declared ? { id: declared.id, date: declared.date, amount: declared.amount, source: declared.source, note: declared.note } : null,
      estimate,
      projection: {
        ...projection,
        until,
        // occurrences whose debit falls inside the projection (a card's debit may come after the horizon)
        occurrences: occMoves.filter((m) => m.accountId === a.id && compareDates(m.date, today) > 0 && compareDates(m.date, until) <= 0).length,
        possiblyEntered: upcoming.filter((o) => {
          if (!entered.has(`${o.ruleId}:${o.dueDate}`)) return false;
          const rule = rules.find((r) => r.row.id === o.ruleId)!;
          return occurrenceMovement(rule.rule.versions[o.version]!, o.date, o.amount, payCtx)?.accountId === a.id;
        }).length,
        awaitingExcluded: awaiting.filter((o) => {
          const rule = rules.find((r) => r.row.id === o.ruleId)!;
          return occurrenceMovement(rule.rule.versions[o.version]!, o.date, o.amount, payCtx)?.accountId === a.id;
        }).length,
      },
      moves: mine
        .filter((m) => m.certainty === "confirmed" && after(m.date) && compareDates(m.date!, today) <= 0)
        .map((m) => ({ sourceId: m.sourceId, date: m.date!, amount: m.amount }))
        .sort((x, y) => compareDates(y.date, x.date)),
      history: snaps
        .filter((x) => x.accountId === a.id)
        .map((x) => ({
          id: x.id,
          date: x.date,
          amount: x.amount,
          source: x.source,
          note: x.note,
          reason: x.reason,
          supersededById: x.supersededById,
          correctsId: x.correctsId,
          createdAt: x.createdAt.toISOString(),
        }))
        .reverse(),
    };
  });
}
