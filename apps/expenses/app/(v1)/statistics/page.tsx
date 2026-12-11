import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { resolveRange } from "@/domain/views";
import { normalizeLayout } from "@/domain/stats/dashboard";
import { listAnalyses } from "@/server/analyses";
import { ensureDefaultCategories } from "@/server/categories";
import { projection } from "@/server/projections";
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
  // Part D: the layout is known up front (pure), so the overview, the pinned analyses and the
  // projection widget are computed in parallel instead of one after the other
  const layout = normalizeLayout(s.prefs.dashboard);
  const shown = (key: string) => layout.order.includes(key) && !layout.hidden.includes(key);
  const analysesP = listAnalyses(s.db, s.ctx);
  const pinnedP = analysesP.then((analyses) =>
    Promise.all(
      analyses
        .filter((a) => shown(`pin:${a.id}`))
        .map(async (a) => {
          const r = resolveRange(a.config.range, s.today, { from: a.config.from, to: a.config.to });
          const from = r.from ?? s.today;
          const to = r.to ?? s.today;
          return { id: a.id, name: a.name, config: a.config, from, to, result: await runAnalysis(s.db, s.ctx, { from, to, perspective: a.config.perspective, dimension: a.config.dimension, measure: a.config.measure, filters: a.config.filters }) };
        }),
    ),
  );
  // the projection widget: the same engine as Statistiques › Projections
  // — and « what is coming »: the same known flows, never a second calculation (REAL-005)
  const projP = shown("projection") || shown("upcoming") ? projection(s.db, s.ctx, s.today) : Promise.resolve(null);
  const [data, labels, analyses, pinned, projected] = await Promise.all([overview(s.db, s.ctx, query, s.today, s.prefs.dashboard), labelsOf(s), analysesP, pinnedP, projP]);
  const proj = projected && shown("projection") ? projected.result : null;
  return (
    <div className="ex-page">
      <OverviewView
        data={data}
        labels={labels}
        figure={v1Dictionary(s.locale).common.figures}
        analyses={analyses.map((a) => ({ id: a.id, name: a.name, pinned: a.pinned }))}
        pinned={pinned}
        upcoming={shown("upcoming") && projected ? projected.upcoming.map(({ id, label, kind, txKind, date, amount, certainty, state, href }) => ({ id, label, kind, txKind, date, amount, certainty, state, href })) : null}
        projection={proj ? { scenario: proj.scenario, reliability: proj.reliability, firstNegative: proj.firstNegative, outlook: { status: proj.outlook.status, unknownMonths: proj.outlook.unknownMonths }, start: proj.start.amount, rows: proj.rows.map((r) => ({ month: r.month, partial: r.partial, liquidityEnd: r.liquidityEnd, low: r.low })) } : null}
      />
    </div>
  );
}
