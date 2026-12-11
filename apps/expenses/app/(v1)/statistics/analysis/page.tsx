import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { resolveRange } from "@/domain/views";
import { analysisConfig, listAnalyses } from "@/server/analyses";
import { ensureDefaultCategories } from "@/server/categories";
import { runAnalysis } from "@/server/stats";

import { AnalysisView } from "../_components/AnalysisView";
import { categoryOptions, labelsOf } from "../_components/load";

const UUID = /^[0-9a-f-]{36}$/;

/** Statistiques › Analyse (design SCREENS.analysis, O-002): saved analyses and the editor; groups computed on the server. */
export default async function AnalysisPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  await ensureDefaultCategories(s.db, s.ctx);
  const [analyses, labels, cats] = await Promise.all([listAnalyses(s.db, s.ctx), labelsOf(s), categoryOptions(s)]);
  const open = sp.open && UUID.test(sp.open) ? analyses.find((a) => a.id === sp.open) : undefined;
  const config = open?.config ?? analysisConfig.parse({ perspective: s.prefs.statistics.perspective });
  const r = resolveRange(config.range, s.today, { from: config.from, to: config.to });
  const from = r.from ?? s.today;
  const to = r.to ?? s.today;
  const result = await runAnalysis(s.db, s.ctx, { from, to, perspective: config.perspective, dimension: config.dimension, measure: config.measure, filters: config.filters });
  const payments = Object.entries(labels)
    .filter(([k]) => k.startsWith("pay:"))
    .map(([k, v]) => ({ key: k.slice(4), label: v }));
  return (
    <div className="ex-page">
      <AnalysisView
        analyses={analyses.map((a) => ({ id: a.id, name: a.name, pinned: a.pinned, config: a.config }))}
        openId={open?.id ?? null}
        initial={{ config, from, to, result }}
        labels={labels}
        categories={cats}
        payments={payments}
        today={s.today}
        figure={v1Dictionary(s.locale).common.figures}
      />
    </div>
  );
}
