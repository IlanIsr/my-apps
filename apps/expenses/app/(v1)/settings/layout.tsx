import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";

import { SettingsNav } from "./_components/SettingsNav";

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const { locale } = await v1Session();
  const t = v1Dictionary(locale);
  return (
    <div className="ex-settings">
      <aside>
        <SettingsNav t={t.settingsNav} />
      </aside>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
