/**
 * P13-2 — maintenance (read-only) with a signed-in user, on synthetic data: the pages are consulted; every mutation
 * attempt — a server action, an API write, the job routes, an export (it writes its audit entry) — is refused with the
 * maintenance answer, and the database is unchanged afterwards. The essential read-only journeys of the cutover's
 * smoke tests work, also on a database whose runtime role is write-frozen (`target.ts`).
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { expect, test } from "@playwright/test";

import { target } from "../e2e/env";
import { maintenanceTarget } from "./target";

const db = maintenanceTarget();
const sql = neon(db.stateUrl);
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
  await expect(page.getByRole("navigation").first()).toBeVisible();
  await page.goto("/transactions");
  await expect(page).toHaveURL(/\/transactions/);

  // the user's own session, straight at the server: a server action, API writes, the job routes
  const attempts = [
    page.request.post("/transactions", { headers: { "Next-Action": "0".repeat(40), "content-type": "text/plain;charset=UTF-8" }, data: "[]", maxRedirects: 0 }),
    page.request.post("/settings/general", { headers: { "Next-Action": "0".repeat(40) }, data: "[]", maxRedirects: 0 }),
    page.request.put("/api/exports", { data: {}, maxRedirects: 0 }),
    page.request.post("/api/jobs/run", { maxRedirects: 0 }),
    page.request.get("/api/cron/jobs", { maxRedirects: 0 }),
    page.request.get("/api/exports?kind=json&confirm=1", { maxRedirects: 0 }),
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

/** The cutover's smoke tests (CUTOVER.md step 13): what the user reads before production reopens. */
const ESSENTIAL = ["/statistics", "/statistics/expenses", "/statistics/budgets", "/statistics/projections", "/statistics/closings", "/statistics/reports", "/transactions", "/transactions/planned", "/commerce/stores", "/commerce/products", "/review", "/settings/reports", "/settings/data"];

test("signed in during maintenance: the essential read-only journeys work and write nothing", async ({ page }) => {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
  const before = await state();
  for (const path of ESSENTIAL) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    await expect(page.getByRole("navigation").first(), path).toBeVisible();
    await expect(page.getByTestId("page-error"), path).toHaveCount(0);
    await expect(page.getByTestId("page-not-found"), path).toHaveCount(0);
  }
  // D-4: no email provider in this run — said up front
  await page.goto("/settings/reports");
  await expect(page.getByTestId("mail-off")).toBeVisible();
  // a stored report's PDF, when this database holds one (the frozen copy does; a freshly reset `e2e` does not)
  const [report] = await sql`select id from fin.report_versions where owner_id = ${owner()} and status = 'ready' limit 1`;
  test.info().annotations.push({ type: "stored report", description: report ? "read" : "none in this database" });
  if (db.frozen) expect(report, "the frozen copy holds a stored report").toBeTruthy();
  if (report) {
    const pdf = await page.request.get(`/api/reports/${report.id}/pdf`);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toBe("application/pdf");
    expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
  }
  expect(await state()).toEqual(before);
});
