import { notFound, redirect } from "next/navigation";

import { v1Session } from "@/lib/v1/session";
import { ServiceError } from "@/server/core";
import { reportLinkTarget } from "@/server/reports";

import { LinkExpired } from "./LinkExpired";

/**
 * The secure link of a report email: needs the owner's session (the proxy
 * sends anyone else to sign in), works 7 days after the email, then points
 * to the archive (the report itself stays there).
 */
export default async function ReportLinkPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const s = await v1Session();
  const target = await reportLinkTarget(s.db, s.ctx, id).catch((e) => {
    if (e instanceof ServiceError && e.code === "not-found") notFound();
    throw e;
  });
  if (!target.expired) redirect(`/statistics/reports/${target.reportId}`);
  return (
    <div className="ex-page">
      <LinkExpired />
    </div>
  );
}
