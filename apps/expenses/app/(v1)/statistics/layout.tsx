import { Suspense } from "react";

import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";

import { SectionsProvider } from "../_ui/Section";
import { StatsTabs } from "./_components/kit";

/** Statistics: the seven sub-tabs (design SUBS) above every Statistics screen; folded widgets are remembered. */
export default async function StatisticsLayout({ children }: { children: React.ReactNode }) {
  const { locale, prefs } = await v1Session();
  return (
    <>
      <Suspense fallback={null}>
        <StatsTabs />
      </Suspense>
      <SectionsProvider value={{ collapsed: prefs.sections.collapsed, mode: prefs.sections.mode, labels: v1Dictionary(locale).common.sections }}>{children}</SectionsProvider>
    </>
  );
}
