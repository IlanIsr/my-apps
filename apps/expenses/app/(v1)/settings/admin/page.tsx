import { dataHub } from "@/server/data-hub";

import { DataHubView } from "../_components/DataHubView";
import { settingsContext } from "../_components/load";

/** Settings › Centre de données (SET-17). */
export default async function DataHubPage() {
  const s = await settingsContext();
  const hub = await dataHub(s.db, s.ctx, s.today);
  return <DataHubView hub={hub} nav={s.chrome.nav} kinds={s.chrome.kinds} />;
}
