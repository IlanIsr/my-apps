import { and, eq } from "drizzle-orm";

import { categories } from "@/db/fin";
import { versionAt } from "@/domain/config-history";
import { monthOf } from "@/domain/dates";
import { loadBudgets, spendingByMonth } from "@/server/budgets";
import { ensureDefaultCategories } from "@/server/categories";

import { type BudgetRow, BudgetsSettingsView } from "../_components/BudgetingSettings";
import { categoryLabel } from "../_components/labels";
import { settingsContext } from "../_components/load";

/** Settings › Budgets mensuels: every expense category, its budget in force this month, the next version, the month's spending. */
export default async function BudgetsSettingsPage() {
  const s = await settingsContext();
  await ensureDefaultCategories(s.db, s.ctx);
  const month = monthOf(s.today);
  const [defs, cats, spending] = await Promise.all([
    loadBudgets(s.db, s.ctx),
    s.db.select().from(categories).where(and(eq(categories.ownerId, s.ctx.ownerId), eq(categories.kind, "expense"))),
    spendingByMonth(s.db, s.ctx, month, month),
  ]);
  const live = cats.filter((c) => !c.archivedAt);
  const tops = live.filter((c) => !c.parentId).sort((a, b) => a.position - b.position);
  const spent = spending.get(month) ?? new Map<string, number>();
  const label = (c: (typeof cats)[number]) => categoryLabel(c, s.t.categories.names);
  const rowOf = (c: (typeof cats)[number]): BudgetRow => {
    const d = defs.find((x) => x.categoryId === c.id);
    const v = d ? versionAt(d.versions, month) : null;
    const next = d?.versions.find((x) => x.effectiveMonth > month) ?? null;
    const kids = live.filter((x) => x.parentId === c.id).map((x) => x.id);
    return {
      categoryId: c.id,
      label: label(c),
      parentId: c.parentId,
      amount: v?.amount ?? null,
      pace: v?.pace ?? null,
      since: v?.effectiveMonth ?? null,
      next: next ? { month: next.effectiveMonth, amount: next.amount } : null,
      spent: [c.id, ...(c.parentId ? [] : kids)].reduce((x, id) => x + (spent.get(id) ?? 0), 0),
      versions: d ? d.versionRows.map((x) => ({ effectiveMonth: x.effectiveMonth, amount: x.amount, pace: x.pace, reason: x.reason })) : [],
    };
  };
  const rows = tops.flatMap((p) => [rowOf(p), ...live.filter((x) => x.parentId === p.id).sort((a, b) => a.position - b.position).map(rowOf)]);
  return <BudgetsSettingsView rows={rows} currentMonth={month} locale={s.locale} fig={s.t.common.figures} {...s.chrome} />;
}
