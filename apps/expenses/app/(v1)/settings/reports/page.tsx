import { getRecipient, mailAvailable } from "@/server/email";

import { settingsContext } from "../_components/load";
import { ReportSettingsView } from "../_components/ReportSettings";

/** Settings › Rapports et e-mail. */
export default async function ReportSettingsPage() {
  const s = await settingsContext();
  const recipient = await getRecipient(s.db, s.ctx);
  return <ReportSettingsView prefs={s.prefs.reports} recipient={recipient} mailAvailable={mailAvailable()} {...s.chrome} />;
}
