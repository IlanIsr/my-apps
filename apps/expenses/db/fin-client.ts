/**
 * Production database client for the V1 services (schema `fin`). Server-only.
 *
 * `neon-serverless` Pool over WebSockets: supports interactive transactions
 * and row locks, which closing, imports, reconciliation and merges need
 * (`neon-http` only runs non-interactive batches). One pool per server
 * instance (Vercel Fluid compute reuses instances); Node ≥ 22 provides the
 * global WebSocket the driver uses.
 *
 * The legacy UI keeps `db/client.ts` (neon-http) until it is replaced.
 */
import "server-only";

import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";

import * as fin from "./fin";
import { DatabaseNotConfiguredError } from "./client";
import type { FinDb } from "@/server/core";

let pool: Pool | null = null;
let cached: FinDb | null = null;

export function finDb(): FinDb {
  if (!cached) {
    const url = process.env.DATABASE_URL;
    if (!url) {
      console.error("[expenses] DATABASE_URL is not set.");
      throw new DatabaseNotConfiguredError();
    }
    pool = new Pool({ connectionString: url, max: 5 });
    pool.on("error", (e: Error) => console.error("[expenses] pool error:", e.message));
    cached = drizzle(pool, { schema: fin }) as unknown as FinDb;
  }
  return cached;
}

/** For scripts (CLI) that must exit cleanly. */
export async function closeFinDb(): Promise<void> {
  await pool?.end();
  pool = null;
  cached = null;
}
