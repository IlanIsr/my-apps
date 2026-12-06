import { settingsContext } from "../_components/load";
import { DataExportsView } from "../_components/DataExports";

/** Settings › Données et exports. */
export default async function DataExportsPage() {
  const s = await settingsContext();
  return <DataExportsView today={s.today} {...s.chrome} />;
}
