import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { productAnalytics, statsFrame, frameSummary, trendsView } from "@/server/stats";

import { queryOf } from "../_components/load";
import { TrendsView } from "../_components/TrendsView";

/** Statistiques › Tendances (design SCREENS.trends): twelve months with their coverage, comparable deltas only; prices and personal inflation. */
export default async function TrendsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  const query = queryOf(s, sp);
  const [trends, products, frame] = await Promise.all([trendsView(s.db, s.ctx, query, s.today, 12), productAnalytics(s.db, s.ctx, query, s.today), statsFrame(s.db, s.ctx, query, s.today)]);
  return (
    <div className="ex-page">
      <TrendsView trends={trends} products={products} frame={frameSummary(frame)} figure={v1Dictionary(s.locale).common.figures} />
    </div>
  );
}
