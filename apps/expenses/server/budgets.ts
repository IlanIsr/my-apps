/**
 * Budgets (spec §14.1–14.2, §14.6): one budget per category, versioned by
 * effective month (current month by default), and the month view — spent
 * from the ledger's `budget` measure, pace projection, history, state.
 * Owner-scoped, audited.
 */
import "server-only";

import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { budgetVersions, budgets, categories, envelopeClosings, transactions } from "@/db/fin";
import { type BudgetDef, type Pace, PACES, budgetLines, budgetState, budgetTotals, projectBudget, usableHistoryMonths, IRREGULAR_MONTHS } from "@/domain/budgets";
import { type EffectiveFrom, effectiveMonthFor, planActiveIn, planVersionChange } from "@/domain/config-history";
import { type IsoDate, type IsoMonth, compareDates, dayOfMonth, daysInMonth, monthEnd, monthOf, monthStart, shiftMonth } from "@/domain/dates";

import { effectiveFrom } from "./accounts";
import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { loadRules, planned } from "./recurring";
import { postingsForRange } from "./transactions";

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}

export async function loadBudgets(db: Executor, ctx: Ctx): Promise<(BudgetDef & { archived: boolean; archivedAt: Date | null; versionRows: (typeof budgetVersions.$inferSelect)[] })[]> {
  const [rows, versions] = await Promise.all([
    db.select().from(budgets).where(eq(budgets.ownerId, ctx.ownerId)),
    db.select().from(budgetVersions).where(eq(budgetVersions.ownerId, ctx.ownerId)).orderBy(asc(budgetVersions.effectiveMonth)),
  ]);
  return rows.map((b) => {
    const vs = versions.filter((v) => v.budgetId === b.id);
    return {
      id: b.id,
      categoryId: b.categoryId,
      archived: !!b.archivedAt,
      archivedAt: b.archivedAt,
      versionRows: vs,
      versions: vs.map((v) => ({ effectiveMonth: v.effectiveMonth, amount: v.amount, pace: v.pace })),
    };
  });
}

export const budgetChange = z
  .object({
    categoryId: z.uuid(),
    /** null ends the budget from the effective month (history kept). */
    amount: z.number().int().nonnegative().safe().nullable(),
    pace: z.enum(PACES),
    effectiveFrom: effectiveFrom.default({ mode: "current" }),
    reason: z.string().trim().max(300).default(""),
  })
  .strict();

/** Months an envelope closing already covers (closed months, revalidated in Phase 10 for budgets). */
async function closedMonths(db: Executor, ctx: Ctx): Promise<IsoMonth[]> {
  const rows = await db.selectDistinct({ month: envelopeClosings.month }).from(envelopeClosings).where(and(eq(envelopeClosings.ownerId, ctx.ownerId), eq(envelopeClosings.effective, true)));
  return rows.map((r) => r.month).sort();
}

/** What a budget change would modify: the months it rewrites before the current one, and the closed ones among them. */
export async function previewBudgetChange(db: Executor, ctx: Ctx, raw: z.input<typeof budgetChange>, today: IsoDate) {
  const input = parse(budgetChange, raw);
  const month = effectiveMonthFor(input.effectiveFrom as EffectiveFrom, today);
  const defs = await loadBudgets(db, ctx);
  const d = defs.find((x) => x.categoryId === input.categoryId);
  const plan = planVersionChange(d?.versions ?? [], month, monthOf(today));
  const closed = await closedMonths(db, ctx);
  return { ...plan, closedAffected: plan.affectedPastMonths.filter((m) => closed.includes(m)), previous: d ? (d.versions.filter((v) => v.effectiveMonth < month).at(-1) ?? null) : null };
}

