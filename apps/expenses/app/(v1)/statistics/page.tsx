import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { resolveRange } from "@/domain/views";
import { listAnalyses } from "@/server/analyses";
import { ensureDefaultCategories } from "@/server/categories";
import { overview, runAnalysis } from "@/server/stats";

import { labelsOf, queryOf } from "./_components/load";
import { OverviewView } from "./_components/OverviewView";

/**
 * Statistiques › Vue d’ensemble (design SCREENS.overview): critical alerts
 * (always), the KPI row and the widgets of the user's layout, for the
 * period of the bar. Everything is computed on the server.
 */
export default async function OverviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  await ensureDefaultCategories(s.db, s.ctx);
  const query = queryOf(s, sp);
  const [data, labels, analyses] = await Promise.all([overview(s.db, s.ctx, query, s.today, s.prefs.dashboard), labelsOf(s), listAnalyses(s.db, s.ctx)]);
  const pinned = await Promise.all(
    analyses
      .filter((a) => data.layout.order.includes(`pin:${a.id}`) && !data.layout.hidden.includes(`pin:${a.id}`))
      .map(async (a) => {
        const r = resolveRange(a.config.range, s.today, { from: a.config.from, to: a.config.to });
        const from = r.from ?? s.today;
        const to = r.to ?? s.today;
        return { id: a.id, name: a.name, config: a.config, from, to, result: await runAnalysis(s.db, s.ctx, { from, to, perspective: a.config.perspective, dimension: a.config.dimension, measure: a.config.measure, filters: a.config.filters }) };
      }),
  );
  return (
    <div className="ex-page">
      <OverviewView data={data} labels={labels} figure={v1Dictionary(s.locale).common.figures} analyses={analyses.map((a) => ({ id: a.id, name: a.name, pinned: a.pinned }))} pinned={pinned} />
    </div>
  );
}
