/**
 * D-048 journey: a month before active tracking is reviewed — « Reviewed — incomplete history » — never closed. On the
 * guarded `e2e` database (synthetic data only); the stored record is asserted, and the start of active tracking is put
 * back as it was so the closing journeys that follow are untouched.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Page, expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;

async function signIn(page: Page) {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
}

async function setActiveFrom(month: string | null) {
  const value = JSON.stringify({ activeFrom: month });
  const [row] = await sql`select 1 from fin.user_preferences where owner_id = ${owner()}`;
  if (row) await sql`update fin.user_preferences set prefs = jsonb_set(prefs, '{tracking}', ${value}::jsonb) where owner_id = ${owner()}`;
  else await sql`insert into fin.user_preferences (owner_id, version, prefs) values (${owner()}, 2, jsonb_build_object('tracking', ${value}::jsonb))`;
}

test.describe("history before active tracking (D-048)", () => {
  test.skip(({ isMobile }) => !!isMobile, "desktop journey");
  test.afterEach(async () => setActiveFrom(null));

  test("a historical month is reviewed explicitly, as an immutable record — never closed", async ({ page }) => {
    await setActiveFrom("2026-02");
    await signIn(page);
    await page.goto("/statistics/closings/2026-01");
    await page.waitForLoadState("networkidle");
    const panel = page.getByTestId("history-review");
    await expect(panel).toBeVisible();
    // QA-FINAL-04: the page is the month's review — never titled as a closing
    await expect(page.getByRole("heading", { level: 1, name: "Revue de l’historique de janvier 2026" })).toBeVisible();
    await expect(page.getByText("Une revue n’est pas une clôture")).toBeVisible();
    const before = await sql`select count(*)::int n from fin.month_reviews where owner_id = ${owner()} and month = '2026-01'`;
    await page.getByTestId("history-review-action").getByRole("button").click();
    await expect(page.getByText("Mois marqué comme revu.")).toBeVisible();
    await expect(panel).toHaveAttribute("data-state", "reviewed");
    await expect(page.getByTestId("history-review-revisions")).toBeVisible();
    const after = await sql`select count(*)::int n from fin.month_reviews where owner_id = ${owner()} and month = '2026-01'`;
    expect(after[0]!.n).toBe(before[0]!.n + 1);
    // no closing came from it
    const closings = await sql`select count(*)::int n from fin.month_closings where owner_id = ${owner()} and month = '2026-01'`;
    expect(closings[0]!.n).toBe(0);
  });
});
