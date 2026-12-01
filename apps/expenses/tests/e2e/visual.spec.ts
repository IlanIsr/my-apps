/**
 * Opt-in screenshots for the design review (not assertions): run the suite
 * with VISUAL_DIR=<folder> after the journeys, which leave synthetic data.
 * Desktop: each settings page in light, dark, Hebrew (RTL) and strict
 * masking; mobile: list-first navigation and pages.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Page, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const dir = process.env.VISUAL_DIR;
const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;

async function setPrefs(patch: Record<string, unknown>) {
  await sql`update fin.user_preferences set prefs = prefs || ${JSON.stringify(patch)}::jsonb where owner_id = ${owner()}`;
}
async function setPrivacy(active: string, eyeLevel: string) {
  await sql`update fin.user_preferences set prefs = jsonb_set(prefs, '{privacy}', (prefs->'privacy') || ${JSON.stringify({ active, eyeLevel, start: "last" })}::jsonb) where owner_id = ${owner()}`;
}
async function shot(page: Page, path: string, name: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
}

test.describe.configure({ mode: "serial" });
test.skip(!dir, "set VISUAL_DIR to capture screenshots");

test.beforeEach(async ({ page }) => {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
});

test.afterAll(async () => {
  if (!dir) return;
  await setPrefs({ locale: "fr", theme: "system" });
  await setPrivacy("visible", "standard");
});

test("screens", async ({ page, isMobile }) => {
  const p = isMobile ? "m" : "d";
  await setPrefs({ locale: "fr", theme: "light" });
  await setPrivacy("visible", "standard");
  if (isMobile) await shot(page, "/settings", `${p}-settings-list`);
  for (const [path, name] of [
    ["/settings/general", "general"],
    ["/settings/categories", "categories"],
    ["/settings/merchants", "merchants"],
    ["/settings/accounts", "accounts"],
  ] as const) {
    await shot(page, path, `${p}-${name}-light`);
  }
  await setPrefs({ theme: "dark" });
  await shot(page, "/settings/accounts", `${p}-accounts-dark`);
  await shot(page, "/settings/categories", `${p}-categories-dark`);
  await setPrefs({ theme: "light", locale: "he" });
  await shot(page, "/settings/categories", `${p}-categories-he`);
  await shot(page, "/settings/merchants", `${p}-merchants-he`);
  await setPrefs({ locale: "fr" });
  await setPrivacy("strict", "strict");
  await shot(page, "/settings/categories", `${p}-categories-strict`);
});
