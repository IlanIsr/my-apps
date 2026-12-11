import { v1Session } from "@/lib/v1/session";
import { listClosings } from "@/server/closing";
import { pendingJobs } from "@/server/jobs";

import { ClosingsList } from "./_components/ClosingsList";

/** Statistiques › Clôtures mensuelles. */
export default async function ClosingsPage() {
  const s = await v1Session();
  return (
    <div className="ex-page">
      <ClosingsList months={await listClosings(s.db, s.ctx, s.today)} today={s.today} pendingJobs={await pendingJobs(s.db, s.ctx.ownerId)} />
    </div>
  );
}
