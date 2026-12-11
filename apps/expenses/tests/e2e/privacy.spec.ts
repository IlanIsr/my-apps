/**
 * Privacy regression (D-020 clarification): masking is a visual disclosure
 * control — owner data may be in the client payload, but standard and
 * strict masking hold during the server's first render, after hydration,
 * through client navigation, theme and language changes. Strict also hides
 * percentages, chart axes and bar lengths, tooltips, value-bearing
 * accessible names and progress indicators. Synthetic data, `e2e` branch.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Page, expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;
const AMOUNT = /\d[\d\u202f\u00a0 .,]*\s?₪|₪\s?\d/;
const PERCENT = /\d[\d\u202f\u00a0.,]*\s?%/;

async function setPrivacy(active: "visible" | "standard" | "strict") {
  const eyeLevel = active === "strict" ? "strict" : "standard";
  await sql`insert into fin.user_preferences (owner_id, version, prefs) values (${owner()}, 2, '{}'::jsonb) on conflict (owner_id) do nothing`;
  await sql`update fin.user_preferences set prefs = (prefs - 'dashboard') || jsonb_build_object('locale', 'fr', 'theme', 'light', 'privacy', coalesce(prefs->'privacy', '{}'::jsonb) || ${JSON.stringify({ active, eyeLevel, start: "last" })}::jsonb) where owner_id = ${owner()}`;
}

async function seed() {
  let [m] = await sql`select id from fin.merchants where owner_id = ${owner()} and name = 'PV Marché'`;
  if (!m) m = (await sql`insert into fin.merchants (owner_id, name, name_key) values (${owner()}, 'PV Marché', 'pv marche') returning id`)[0];
  const [cat] = await sql`select id from fin.categories where owner_id = ${owner()} and kind = 'expense' and archived_at is null order by position limit 1`;
  const [t] = await sql`select id from fin.transactions where owner_id = ${owner()} and merchant_id = ${m!.id}`;
  if (!t) {
    const today = new Date().toISOString().slice(0, 10);
    const [x] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, merchant_id) values (${owner()}, 'expense', ${today}, 12345, 'cash', ${m!.id}) returning id`;
    await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values (${owner()}, ${x!.id}, ${cat!.id}, 12345)`;
    await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values (${owner()}, ${x!.id}, ${today}, 12345, 'confirmed')`;
  }
}

/** Server HTML without its scripts (the data payload is allowed to carry figures). */
async function serverHtml(page: Page, path: string) {
  // the document response itself: what the server rendered, before any script ran
  const html = (await (await page.goto(path))!.text()) ?? "";
  return html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "");
}

/** Nothing on screen, in a tooltip or in an accessible name gives an amount (strict: no percentage, plot, axis or bar either). */
async function assertMasked(page: Page, level: "standard" | "strict") {
  await page.waitForLoadState("networkidle");
  await expect(page.locator("html")).toHaveAttribute("data-privacy", level === "strict" ? "strict" : "on");
  const visible = await page.evaluate(() => document.body.innerText);
  expect(visible).not.toMatch(/\d[\d\u202f\u00a0 .,]*\s?₪/);
  const attrs = await page.evaluate(() => [...document.querySelectorAll("[title],[aria-label]")].flatMap((e) => [e.getAttribute("title") ?? "", e.getAttribute("aria-label") ?? ""]));
  expect(attrs.filter((v) => /\d[\d\u202f\u00a0 .,]*\s?₪/.test(v))).toEqual([]);
  // every masked figure shows its mask (a real shape, never an invisible 0-px box — found in the D-031 screenshots)
  const flat = await page.locator(".ex-amt--masked").evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height < 8; }).length);
  expect(flat).toBe(0);
  if (level === "strict") {
    expect(attrs.filter((v) => /\d[\d\u202f\u00a0.,]*\s?%/.test(v))).toEqual([]);
    expect(await page.locator(".ex-pct").evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText).filter((x) => /\d/.test(x)))).toEqual([]);
    expect(await page.locator("svg title").count()).toBe(0);
    // plots (bars, progress tracks, axes, curves) are not visible at all
    const shown = await page.locator(".ex-chart-plot > *").evaluateAll((els) => els.filter((e) => getComputedStyle(e).visibility !== "hidden").length);
    expect(shown).toBe(0);
  }
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
  await page.goto("/transactions");
  await page.waitForLoadState("networkidle");
  await seed();
});

