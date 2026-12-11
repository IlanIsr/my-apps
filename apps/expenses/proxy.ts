/**
 * Next.js 16 network-boundary handler. Delegates to the shared Clerk proxy
 * (`@repo/auth/proxy`), gating every route behind a session — except the
 * daily job sweep, which Vercel Cron calls without a session and which
 * authenticates itself with `CRON_SECRET`. `config.matcher` must be a
 * literal here — Next can't read it through the re-export.
 */

import { createClerkProxy } from "@repo/auth/proxy";
import { type NextFetchEvent, type NextRequest, NextResponse } from "next/server";

import { maintenanceBody, maintenanceGate, maintenanceMode } from "./lib/v1/maintenance";
import { legacyRedirect } from "./lib/v1-routes";

const clerk = createClerkProxy(["/api/cron/jobs"]);

/** P13-2: the maintenance gate comes first — a refused request never reaches the application; then the legacy pages' redirects. */
export default function proxy(req: NextRequest, event: NextFetchEvent) {
  const mode = maintenanceMode();
  const refused = maintenanceGate(req.method, req.nextUrl.pathname, mode);
  if (refused) {
    const { body, type } = maintenanceBody(refused.kind, mode);
    return new NextResponse(body, { status: 503, headers: { "content-type": type, "retry-after": "300", "cache-control": "no-store" } });
  }
  // Phase 13 — the UI switch (T-008): the previous application's pages are never run; temporary redirect (rollback-safe)
  const v1 = legacyRedirect(req.nextUrl.pathname);
  if (v1) return NextResponse.redirect(new URL(v1, req.url), 307);
  return clerk(req, event);
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
