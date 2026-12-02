import { eq } from "drizzle-orm";

import { categories } from "@/db/fin";
import { isIsoMonth, monthOf } from "@/domain/dates";
import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { budgetMonth } from "@/server/budgets";
import { ensureDefaultCategories } from "@/server/categories";
import { envelopeMonthView, pendingReturns, recentReturns } from "@/server/envelopes";
import { goalsView, savingsView } from "@/server/savings";

import { categoryLabel } from "../../settings/_components/labels";
import { BudgetsView } from "./_components/BudgetsView";

/** Statistiques › Budgets (design SCREENS.budgets): budgets, envelopes, cash to return, goals and general savings of a month. */
export default async function BudgetsPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  const t = v1Dictionary(s.locale);
  await ensureDefaultCategories(s.db, s.ctx);
  const month = sp.month && isIsoMonth(sp.month) && sp.month <= monthOf(s.today) ? sp.month : monthOf(s.today);
  const [budgets, envelopes, returns, goals, savings, cats, returned] = await Promise.all([
    budgetMonth(s.db, s.ctx, month, s.today),
    envelopeMonthView(s.db, s.ctx, month, s.today),
    pendingReturns(s.db, s.ctx),
    goalsView(s.db, s.ctx, month, s.today),
    savingsView(s.db, s.ctx, month, s.today),
    s.db.select().from(categories).where(eq(categories.ownerId, s.ctx.ownerId)),
    recentReturns(s.db, s.ctx, s.today),
  ]);
  const label = (id: string) => {
    const c = cats.find((x) => x.id === id);
    return c ? categoryLabel(c, t.categories.names) : "—";
  };
  return (
    <div className="ex-page">
      <BudgetsView
        month={month}
        today={s.today}
        locale={s.locale}
        budgets={{ ...budgets, lines: budgets.lines.map((l) => ({ ...l, label: label(l.categoryId), ratio: Number.isFinite(l.ratio) ? l.ratio : null })) }}
        envelopes={envelopes}
        returns={returns.map((r) => ({ id: r.id, date: r.date, amount: r.amount, envelope: r.envelope, merchant: r.merchant, method: r.method }))}
        returned={returned.map((r) => ({ id: r.id, returnedOn: r.returnedOn, amount: r.amount, envelope: r.envelope, merchant: r.merchant }))}
        goals={goals}
        savings={savings}
        c={t.common}
        fig={t.common.figures}
      />
    </div>
  );
}
