/**
 * Repeatable, idempotent E2E setup:
 * 1. reset the guarded Neon `e2e` branch (drop schemas, apply every migration);
 * 2. get or create the dedicated test user in the Clerk development instance;
 * 3. prepare Clerk's testing token (bot protection bypass for tests only —
 *    nothing in the application code changes).
 */
import { clerkSetup } from "@clerk/testing/playwright";
import { Pool, neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";
import { fileURLToPath } from "node:url";

import { clerkApi, e2eEnv, target } from "./env";

const root = fileURLToPath(new URL("../..", import.meta.url));

async function resetDatabase(url: string) {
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

/**
 * The dedicated test user of the Clerk development instance, found by its
 * external id or created once (idempotent). The instance is social-only, so
 * the user has no email or password: tests sign in with a single-use ticket.
 */
async function ensureTestUser(): Promise<string> {
  const q = new URLSearchParams({ external_id: target.testUserExternalId });
  const found = await clerkApi<{ id: string }[]>(`/users?${q}`);
  if (found[0]) return found[0].id;
  const created = await clerkApi<{ id: string }>("/users", {
    method: "POST",
    body: JSON.stringify({ external_id: target.testUserExternalId, first_name: "E2E", last_name: "Playwright", skip_password_requirement: true }),
  });
  return created.id;
}

export default async function globalSetup() {
  const env = e2eEnv();
  await resetDatabase(env.databaseUrl);
  const userId = await ensureTestUser();
  process.env.EXPENSES_E2E_USER_ID = userId;
  await clerkSetup();
}
