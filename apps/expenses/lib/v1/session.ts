/**
 * The V1 request context: the signed-in owner (Clerk, server-side), the
 * service context, preferences and today's business date. Memoised per
 * request (`cache`) so the layout and the page share one lookup.
 */
import "server-only";

import { cache } from "react";

import { finDb } from "@/db/fin-client";
import { financialToday } from "@/domain/dates";
import { requireOwner } from "@/lib/owner";
import type { Ctx } from "@/server/core";
import { getPreferences } from "@/server/preferences";

export const v1Session = cache(async () => {
  const ownerId = await requireOwner();
  const ctx: Ctx = { ownerId, origin: "user" };
  const db = finDb();
  const prefs = await getPreferences(db, ctx);
  return { db, ctx, prefs, locale: prefs.locale, today: financialToday() };
});
