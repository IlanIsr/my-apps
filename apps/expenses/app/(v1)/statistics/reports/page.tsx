import { v1Session } from "@/lib/v1/session";
import { listReports } from "@/server/reports";

import { ReportsArchive } from "./_components/ReportsView";

/** Archive des rapports. */
export default async function ReportsPage() {
  const s = await v1Session();
  return (
    <div className="ex-page">
      <ReportsArchive reports={await listReports(s.db, s.ctx)} today={s.today} />
    </div>
  );
}
