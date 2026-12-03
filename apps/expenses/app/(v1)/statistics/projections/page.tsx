import { CalendarClock } from "lucide-react";

import { v1Session } from "@/lib/v1/session";
import { enStats } from "@/i18n/v1/en-stats";
import { frStats } from "@/i18n/v1/fr-stats";
import { heStats } from "@/i18n/v1/he-stats";

import { EmptyState } from "../../_ui/feedback";

/** Statistiques › Projections: the engine and its screens arrive with Phase 9 (never a fake page, T-013). */
export default async function ProjectionsPage() {
  const { locale } = await v1Session();
  const t = { fr: frStats, en: enStats, he: heStats }[locale].projections;
  return (
    <div className="ex-page">
      <EmptyState icon={<CalendarClock className="ex-ic ex-ic--lg" />} title={t.title}>
        {t.text}
      </EmptyState>
    </div>
  );
}
