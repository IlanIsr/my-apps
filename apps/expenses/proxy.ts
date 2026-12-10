/**
 * Next.js 16 network-boundary handler. The maintenance gate comes first (cutover to V1: a refused request never
 * reaches the application); then the shared Clerk proxy (`@repo/auth/proxy`) gates every route behind a session.
 * `config.matcher` must be a literal here — Next can't read it through the re-export.
 */

import { clerkProxy } from "@repo/auth/proxy";
import { type NextFetchEvent, type NextRequest, NextResponse } from "next/server";

import { maintenanceBody, maintenanceGate, maintenanceMode } from "./lib/maintenance";

export default function proxy(req: NextRequest, event: NextFetchEvent) {
  const mode = maintenanceMode();
  const refused = maintenanceGate(req.method, req.nextUrl.pathname, mode);
  if (refused) {
    const { body, type } = maintenanceBody(refused.kind, mode);
    return new NextResponse(body, { status: 503, headers: { "content-type": type, "retry-after": "300", "cache-control": "no-store" } });
  }
  return clerkProxy(req, event);
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
