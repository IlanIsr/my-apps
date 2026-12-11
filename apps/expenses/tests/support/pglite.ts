/**
 * In-process Postgres (PGlite) with every real drizzle migration applied.
 * One database per test file; tests isolate themselves with unique owner ids.
 */
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

import * as legacy from "@/db/schema";
import * as fin from "@/db/fin";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

export async function createTestDb() {
  const client = new PGlite();
  const db = drizzle(client, { schema: { ...legacy, ...fin } });
  await migrate(db, { migrationsFolder });
  return { client, db };
}

export type TestDb = Awaited<ReturnType<typeof createTestDb>>;

let n = 0;
/** A fresh owner id per test, so tests never see each other's rows. */
export const newOwner = (label = "user") => `test_${label}_${Date.now().toString(36)}_${++n}`;
