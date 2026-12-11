import { notFound } from "next/navigation";

import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { closingView } from "@/server/closing";
import { monthReviewView } from "@/server/month-review";
import { getRecipient } from "@/server/email";
import { pendingJobs } from "@/server/jobs";

import { ClosingView } from "../_components/ClosingView";

/** One month's closing (steps, confirmation, closed view, revalidation). */
export default async function ClosingPage({ params }: { params: Promise<{ month: string }> }) {
  const { month } = await params;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) notFound();
  const s = await v1Session();
  const t = v1Dictionary(s.locale);
  const [v, recipient, pending] = await Promise.all([closingView(s.db, s.ctx, month, s.today), getRecipient(s.db, s.ctx), pendingJobs(s.db, s.ctx.ownerId)]);
  // D-048: a month before active tracking is reviewed, never closed
  const review = !v.facts.closable.ok && v.facts.closable.reason === "historical" ? await monthReviewView(s.db, s.ctx, month, s.today) : null;
  return (
    <div className="ex-page">
      <ClosingView v={v} c={t.common} names={t.categories.names as Record<string, string>} recipient={recipient ? { address: recipient.address, verified: recipient.verified } : null} pendingJobs={pending} review={review} />
    </div>
  );
}
