import { notFound } from "next/navigation";

import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { ServiceError } from "@/server/core";
import { reportDetail } from "@/server/reports";

import { ReportDetail } from "../_components/ReportsView";

/** One report version: preview, download, other languages, deliveries. */
export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const s = await v1Session();
  const d = await reportDetail(s.db, s.ctx, id).catch((e) => {
    if (e instanceof ServiceError && e.code === "not-found") notFound();
    throw e;
  });
  return (
    <div className="ex-page">
      <ReportDetail report={d.report} siblings={d.siblings} today={s.today} c={v1Dictionary(s.locale).common} />
    </div>
  );
}
