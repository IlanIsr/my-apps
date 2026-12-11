/**
 * Route-handler helpers (Phase 10 API routes): the owner from the Clerk
 * session only, stable error responses that never echo data, private
 * no-store caching.
 */
import "server-only";

import { DatabaseNotConfiguredError } from "@/db/client";
import { finDb } from "@/db/fin-client";
import { currentOwnerId } from "@/lib/owner";
import { type Ctx, type FinDb, ServiceError } from "@/server/core";

export const PRIVATE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" } as const;

const STATUS: Record<string, number> = { "not-found": 404, invalid: 400, "invalid-reference": 400, conflict: 409, stale: 409, "forbidden-state": 409 };

export function errorResponse(code: string, status = STATUS[code] ?? 500) {
  return Response.json({ error: code }, { status, headers: PRIVATE });
}

/** Runs a handler for the signed-in owner (401 without a session). */
export async function withOwner(fn: (env: { db: FinDb; ctx: Ctx }) => Promise<Response>): Promise<Response> {
  try {
    const ownerId = await currentOwnerId();
    if (!ownerId) return errorResponse("not-signed-in", 401);
    return await fn({ db: finDb(), ctx: { ownerId, origin: "user" } });
  } catch (e) {
    if (e instanceof ServiceError) return errorResponse(e.code);
    if (e instanceof DatabaseNotConfiguredError) return errorResponse("db-not-configured", 503);
    console.error("[expenses] route failed:", e instanceof Error ? e.name : "unknown");
    return errorResponse("unknown", 500);
  }
}
