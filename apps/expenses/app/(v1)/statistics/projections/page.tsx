import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { allocatedSavings } from "@/domain/savings";
import { savingsEntries } from "@/server/envelopes";
import { projection } from "@/server/projections";

import { ProjectionsView } from "../_components/ProjectionsView";

/**
 * Statistiques › Projections (design SCREENS.projections, ST-PR-01…07): the
 * shared engine's projection for today, at the horizon and scenario of the
 * URL (else the user's settings). Read-only: nothing is created or changed.
 */
export default async function ProjectionsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  const horizon = sp.h === "3" || sp.h === "6" || sp.h === "12" ? (Number(sp.h) as 3 | 6 | 12) : undefined;
  const scenario = sp.scenario === "optimistic" || sp.scenario === "realistic" || sp.scenario === "conservative" ? sp.scenario : undefined;
  const [{ result, refs }, entries] = await Promise.all([projection(s.db, s.ctx, s.today, { horizon, scenario }), savingsEntries(s.db, s.ctx)]);
  return (
    <div className="ex-page">
      <ProjectionsView result={result} refs={refs} allocated={entries.length ? allocatedSavings(entries, s.today.slice(0, 7)) : null} figure={v1Dictionary(s.locale).common.figures} />
    </div>
  );
}
