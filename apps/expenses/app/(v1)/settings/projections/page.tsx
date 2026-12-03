import { settingsContext } from "../_components/load";
import { ProjectionSettingsView } from "../_components/ProjectionSettings";

/** Settings › Projections (design `set-general` SPAGES.proj, O-004): a calculation setting — only projections change. */
export default async function ProjectionSettingsPage() {
  const s = await settingsContext();
  return <ProjectionSettingsView config={s.prefs.projection} {...s.chrome} />;
}
