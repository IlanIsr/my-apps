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

type ClerkUser = { id: string; email_addresses: { email_address: string }[] };

/**
 * The dedicated test user of the Clerk development instance, found by its
 * external id or created once, with its `+clerk_test` email address
 * (idempotent: attached only when missing). Tests sign in with email + code:
 * Clerk sends nothing to such an address and accepts the fixed test code.
 */
async function ensureTestUser(): Promise<string> {
  const q = new URLSearchParams({ external_id: target.testUserExternalId });
  let [user] = await clerkApi<ClerkUser[]>(`/users?${q}`);
  user ??= await clerkApi<ClerkUser>("/users", {
    method: "POST",
    body: JSON.stringify({ external_id: target.testUserExternalId, first_name: "E2E", last_name: "Playwright", skip_password_requirement: true }),
  });
  if (!user.email_addresses.some((e) => e.email_address === target.testUserEmail)) {
    await clerkApi("/email_addresses", {
      method: "POST",
      body: JSON.stringify({ user_id: user.id, email_address: target.testUserEmail, verified: true, primary: true }),
    });
  }
  return user.id;
}

export default async function globalSetup() {
  const env = e2eEnv();
  await resetDatabase(env.databaseUrl);
  const userId = await ensureTestUser();
  process.env.EXPENSES_E2E_USER_ID = userId;
  await clerkSetup();
}
