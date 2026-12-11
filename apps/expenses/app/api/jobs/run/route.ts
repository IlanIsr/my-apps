import { PRIVATE, withOwner } from "@/lib/v1/api";
import { appUrl, resendProvider } from "@/server/email";
import { pendingJobs, runJobs } from "@/server/jobs";
import { chromiumRenderer } from "@/server/pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Runs the signed-in owner's due jobs (report PDFs, report emails) — asked
 * by the browser right after a closing, and by the report screens. Only that
 * owner's jobs; the daily cron sweeps the rest.
 */
export async function POST() {
  return withOwner(async ({ db, ctx }) => {
    const r = await runJobs(db, { renderer: chromiumRenderer, mailer: resendProvider, appUrl: appUrl() }, { ownerId: ctx.ownerId, limit: 6, deadlineMs: 240_000 });
    return Response.json({ done: r.done, retried: r.retried, errors: r.errors, pending: await pendingJobs(db, ctx.ownerId) }, { headers: PRIVATE });
  });
}
