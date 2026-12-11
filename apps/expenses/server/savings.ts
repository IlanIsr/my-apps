/**
 * General savings (spec §15) and goals (§14.5). Allocated savings are
 * virtual: envelope closings and manual allocations, never below zero at
 * any month, never money moving. Actual savings are the declared balances
 * of savings accounts. Goals are objectives with computed progress.
 * Owner-scoped, serialized, audited.
 */
import "server-only";

import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";

import { accounts, balanceSnapshots, goalVersions, goals, savingsAllocations, transactions } from "@/db/fin";
import { totals } from "@/domain/accounting";
import { snapshotAt } from "@/domain/balances";
import { objectActiveIn, planActiveIn, versionAt } from "@/domain/config-history";
import { type IsoDate, type IsoMonth, compareDates, isIsoDate, monthEnd, monthOf, monthStart, shiftMonth } from "@/domain/dates";
import { allocatedAt, allocatedSavings, cashSavingsGoal, debtGoalProgress, savingsIndicators, spendingGoalProgress } from "@/domain/savings";

import { effectiveFrom } from "./accounts";
import { budgetMonth } from "./budgets";
import { commitmentOutstanding } from "./commitments";
import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { pendingReturns, savingsEntries, staleClosedMonths } from "./envelopes";
import { postingsForRange } from "./transactions";
import { type EffectiveFrom, effectiveMonthFor } from "@/domain/config-history";

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}

const monthRe = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export const allocationInput = z.object({ month: monthRe, amount: z.number().int().safe().refine((n) => n !== 0), reason: z.string().trim().max(300).default("") }).strict();

/**
 * A manual virtual allocation to general savings (+) or release from it
 * (−). Refused when the balance would go below zero at that month or any
 * later one. Nothing moves between accounts.
 */
