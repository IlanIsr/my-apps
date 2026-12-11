/**
 * Real-Postgres test database (Neon branch `test`), guarded.
 *
 * The URL comes from EXPENSES_TEST_DATABASE_URL (apps/expenses/.env.test.local,
 * git-ignored) — never DATABASE_URL. Before anything else the harness checks
 * that the URL's Neon endpoint is exactly the one in tests/db/target.json and
 * not one of the forbidden (main / preprod) endpoints; only then may it reset
 * the branch (drop + re-create every schema, apply every migration).
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Pool, neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";

const root = fileURLToPath(new URL("../..", import.meta.url));

interface Target {
  endpointId: string;
  forbiddenEndpointIds: string[];
}

function endpointOf(url: string): string {
  const host = new URL(url).hostname;
  return host.split(".")[0]!.replace(/-pooler$/, "");
}

/** Returns the guarded test URL, or null when no test database is configured. */
export function testDatabaseUrl(): string | null {
  const envFile = `${root}/.env.test.local`;
  if (!process.env.EXPENSES_TEST_DATABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);
  const url = process.env.EXPENSES_TEST_DATABASE_URL;
  if (!url) return null;
  const target = JSON.parse(readFileSync(`${root}/tests/db/target.json`, "utf8")) as Target;
  const endpoint = endpointOf(url);
  if (endpoint !== target.endpointId) {
    throw new Error(`refusing to run: ${endpoint} is not the test endpoint ${target.endpointId}`);
  }
  if (target.forbiddenEndpointIds.includes(endpoint)) throw new Error("refusing to run against a forbidden endpoint");
  if (process.env.DATABASE_URL && endpointOf(process.env.DATABASE_URL) === endpoint) {
    throw new Error("refusing to run: the test URL is the app's DATABASE_URL");
  }
  return url;
}

/** Drops and re-creates every schema of the guarded test branch, then applies all migrations. */
export async function resetTestDatabase(url: string): Promise<void> {
  if (testDatabaseUrl() !== url) throw new Error("reset refused: not the guarded test URL");
  const sql = neon(url);
  await sql.query("DROP SCHEMA IF EXISTS fin CASCADE");
  await sql.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
  await sql.query("DROP SCHEMA IF EXISTS public CASCADE");
  await sql.query("CREATE SCHEMA public");
  const pool = new Pool({ connectionString: url });
  try {
    await migrate(drizzle(pool), { migrationsFolder: `${root}/drizzle` });
  } finally {
    await pool.end();
  }
}
