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
  test.setTimeout(300_000);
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
  await shot(page, "/transactions", `${p}-transactions-strict`);
  await setPrivacy("visible", "standard");
  // Phase 3: register, quick add, detail
  await shot(page, "/transactions", `${p}-transactions`);
  if (isMobile) await page.locator(".m-tabbar").getByRole("button", { name: "Ajouter" }).click();
  else await page.locator(".ex-header").getByRole("button", { name: "Ajouter", exact: true }).click();
  await page.getByText("Ce que cette opération change").waitFor();
  await page.screenshot({ path: `${dir}/${p}-quickadd.png` });
  await page.keyboard.press("Escape");
  const first = page.locator("[data-tx]").first();
  if (await first.count()) {
    await first.click();
    await page.getByText("Montants et dates").waitFor();
    await page.screenshot({ path: `${dir}/${p}-detail.png` });
  }
  await setPrefs({ locale: "he" });
  await shot(page, "/transactions", `${p}-transactions-he`);
  await setPrefs({ locale: "fr", theme: "dark" });
  await shot(page, "/transactions", `${p}-transactions-dark`);
  await setPrefs({ theme: "light" });
  await shot(page, "/settings/favorites", `${p}-favorites`);
  // Phase 4: accounts, commitments, planned operations, rules
  const id = async (q: string) => ((await sql.query(q, [owner()]))[0] as { id: string } | undefined)?.id;
  const bank = await id("select id from fin.accounts where owner_id = $1 and name = 'P4 Banque'");
  const loan = await id("select id from fin.commitments where owner_id = $1 and type = 'loan' order by created_at limit 1");
  const debt = await id("select id from fin.commitments where owner_id = $1 and type = 'debt' order by created_at limit 1");
  const inst = await id("select id from fin.commitments where owner_id = $1 and type = 'installment' order by created_at limit 1");
  const rule = await id("select id from fin.recurring_rules where owner_id = $1 order by created_at limit 1");
  await shot(page, "/statistics", `${p}-statistics`);
  await shot(page, "/statistics/finances/accounts", `${p}-fin-accounts`);
  if (bank) await shot(page, `/statistics/finances/accounts/${bank}`, `${p}-fin-account`);
  await shot(page, "/statistics/finances/commitments", `${p}-fin-commitments`);
  if (loan) await shot(page, `/statistics/finances/commitments/${loan}`, `${p}-fin-loan`);
  if (debt) await shot(page, `/statistics/finances/commitments/${debt}`, `${p}-fin-debt`);
  if (inst) await shot(page, `/statistics/finances/commitments/${inst}`, `${p}-fin-installment`);
  await shot(page, "/transactions/planned", `${p}-planned`);
  await shot(page, "/transactions/planned?view=calendar", `${p}-planned-calendar`);
  const row = page.getByTestId("occurrence").filter({ hasText: /À confirmer|À venir/ }).first();
  if (await row.count()) {
    await row.getByRole("button", { name: "Confirmer" }).click();
    await page.getByRole("button", { name: "Confirmer et créer la transaction" }).waitFor();
    await page.screenshot({ path: `${dir}/${p}-planned-confirm.png` });
    await page.keyboard.press("Escape");
  }
  await shot(page, "/settings/recurring", `${p}-rules`);
  if (rule) {
    await shot(page, `/settings/recurring/${rule}`, `${p}-rule`);
    await shot(page, `/settings/recurring/${rule}/edit`, `${p}-rule-edit`);
  }
  await shot(page, "/settings/commitments", `${p}-set-commitments`);
  await setPrefs({ locale: "he" });
  await shot(page, "/transactions/planned", `${p}-planned-he`);
  if (loan) await shot(page, `/statistics/finances/commitments/${loan}`, `${p}-fin-loan-he`);
  await setPrefs({ locale: "fr", theme: "dark" });
  if (bank) await shot(page, `/statistics/finances/accounts/${bank}`, `${p}-fin-account-dark`);
  await setPrefs({ theme: "light" });
  await setPrivacy("strict", "strict");
  if (loan) await shot(page, `/statistics/finances/commitments/${loan}`, `${p}-fin-loan-strict`);
  await setPrivacy("visible", "standard");
  // Phase 5: budgets, envelopes, goals, savings
  await shot(page, "/statistics/budgets", `${p}-budgets`);
  const prevMonth = await sql.query("select to_char(current_date - interval '1 month', 'YYYY-MM') m");
  await shot(page, `/statistics/budgets?month=${(prevMonth[0] as { m: string }).m}`, `${p}-budgets-prev`);
  await shot(page, "/settings/budgets", `${p}-set-budgets`);
  await shot(page, "/settings/envelopes", `${p}-set-envelopes`);
  await shot(page, "/settings/goals", `${p}-set-goals`);
  await setPrefs({ locale: "he" });
  await shot(page, "/statistics/budgets", `${p}-budgets-he`);
  await setPrefs({ locale: "fr", theme: "dark" });
  await shot(page, "/statistics/budgets", `${p}-budgets-dark`);
  await setPrefs({ theme: "light" });
  await setPrivacy("strict", "strict");
  await shot(page, "/statistics/budgets", `${p}-budgets-strict`);
  await setPrivacy("visible", "standard");
});
