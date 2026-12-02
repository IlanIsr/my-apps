import { ChartPie, Gauge, HandCoins, Landmark } from "lucide-react";
import Link from "next/link";

import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";

import { EmptyState } from "../_ui/feedback";

/**
 * Statistiques. The seven analysis sub-tabs arrive in Phase 8; the
 * financial workflow pages (accounts, commitments) are already here.
 */
export default async function StatisticsPage() {
  const { locale } = await v1Session();
  const t = v1Dictionary(locale).finance.hub;
  return (
    <div className="ex-page ex-stack">
      <div className="ex-card">
        <div className="ex-card__head">
          <span className="ex-card__title">{t.title}</span>
        </div>
        <div className="ex-card__body ex-stack">
          <span className="ex-subtle">{t.body}</span>
          <Link href="/statistics/budgets" className="ov-li">
            <Gauge className="ex-ic" aria-hidden />
            <span className="ov-li__main">
              <span className="ov-li__t">{t.budgets}</span>
              <span className="ex-subtle" style={{ fontSize: 12 }}>{t.budgetsSub}</span>
            </span>
          </Link>
          <Link href="/statistics/finances/accounts" className="ov-li">
            <Landmark className="ex-ic" aria-hidden />
            <span className="ov-li__main">
              <span className="ov-li__t">{t.accounts}</span>
              <span className="ex-subtle" style={{ fontSize: 12 }}>{t.accountsSub}</span>
            </span>
          </Link>
          <Link href="/statistics/finances/commitments" className="ov-li">
            <HandCoins className="ex-ic" aria-hidden />
            <span className="ov-li__main">
              <span className="ov-li__t">{t.commitments}</span>
              <span className="ex-subtle" style={{ fontSize: 12 }}>{t.commitmentsSub}</span>
            </span>
          </Link>
        </div>
      </div>
      <EmptyState icon={<ChartPie className="ex-ic ex-ic--lg" />} title={t.later} />
    </div>
  );
}