/** Sets a budget from an effective month (same month = that version replaced). Earlier months keep theirs. */
export async function setBudget(db: FinDb, ctx: Ctx, raw: z.input<typeof budgetChange>, today: IsoDate) {
  const input = parse(budgetChange, raw);
  const month = effectiveMonthFor(input.effectiveFrom as EffectiveFrom, today);
  return inTransaction(db, async (tx) => {
    const [cat] = await tx.select().from(categories).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, input.categoryId)));
    if (!cat) throw new ServiceError("invalid-reference", "category");
    if (cat.kind !== "expense") throw new ServiceError("invalid", "category");
    let [b] = await tx.select().from(budgets).where(and(eq(budgets.ownerId, ctx.ownerId), eq(budgets.categoryId, input.categoryId))).for("update");
    if (!b) {
      if (input.amount === null) throw new ServiceError("invalid", "amount");
      [b] = await tx.insert(budgets).values({ ownerId: ctx.ownerId, categoryId: input.categoryId }).returning();
    }
    const [before] = await tx.select().from(budgetVersions).where(and(eq(budgetVersions.ownerId, ctx.ownerId), eq(budgetVersions.budgetId, b!.id), eq(budgetVersions.effectiveMonth, month)));
    const values = { amount: input.amount, pace: input.pace, reason: input.reason || null };
    const [after] = before
      ? await tx.update(budgetVersions).set(values).where(eq(budgetVersions.id, before.id)).returning()
      : await tx.insert(budgetVersions).values({ ownerId: ctx.ownerId, budgetId: b!.id, effectiveMonth: month, ...values }).returning();
    const existing = await tx.select({ effectiveMonth: budgetVersions.effectiveMonth }).from(budgetVersions).where(and(eq(budgetVersions.ownerId, ctx.ownerId), eq(budgetVersions.budgetId, b!.id)));
    const plan = planVersionChange(existing, month, monthOf(today));
    await audit(tx, ctx, { entity: "budget", entityId: b!.id, action: before ? "update-version" : "add-version", before: before ?? null, after, months: plan.affectedPastMonths.length ? plan.affectedPastMonths : [month] });
    return after!;
  });
}

/** The key of the spending that has no category (REAL-023): counted apart, never dropped. */
export const UNCATEGORISED = "";

/**
 * Spent per category per month (the ledger's `budget` measure), months in [from, to]. Spending without a category
 * is under `UNCATEGORISED`, so that the month's map adds up to its net expenses.
 */
export async function spendingByMonth(db: Executor, ctx: Ctx, from: IsoMonth, to: IsoMonth): Promise<Map<IsoMonth, Map<string, number>>> {
  const { postings } = await postingsForRange(db, ctx, monthStart(from), monthEnd(to));
  const out = new Map<IsoMonth, Map<string, number>>();
  for (const p of postings) {
    if (p.measure !== "budget" || !p.date) continue;
    const m = monthOf(p.date);
    const byCat = out.get(m) ?? new Map<string, number>();
    byCat.set(p.categoryId ?? UNCATEGORISED, (byCat.get(p.categoryId ?? UNCATEGORISED) ?? 0) + p.amount);
    out.set(m, byCat);
  }
  return out;
}

/** Spent per category up to a day of the month (irregular history), from the same postings. */
async function spentToDay(db: Executor, ctx: Ctx, month: IsoMonth, day: number): Promise<Map<string, number>> {
  const end = `${month}-${String(Math.min(day, daysInMonth(month))).padStart(2, "0")}`;
  const { postings } = await postingsForRange(db, ctx, monthStart(month), end);
  const out = new Map<string, number>();
  for (const p of postings) if (p.measure === "budget" && p.categoryId) out.set(p.categoryId, (out.get(p.categoryId) ?? 0) + p.amount);
  return out;
}

export interface BudgetMonthLine {
  budgetId: string;
  categoryId: string;
  parentBudgetId: string | null;
  amount: number;
  pace: Pace;
  spent: number;
  remaining: number;
  ratio: number;
  projection: ReturnType<typeof projectBudget>;
  state: ReturnType<typeof budgetState>;
  childrenOverParent: boolean;
  /** Spent ÷ budget of the three previous months (null = no budget then). */
  history: { month: IsoMonth; ratio: number | null; amount: number | null }[];
}