export async function allocateSavings(db: FinDb, ctx: Ctx, raw: z.input<typeof allocationInput>) {
  const input = parse(allocationInput, raw);
  return inTransaction(db, async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`envelopes:${ctx.ownerId}`}))`);
    const entries = [...(await savingsEntries(tx, ctx)), { month: input.month, amount: input.amount }];
    const months = [...new Set(entries.map((e) => e.month))].filter((m) => m >= input.month);
    if (months.some((m) => allocatedSavings(entries, m) < 0)) throw new ServiceError("invalid", "savings-negative");
    const [row] = await tx.insert(savingsAllocations).values({ ownerId: ctx.ownerId, month: input.month, amount: input.amount, reason: input.reason || null }).returning();
    await audit(tx, ctx, { entity: "savings", entityId: row!.id, action: input.amount > 0 ? "allocate" : "release", after: row, months: [input.month] });
    return row!;
  });
}

/** The three indicators of a month and the allocation history (12 months). */
export async function savingsView(db: Executor, ctx: Ctx, month: IsoMonth, today: IsoDate) {
  const [entries, { postings }, savingAccounts, snaps] = await Promise.all([
    savingsEntries(db, ctx),
    postingsForRange(db, ctx, monthStart(month), monthEnd(month)),
    db.select().from(accounts).where(and(eq(accounts.ownerId, ctx.ownerId), eq(accounts.type, "savings"))),
    db.select().from(balanceSnapshots).where(eq(balanceSnapshots.ownerId, ctx.ownerId)),
  ]);
  const t = totals(postings);
  const at = compareDates(monthEnd(month), today) < 0 ? monthEnd(month) : today;
  // the savings accounts that existed in the month (archived since or not, D-025)
  const declared = savingAccounts.filter((a) => objectActiveIn(a.archivedAt, month)).map((a) =>
    snapshotAt(
      snaps.filter((s) => s.accountId === a.id).map((s) => ({ id: s.id, date: s.date, amount: s.amount, supersededBy: s.supersededById })),
      at,
    ),
  );
  const actual = declared.some((d) => d) ? declared.reduce((s, d) => s + (d?.amount ?? 0), 0) : null;
  const stale = await staleClosedMonths(db, ctx);
  const history = Array.from({ length: 12 }, (_, i) => shiftMonth(month, -i)).map((m) => ({
    month: m,
    envelopes: entries.filter((e) => e.month === m && e.source === "envelope").reduce((s, e) => s + e.amount, 0),
    manual: entries.filter((e) => e.month === m && e.source === "manual").reduce((s, e) => s + e.amount, 0),
    balance: allocatedSavings(entries, m),
    /** The month's envelope closing no longer matches the data: its allocation is not presented as final. */
    stale: stale.includes(m),
  }));
  return {
    month,
    indicators: savingsIndicators({ income: t.income, netExpense: t.netExpense, allocated: allocatedSavings(entries, month), actual }),
    /** The allocated balance as the screens show it: null = no allocation recorded up to this month (REAL-010). */
    allocated: allocatedAt(entries, month),
    accountsWithoutDeclaration: declared.filter((d) => !d).length,
    savingsAccounts: declared.length,
    history,
    manual: entries.filter((e) => e.source === "manual"),
  };
}

// ───────────────────────────── goals ─────────────────────────────

const goalBase = { name: z.string().trim().min(1).max(80) };
export const goalInput = z.discriminatedUnion("kind", [
  z.object({ ...goalBase, kind: z.literal("spending"), scope: z.enum(["total", "method"]), method: z.enum(["cash", "card", "bank", "cibus"]).nullable(), amount: z.number().int().nonnegative().safe(), effectiveFrom: effectiveFrom.default({ mode: "current" }) }).strict(),
  z.object({ ...goalBase, kind: z.literal("savings"), targetAmount: z.number().int().positive().safe(), targetDate: z.string().refine(isIsoDate).nullable() }).strict(),
  z.object({ ...goalBase, kind: z.literal("debt"), commitmentId: z.uuid(), targetAmount: z.number().int().nonnegative().safe(), targetDate: z.string().refine(isIsoDate).nullable() }).strict(),
  z.object({ ...goalBase, kind: z.literal("other"), note: z.string().trim().min(1).max(300) }).strict(),
]);

export async function createGoal(db: FinDb, ctx: Ctx, raw: z.input<typeof goalInput>, today: IsoDate) {
  const input = parse(goalInput, raw);
  return inTransaction(db, async (tx) => {
    let values: typeof goals.$inferInsert = { ownerId: ctx.ownerId, name: input.name, kind: input.kind };
    if (input.kind === "spending") {
      if ((input.scope === "method") !== (input.method !== null)) throw new ServiceError("invalid", "method");
      values = { ...values, scope: input.scope, method: input.scope === "method" ? input.method : null };
    } else if (input.kind === "savings") values = { ...values, targetAmount: input.targetAmount, targetDate: input.targetDate };
    else if (input.kind === "debt") {
      const start = await commitmentOutstanding(tx, ctx, input.commitmentId, today);
      values = { ...values, commitmentId: input.commitmentId, targetAmount: input.targetAmount, targetDate: input.targetDate, startAmount: start };
    } else values = { ...values, note: input.note };
    const [row] = await tx.insert(goals).values(values).returning();
    if (input.kind === "spending") {
      await tx.insert(goalVersions).values({ ownerId: ctx.ownerId, goalId: row!.id, effectiveMonth: effectiveMonthFor(input.effectiveFrom as EffectiveFrom, today), amount: input.amount });
    }
    await audit(tx, ctx, { entity: "goal", entityId: row!.id, action: "create", after: { goal: row, input } });
    return row!;
  });
}

export const goalAmountChange = z.object({ amount: z.number().int().nonnegative().safe().nullable(), effectiveFrom: effectiveFrom.default({ mode: "current" }) }).strict();

/** A spending goal's monthly amount from an effective month (null ends it); earlier months keep theirs. */
export async function setGoalAmount(db: FinDb, ctx: Ctx, id: string, raw: z.input<typeof goalAmountChange>, today: IsoDate) {
  const input = parse(goalAmountChange, raw);
  const month = effectiveMonthFor(input.effectiveFrom as EffectiveFrom, today);
  return inTransaction(db, async (tx) => {
    const [g] = await tx.select().from(goals).where(and(eq(goals.ownerId, ctx.ownerId), eq(goals.id, id))).for("update");
    if (!g) throw new ServiceError("not-found", "goal");
    if (g.kind !== "spending") throw new ServiceError("forbidden-state", "not a spending goal");
    const [before] = await tx.select().from(goalVersions).where(and(eq(goalVersions.ownerId, ctx.ownerId), eq(goalVersions.goalId, id), eq(goalVersions.effectiveMonth, month)));
    const [after] = before
      ? await tx.update(goalVersions).set({ amount: input.amount }).where(eq(goalVersions.id, before.id)).returning()
      : await tx.insert(goalVersions).values({ ownerId: ctx.ownerId, goalId: id, effectiveMonth: month, amount: input.amount }).returning();
    await audit(tx, ctx, { entity: "goal", entityId: id, action: "set-amount", before: before ?? null, after, months: [month] });
    return after!;
  });
}

export async function setGoalArchived(db: FinDb, ctx: Ctx, id: string, archived: boolean) {
  return inTransaction(db, async (tx) => {
    const [before] = await tx.select().from(goals).where(and(eq(goals.ownerId, ctx.ownerId), eq(goals.id, id))).for("update");
    if (!before) throw new ServiceError("not-found", "goal");
    const [after] = await tx.update(goals).set({ archivedAt: archived ? new Date() : null }).where(eq(goals.id, id)).returning();
    await audit(tx, ctx, { entity: "goal", entityId: id, action: archived ? "archive" : "unarchive", before, after });
    return after!;
  });
}

/** Spent in a month by payment method (purchases − refunds, own money only), « total » included. */
async function spentByMethod(db: Executor, ctx: Ctx, month: IsoMonth) {
  const rows = await db
    .select({ kind: transactions.kind, method: transactions.method, amount: transactions.amount })
    .from(transactions)
    .where(
      and(
        eq(transactions.ownerId, ctx.ownerId),
        inArray(transactions.kind, ["expense", "refund"]),
        eq(transactions.funding, "personal"),
        eq(transactions.status, "confirmed"),
        gte(transactions.date, monthStart(month)),
        lte(transactions.date, monthEnd(month)),
      ),
    );
  const out = new Map<string, number>();
  for (const r of rows) {
    const v = r.kind === "refund" ? -r.amount : r.amount;
    out.set("total", (out.get("total") ?? 0) + v);
    if (r.method) out.set(r.method, (out.get(r.method) ?? 0) + v);
  }
  return out;
}

export async function goalsView(db: Executor, ctx: Ctx, month: IsoMonth, today: IsoDate) {
  const [rows, versions, spent, returns, budgets, savings] = await Promise.all([
    db.select().from(goals).where(eq(goals.ownerId, ctx.ownerId)).orderBy(asc(goals.createdAt)),
    db.select().from(goalVersions).where(eq(goalVersions.ownerId, ctx.ownerId)).orderBy(asc(goalVersions.effectiveMonth)),
    spentByMethod(db, ctx, month),
    pendingReturns(db, ctx),
    budgetMonth(db, ctx, month, today),
    savingsView(db, ctx, month, today),
  ]);
  const list = await Promise.all(
    rows.map(async (g) => {
      // archived « as of this month »: a past month keeps the goals it had (D-025)
      const base = { id: g.id, name: g.name, kind: g.kind, archived: !planActiveIn(g.archivedAt, month), scope: g.scope, method: g.method, targetAmount: g.targetAmount, targetDate: g.targetDate, note: g.note, commitmentId: g.commitmentId };
      if (g.kind === "spending") {
        const v = versionAt(
          versions.filter((x) => x.goalId === g.id),
          month,
        );
        const amount = v?.amount ?? null;
        const s = spent.get(g.scope === "method" ? g.method! : "total") ?? 0;
        return { ...base, amount, progress: amount === null ? null : spendingGoalProgress({ amount, spent: s, month, today }), versions: versions.filter((x) => x.goalId === g.id).map((x) => ({ effectiveMonth: x.effectiveMonth, amount: x.amount })) };
      }
      if (g.kind === "savings") {
        const actual = savings.indicators.actual;
        return { ...base, amount: null, actual, ratio: actual === null ? null : Math.min(1, actual / g.targetAmount!) };
      }
      if (g.kind === "debt") {
        const current = await commitmentOutstanding(db, ctx, g.commitmentId!, today).catch(() => null);
        return { ...base, amount: null, current, ratio: debtGoalProgress({ start: g.startAmount ?? current ?? 0, current, target: g.targetAmount ?? 0 }) };
      }
      return { ...base, amount: null };
    }),
  );
  // the legacy derived cash savings goal: with a cash spending goal for the month
  const cashGoal = list.find((g) => !g.archived && g.kind === "spending" && g.scope === "method" && g.method === "cash" && g.amount !== null);
  const derived = cashSavingsGoal({
    cashGoal: cashGoal?.amount ?? null,
    budgets: budgets.lines.filter((l) => !l.parentBudgetId).map((l) => ({ amount: l.amount, spent: l.spent })),
    cashSpent: spent.get("cash") ?? 0,
    toReturn: returns.filter((r) => monthOf(r.date) === month).reduce((s, r) => s + r.amount, 0),
    past: month < monthOf(today),
  });
  return { month, goals: list, cashSavingsGoal: derived };
}

