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
const state = async () => (await sql`select (select count(*) from fin.transactions where owner_id = ${owner()})::int t, (select count(*) from fin.audit_log where owner_id = ${owner()})::int a, (select count(*) from fin.jobs where owner_id = ${owner()})::int j`)[0];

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