export async function budgetMonth(db: Executor, ctx: Ctx, month: IsoMonth, today: IsoDate) {
  const [defs, cats, rules] = await Promise.all([loadBudgets(db, ctx), db.select({ id: categories.id, parentId: categories.parentId }).from(categories).where(eq(categories.ownerId, ctx.ownerId)), loadRules(db, ctx)]);
  // an archived budget keeps every month before its archive (D-025)
  const liveIn = (m: IsoMonth) => defs.filter((d) => planActiveIn(d.archivedAt, m));
  const live = liveIn(month);
  const from = shiftMonth(month, -IRREGULAR_LOOKBACK);
  const spending = await spendingByMonth(db, ctx, from, month);
  const lines = budgetLines(live, cats, month, spending.get(month) ?? new Map());
  const childrenOf = (id: string) => [id, ...cats.filter((c) => c.parentId === id).map((c) => c.id)];
  // remaining bills of the month from the recurring rules (scheduled pace)
  const current = monthOf(today);
  const occ = month === current ? planned(rules, today, monthEnd(month), today).filter((o) => o.state === "upcoming" || o.state === "awaiting") : [];
  // irregular: spent after the same day in the previous complete months that have data
  // usable history = months the tracked period covers entirely (from the first recorded operation)
  const [first] = await db.select({ d: sql<string | null>`min(${transactions.date})::text` }).from(transactions).where(eq(transactions.ownerId, ctx.ownerId));
  const usable = usableHistoryMonths(month, first?.d ?? null);
  const needsHistory = month === current && lines.some((l) => l.pace === "irregular");
  const toDay = needsHistory ? await Promise.all([1, 2, 3].map((k) => spentToDay(db, ctx, shiftMonth(month, -k), dayOfMonth(today)))) : [];
  const sumFor = (map: ReadonlyMap<string, number> | undefined, ids: string[]) => ids.reduce((s, id) => s + (map?.get(id) ?? 0), 0);
  const out: BudgetMonthLine[] = lines.map((l) => {
    const ids = l.parentBudgetId ? [l.categoryId] : childrenOf(l.categoryId);
    const upcoming = occ.filter((o) => o.categoryId && ids.includes(o.categoryId) && o.kind === "expense");
    const history = [1, 2, 3]
      .map((k, i) => ({ m: shiftMonth(month, -k), i }))
      .filter(({ m }) => usable.includes(m))
      .map(({ m, i }) => ({ total: sumFor(spending.get(m), ids), toDate: sumFor(toDay[i], ids) }));
    const projection = projectBudget({
      pace: l.pace,
      amount: l.amount,
      spent: l.spent,
      month,
      today,
      upcoming: { known: upcoming.filter((o) => o.amountKnown).reduce((s, o) => s + o.amount, 0), estimated: upcoming.filter((o) => !o.amountKnown).reduce((s, o) => s + o.amount, 0) },
      history,
    });
    return {
      budgetId: l.budgetId,
      categoryId: l.categoryId,
      parentBudgetId: l.parentBudgetId,
      amount: l.amount,
      pace: l.pace,
      spent: l.spent,
      remaining: l.amount - l.spent,
      ratio: l.amount > 0 ? l.spent / l.amount : l.spent > 0 ? Infinity : 0,
      projection,
      state: budgetState(l.amount, l.spent, projection.value),
      childrenOverParent: l.childrenOverParent,
      history: [1, 2, 3].map((k) => {
        const m = shiftMonth(month, -k);
        const past = budgetLines(liveIn(m), cats, m, spending.get(m) ?? new Map()).find((x) => x.budgetId === l.budgetId);
        return { month: m, amount: past?.amount ?? null, ratio: past && past.amount > 0 ? past.spent / past.amount : null };
      }),
    };
  });
  const totals = budgetTotals(lines);
  return {
    month,
    complete: compareDates(monthEnd(month), today) < 0,
    daysLeft: month === current ? daysInMonth(month) - dayOfMonth(today) + 1 : null,
    lines: out,
    totals: { ...totals, remaining: totals.budgeted - totals.spent, projection: out.filter((l) => !l.parentBudgetId).reduce<number | null>((s, l) => (s === null || l.projection.value === null ? null : s + l.projection.value), 0) },
    // the three parts of the month's net expenses (REAL-023): under a budget, in a category without one, without category
    unbudgetedSpent: sumUnbudgeted(spending.get(month), cats, lines),
    uncategorizedSpent: spending.get(month)?.get(UNCATEGORISED) ?? 0,
    netExpense: [...(spending.get(month)?.values() ?? [])].reduce((a, v) => a + v, 0),
  };
}

/** Lookback months loaded for history and irregular projections (the domain threshold). */
const IRREGULAR_LOOKBACK = IRREGULAR_MONTHS;

/** Spending of the month in categories with no budget at any level (shown, never hidden). */
function sumUnbudgeted(spent: ReadonlyMap<string, number> | undefined, cats: readonly { id: string; parentId: string | null }[], lines: readonly { categoryId: string }[]): number {
  if (!spent) return 0;
  const budgeted = new Set(lines.map((l) => l.categoryId));
  let s = 0;
  for (const [id, v] of spent) {
    if (id === UNCATEGORISED) continue;
    const parent = cats.find((c) => c.id === id)?.parentId ?? null;
    if (!budgeted.has(id) && !(parent && budgeted.has(parent))) s += v;
  }
  return s;
}
