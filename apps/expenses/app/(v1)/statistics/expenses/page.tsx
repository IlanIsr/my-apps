import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { ensureDefaultCategories } from "@/server/categories";
import { expensesView } from "@/server/stats";

import { ExpensesView } from "../_components/ExpensesView";
import { labelsOf, queryOf } from "../_components/load";

/** Statistiques › Dépenses (design SCREENS.expenses): where the money went, by every attribute, for the period of the bar. */
export default async function ExpensesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  await ensureDefaultCategories(s.db, s.ctx);
  const [data, labels] = await Promise.all([expensesView(s.db, s.ctx, queryOf(s, sp), s.today), labelsOf(s)]);
  return (
    <div className="ex-page">
      <ExpensesView data={data} labels={labels} figure={v1Dictionary(s.locale).common.figures} />
    </div>
  );
}
