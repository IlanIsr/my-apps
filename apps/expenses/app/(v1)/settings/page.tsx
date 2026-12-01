import { ChevronRight } from "lucide-react";
import Link from "next/link";

import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";

import { SETTINGS_GROUPS, SETTINGS_PAGES } from "./_components/registry";
import { KindTag } from "./_components/StHead";

/** Settings hub: every group with its pages (on mobile the navigation list replaces it). */
export default async function SettingsIndex() {
  const { locale } = await v1Session();
  const t = v1Dictionary(locale);
  const groups = SETTINGS_GROUPS.filter((g) => SETTINGS_PAGES.some((p) => p.group === g.key));
  return (
    <div className="ex-stack">
      {groups.map(({ key, icon: Icon }) => (
        <section key={key}>
          <h2 className="title-sm ex-row" style={{ marginBottom: 8 }}>
            <Icon className="ex-ic ex-ic--sm" aria-hidden />
            {t.settingsNav.groups[key]}
          </h2>
          <div className="ex-card" style={{ overflow: "hidden" }}>
            {SETTINGS_PAGES.filter((p) => p.group === key).map((p) => (
              <Link key={p.key} href={p.href} className="ov-setrow">
                <span style={{ flex: 1 }}>
                  <span style={{ display: "block", fontWeight: 500 }}>{t.settingsNav.pages[p.key].title}</span>
                  <span className="ex-subtle" style={{ fontSize: 13 }}>
                    {t.settingsNav.pages[p.key].description}
                  </span>
                </span>
                <KindTag kind={p.kind} t={t.common.changeKinds} />
                <ChevronRight className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
              </Link>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
