"use client";

import { Clock } from "lucide-react";
import Link from "next/link";

import { useClosingTexts } from "../../_ui/closing-texts";
import { EmptyState } from "../../_ui/feedback";

export function LinkExpired() {
  const t = useClosingTexts();
  return (
    <div className="ex-card">
      <EmptyState icon={<Clock className="ex-ic" aria-hidden />} title={t.reports.linkExpired} actions={<Link className="ex-btn ex-btn--primary" href="/statistics/reports">{t.reports.linkOpen}</Link>} />
    </div>
  );
}
