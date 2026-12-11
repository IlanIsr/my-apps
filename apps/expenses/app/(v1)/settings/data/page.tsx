import { listAnalyses } from "@/server/analyses";

import { settingsContext } from "../_components/load";
import { DataExportsView } from "../_components/DataExports";

/** Settings › Données et exports. */
export default async function DataExportsPage() {
  const s = await settingsContext();
  const analyses = await listAnalyses(s.db, s.ctx);
  return <DataExportsView today={s.today} {...s.chrome} analyses={analyses.map((a) => ({ id: a.id, name: a.name }))} />;
}