test.afterAll(async () => {
  await setPrivacy("visible");
  await sql`update fin.user_preferences set prefs = prefs || '{"theme":"system","locale":"fr"}'::jsonb where owner_id = ${owner()}`;
});

for (const level of ["standard", "strict"] as const) {
  test.describe(level, () => {
    test.skip(({ isMobile }) => !!isMobile, "desktop journey");

    test(`${level}: the server's first render, hydration, client navigation, theme and language changes never reveal an amount`, async ({ page }) => {
      await setPrivacy(level);
      // first byte: the server renders masked figures (no amount outside the data payload)
      const html = await serverHtml(page, "/statistics/expenses");
      expect(html).toMatch(/data-privacy="(on|strict)"/);
      expect(html).not.toMatch(AMOUNT);
      if (level === "strict") expect(html.match(/class="ex-pct[^"]*"[^>]*>[^<]*\d/g) ?? []).toEqual([]);
      // after hydration
      await page.goto("/statistics");
      await assertMasked(page, level);
      // client-side navigation between screens
      for (const tab of ["Dépenses", "Tendances", "Finances", "Projections", "Analyse"]) {
        await page.getByRole("link", { name: tab, exact: true }).click();
        await assertMasked(page, level);
      }
      // theme change, then back to Statistics through the header
      await page.goto("/settings/general");
      await page.getByRole("radiogroup", { name: "Thème" }).getByRole("radio", { name: "Sombre", exact: true }).click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await page.getByRole("link", { name: "Statistiques" }).first().click();
      await assertMasked(page, level);
      // language change, then Statistics again
      await page.goto("/settings/general");
      await page.getByRole("radiogroup", { name: "Langue de l’interface" }).getByRole("radio", { name: "English", exact: true }).click();
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await page.getByRole("link", { name: "Statistics" }).first().click();
      await assertMasked(page, level);
      await page.getByRole("link", { name: "Expenses", exact: true }).last().click();
      await assertMasked(page, level);
    });
  });
}

for (const level of ["standard", "strict"] as const) {
  test(`${level}: Phase 11 screens, the detail panel and the export confirmation never reveal an amount`, async ({ page, isMobile }) => {
    test.skip(!!isMobile, "desktop journey");
    await setPrivacy(level);
    for (const path of ["/settings/history", "/settings/admin", "/transactions/imports", "/statistics/closings", "/statistics/finances/accounts", "/commerce/products", "/review"]) {
      await page.goto(path);
      await assertMasked(page, level);
    }
    // a dialog / side panel: the operation's detail
    await page.goto("/transactions");
    await page.locator("[data-tx]").filter({ hasText: "PV Marché" }).first().click();
    await expect(page.getByText("Montants et dates")).toBeVisible();
    await assertMasked(page, level);
    // the export confirmation (the file itself carries amounts by nature: explicit action)
    await page.goto("/settings/data");
    await page.getByRole("button", { name: /Télécharger|Exporter/ }).first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await assertMasked(page, level);
  });
}

test("visible: the same screens do show the amounts (the checks above are not vacuous)", async ({ page, isMobile }) => {
  test.skip(!!isMobile, "desktop journey");
  await setPrivacy("visible");
  await page.goto("/statistics/expenses");
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => document.body.innerText)).toMatch(AMOUNT);
  expect(await page.evaluate(() => document.body.innerText)).toMatch(PERCENT);
});
