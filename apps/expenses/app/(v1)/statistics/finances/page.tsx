import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { financesView } from "@/server/stats";

import { FinancesView } from "../_components/FinancesView";
import { queryOf } from "../_components/load";

/** Statistiques › Finances (design SCREENS.finances, ST-FI-08): liquidity, debts, receivables, net position, commitments, effort, savings. */
export default async function FinancesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  const data = await financesView(s.db, s.ctx, queryOf(s, sp), s.today);
  return (
    <div className="ex-page">
      <FinancesView data={data} figure={v1Dictionary(s.locale).common.figures} />
    </div>
  );
}
