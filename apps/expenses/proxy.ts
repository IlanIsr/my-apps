/**
 * Next.js 16 network-boundary handler. Delegates to the shared Clerk proxy
 * (`@repo/auth/proxy`), gating every route behind a session — except the
 * daily job sweep, which Vercel Cron calls without a session and which
 * authenticates itself with `CRON_SECRET`. `config.matcher` must be a
 * literal here — Next can't read it through the re-export.
 */

import { createClerkProxy } from "@repo/auth/proxy";

export default createClerkProxy(["/api/cron/jobs"]);

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
