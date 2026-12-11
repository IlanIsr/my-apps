import { timingSafeEqual } from "node:crypto";

import { finDb } from "@/db/fin-client";
import { PRIVATE, errorResponse } from "@/lib/v1/api";
import { appUrl, resendProvider } from "@/server/email";
import { runJobs } from "@/server/jobs";
import { chromiumRenderer } from "@/server/pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Daily sweep of due jobs for every owner (Vercel Cron). Public for the
 * proxy, protected here by `CRON_SECRET` (Authorization: Bearer); refused
 * when the secret is not configured.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return errorResponse("not-configured", 503);
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return errorResponse("forbidden", 401);
  const r = await runJobs(finDb(), { renderer: chromiumRenderer, mailer: resendProvider, appUrl: appUrl() }, { limit: 30, deadlineMs: 270_000 });
  return Response.json({ done: r.done, retried: r.retried, errors: r.errors.length }, { headers: PRIVATE });
}
