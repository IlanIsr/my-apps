import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";

import { SectionsProvider } from "../_ui/Section";
import { SettingsFrame } from "./_components/SettingsFrame";
import { SettingsNav } from "./_components/SettingsNav";

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const { locale, prefs } = await v1Session();
  const t = v1Dictionary(locale);
  return (
    <>
      <div className="ov-pagehead v1-desktop-only" style={{ paddingTop: 14 }}>
        <div className="title-lg">{t.settingsNav.title}</div>
      </div>
      <SectionsProvider value={{ collapsed: prefs.sections.collapsed, mode: prefs.sections.mode, labels: t.common.sections }}>
        <SettingsFrame nav={<SettingsNav t={t.settingsNav} />}>{children}</SettingsFrame>
      </SectionsProvider>
    </>
  );
}
