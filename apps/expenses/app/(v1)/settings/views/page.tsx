import { listViews } from "@/server/views";

import { settingsContext } from "../_components/load";
import { ViewsView } from "../_components/ViewsView";

export default async function ViewsSettingsPage() {
  const s = await settingsContext();
  const views = await listViews(s.db, s.ctx);
  return <ViewsView views={views.map((v) => ({ id: v.id, name: v.name, config: v.config }))} t={s.t.views} {...s.chrome} />;
}
