/**
 * The approved sequence, on any database: (1) the one-time reconstruction of the legacy data, verified;
 * (2) the two annual statements through the standard V1 import; (3) the consolidated verification.
 * Used by the in-memory simulation and by the guarded application to the real-data branch — the same code path.
 */
import { readFileSync } from "node:fs";

import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";

import * as fin from "@/db/fin";
import type { Ctx, FinDb } from "@/server/core";

import { importAnnual } from "./annual";
import { buildConsolidated, countsOf } from "./consolidated";
import { persistedSummary } from "./persisted";
import { buildReport } from "./report";
import { loadSource, openDryRunDb, reconstruct, today } from "./reconstruct";
import { PROTECTED_DIR, sha256 } from "./source.mjs";
import { targetUrl } from "./target.mjs";

export type Source = ReturnType<typeof loadSource>;

/** The owner the real-data branch is written for (the development identity of the user, for local consultation). */
export function destinationCtx(src: Source): Ctx {
  const map = JSON.parse(readFileSync(`${PROTECTED_DIR}/phase12/owner-map.json`, "utf8")) as { source: { ownerId: string }; destinations: Record<string, { ownerId: string; verified?: unknown }> };
  if (map.source.ownerId !== src.sourceOwner) throw new Error("the source owner is not the one of the owner mapping");
  const ownerId = map.destinations["v1-real"]?.ownerId;
  if (!ownerId || ownerId === src.sourceOwner) throw new Error("the destination owner of the real-data branch is missing, or is the production identity");
  return { ownerId, origin: "restore", reason: "Migration unique depuis l'ancienne application (Phase 12)" };
}

export async function runPipeline(db: FinDb, ctx: Ctx, src: Source, progress: (stage: string) => void = () => {}) {
  progress("reconstruction of the legacy data and the confirmed statements");
  const run = await reconstruct(db, ctx, src);
  progress("verification of the reconstruction");
  const stage1 = await buildReport(db, ctx, src, run);
  const before = await countsOf(db, ctx);
  progress("annual statements through the standard V1 import");
  const annual = await importAnnual(db, ctx, run);
  progress("consolidated verification");
  const built = await buildConsolidated(db, ctx, src, run, stage1, annual, before);
  return { run, stage1, annual, built, digest: sha256(JSON.stringify([stage1.summary, built.summary])) };
}
export type Pipeline = Awaited<ReturnType<typeof runPipeline>>;

/** The approved result, recomputed in an in-memory database (no Neon database is opened). */
export async function simulateReference(src: Source, ctx: Ctx) {
  const { db, client } = await openDryRunDb();
  try {
    const p = await runPipeline(db, ctx, src);
    return { ...p, persisted: await persistedSummary(db, ctx, today) };
  } finally {
    await client.close();
  }
}

/** A pooled connection to a branch named by a protected credential file; never an endpoint the application uses. */
export function openTarget(name: string, endpoint: string) {
  const { url } = targetUrl(name, endpoint);
  const pool = new Pool({ connectionString: url, max: 3 });
  pool.on("error", () => console.error("pool error (connection lost)"));
  return { db: drizzle(pool, { schema: fin }) as unknown as FinDb, close: () => pool.end() };
}
