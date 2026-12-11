/**
 * Server-action runner for the V1 UI. The owner always comes from the
 * signed-in Clerk session (never from the client); services receive a
 * `user`-origin context; failures become stable codes the UI words.
 */
import "server-only";

import { revalidatePath } from "next/cache";

import { DatabaseNotConfiguredError } from "@/db/client";
import { finDb } from "@/db/fin-client";
import { financialToday } from "@/domain/dates";
import { currentOwnerId } from "@/lib/owner";
import { maintenanceMode } from "@/lib/v1/maintenance";
import { type Ctx, type FinDb, ServiceError, type ServiceErrorCode } from "@/server/core";

export type ActionCode = ServiceErrorCode | "not-signed-in" | "db-not-configured" | "maintenance" | "unknown";
/** `detail`: a machine key of the refused rule (e.g. `merge-target-merged`) when there is one — never user data. */
export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: ActionCode; detail?: string };

export interface ActionEnv {
  db: FinDb;
  ctx: Ctx;
  today: string;
}

export async function runAction<T>(
  fn: (env: ActionEnv) => Promise<T>,
  { revalidate = "/", readOnly = false }: { revalidate?: string; readOnly?: boolean } = {},
): Promise<ActionResult<T>> {
  // P13-2: during maintenance no action runs — refused before the session or the database is reached
  if (maintenanceMode() !== "off") return { ok: false, error: "maintenance" };
  try {
    const ownerId = await currentOwnerId();
    if (!ownerId) return { ok: false, error: "not-signed-in" };
    const data = await fn({ db: finDb(), ctx: { ownerId, origin: "user" }, today: financialToday() });
    if (!readOnly) revalidatePath(revalidate, "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof ServiceError) return e.detail && /^[a-z0-9-]{2,60}$/.test(e.detail) ? { ok: false, error: e.code, detail: e.detail } : { ok: false, error: e.code };
    if (e instanceof DatabaseNotConfiguredError) return { ok: false, error: "db-not-configured" };
    console.error("[expenses] action failed:", e instanceof Error ? e.message : "unknown error");
    return { ok: false, error: "unknown" };
  }
}
