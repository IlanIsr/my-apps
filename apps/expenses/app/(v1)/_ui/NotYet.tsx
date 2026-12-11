import { Construction } from "lucide-react";

import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";

import { EmptyState } from "./feedback";

/** Placeholder for a main section that is not built yet (never claims a feature). */
export async function NotYet() {
  const { locale } = await v1Session();
  const t = v1Dictionary(locale).shell.notYet;
  return (
    <div className="ex-page">
      <EmptyState icon={<Construction className="ex-ic ex-ic--lg" />} title={t.title}>
        {t.body}
      </EmptyState>
    </div>
  );
}
