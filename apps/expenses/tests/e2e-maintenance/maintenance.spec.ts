/**
 * P13-2 — maintenance (read-only) with a signed-in user, on synthetic data: the pages are consulted; every mutation
 * attempt — a server action, an API write, the job routes — is refused with the maintenance answer, and the database
 * is unchanged afterwards.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { expect, test } from "@playwright/test";

import { e2eEnv, target } from "../e2e/env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;
/** Rows of every V1 table holding this user's data, and the user's jobs: the whole footprint of a write. */
const state = async () => {
  const tables = await sql`select table_name t from information_schema.columns where table_schema = 'fin' and column_name = 'owner_id' and table_name in (select table_name from information_schema.tables where table_schema = 'fin' and table_type = 'BASE TABLE') order by 1`;
  const out: Record<string, number> = {};
  for (const { t } of tables) out[t] = (await sql.query(`select count(*)::int n from fin."${t}" where owner_id = $1`, [owner()]))[0]!.n;
  return out;
};

test("signed in during maintenance: pages are read, every write is refused and nothing changes", async ({ page }) => {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
  const before = await state();

  await page.goto("/statistics");
  await expect(page).toHaveURL(/\/statistics$/);
  await expect(page.getByRole("navigation", { name: "Navigation principale" })).toBeVisible();
  await page.goto("/transactions");
  await expect(page).toHaveURL(/\/transactions/);

  // the user's own session, straight at the server: a server action, API writes, the job routes
  const attempts = [
    page.request.post("/transactions", { headers: { "Next-Action": "0".repeat(40), "content-type": "text/plain;charset=UTF-8" }, data: "[]", maxRedirects: 0 }),
    page.request.post("/settings/general", { headers: { "Next-Action": "0".repeat(40) }, data: "[]", maxRedirects: 0 }),
    page.request.put("/api/exports", { data: {}, maxRedirects: 0 }),
    page.request.post("/api/jobs/run", { maxRedirects: 0 }),
    page.request.get("/api/cron/jobs", { maxRedirects: 0 }),
  ];
  for (const r of await Promise.all(attempts)) {
    expect(r.status()).toBe(503);
    expect(r.headers()["retry-after"]).toBe("300");
  }
  // a write from the interface: the request never reaches the application
  const refused = page.waitForResponse((r) => r.request().method() === "POST" && r.status() === 503);
  await page.evaluate(() => fetch("/transactions", { method: "POST", headers: { "Next-Action": "0".repeat(40) }, body: "[]" }));
  await refused;

  expect(await state()).toEqual(before);
});
