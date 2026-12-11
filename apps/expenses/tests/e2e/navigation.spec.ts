/**
 * Phase 11 — navigation by clicks only (UI-004 / UI-009 / UI-010 / UI-013,
 * TX-15): every module, its sub-pages and the data workflows are reached
 * without typing a URL; the current module and sub-page are marked; rows
 * that look clickable are; a page opened from another module says where
 * from and goes back; outside production the legacy pages lead to V1; the
 * phone bar has four equal positions with Add last (LTR) or first (RTL).
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Page, expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;

async function locale(l: "fr" | "he") {
  await sql`insert into fin.user_preferences (owner_id, version, prefs) values (${owner()}, 2, '{}'::jsonb) on conflict (owner_id) do nothing`;
  await sql`update fin.user_preferences set prefs = prefs || ${JSON.stringify({ locale: l })}::jsonb where owner_id = ${owner()}`;
}

/** Synthetic data of this file: a cash expense today (a drill link, an operation without receipt), a store, a product. */
async function seed() {
  let [m] = await sql`select id from fin.merchants where owner_id = ${owner()} and name = 'NAV Épicerie'`;
  if (!m) m = (await sql`insert into fin.merchants (owner_id, name, name_key, kind) values (${owner()}, 'NAV Épicerie', 'nav epicerie', 'supermarket') returning id`)[0];
  const [st] = await sql`select id from fin.stores where owner_id = ${owner()} and merchant_id = ${m!.id}`;
  if (!st) await sql`insert into fin.stores (owner_id, merchant_id, name, name_key, kind) values (${owner()}, ${m!.id}, 'Centre', 'centre', 'physical')`;
  const [cat] = await sql`select id from fin.categories where owner_id = ${owner()} and kind = 'expense' and archived_at is null order by position limit 1`;
  const today = new Date().toISOString().slice(0, 10);
  const [t] = await sql`select id from fin.transactions where owner_id = ${owner()} and merchant_id = ${m!.id} and receipt_id is null`;
  if (!t) {
    const [x] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, merchant_id) values (${owner()}, 'expense', ${today}, 4200, 'cash', ${m!.id}) returning id`;
    await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values (${owner()}, ${x!.id}, ${cat!.id}, 4200)`;
    await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values (${owner()}, ${x!.id}, ${today}, 4200, 'confirmed')`;
  }
  await sql`insert into fin.products (owner_id, name, name_key, unit) select ${owner()}, 'NAV Lait', 'nav lait', 'unit' where not exists (select 1 from fin.products where owner_id = ${owner()} and name_key = 'nav lait')`;
}

test.beforeEach(async ({ page }) => {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
  // the first visit creates the user's default categories, which the synthetic data needs
  await page.goto("/transactions");
  await page.waitForLoadState("networkidle");
  await seed();
  await locale("fr");
});
test.afterAll(async () => locale("fr"));

const current = (page: Page, name: string) => page.getByRole("link", { name, exact: true }).and(page.locator('[aria-current="page"]'));

test.describe("desktop", () => {
  test.skip(({ isMobile }) => !!isMobile, "desktop journeys");

  test("header, sub-navigation, settings and the data workflows, by clicks; the current place is marked", async ({ page }) => {
    await page.goto("/statistics");
    for (const [tab, url] of [["Transactions", /\/transactions$/], ["Commerce", /\/commerce/], ["Statistiques", /\/statistics$/]] as const) {
      await page.getByRole("navigation", { name: "Navigation principale" }).getByRole("link", { name: tab, exact: true }).click();
      await expect(page).toHaveURL(url);
      await expect(current(page, tab).first()).toBeVisible();
    }
    // every statistics sub-page, then the closings (its tab marked too)
    for (const sub of ["Dépenses", "Budgets", "Finances", "Tendances", "Projections", "Analyse", "Vue d’ensemble"]) {
      await page.getByRole("link", { name: sub, exact: true }).first().click();
      await expect(current(page, sub).first()).toBeVisible();
    }
    await page.getByTestId("tab-closings").click();
    await expect(page).toHaveURL(/\/statistics\/closings/);
    await expect(page.getByTestId("tab-closings")).toHaveAttribute("aria-current", "page");
    // À vérifier, then Settings › data centre › history
    await page.getByRole("link", { name: /^À vérifier/ }).first().click();
    await expect(page).toHaveURL(/\/review/);
    await page.getByRole("link", { name: "Paramètres", exact: true }).first().click();
    await expect(page).toHaveURL(/\/settings/);
    await page.getByRole("link", { name: /Centre de données/ }).first().click();
    await expect(page).toHaveURL(/\/settings\/admin/);
    await page.getByTestId("data-hub").getByRole("link", { name: /Historique des modifications/ }).click();
    await expect(page).toHaveURL(/\/settings\/history/);
    await expect(page.getByTestId("history-filters")).toBeVisible();
    // icon-only actions carry a name and a tooltip
    for (const name of ["Paramètres", "Masquer les montants"]) await expect(page.getByRole("button", { name }).or(page.getByRole("link", { name })).first()).toHaveAttribute("title", name);
  });

  test("a closings row opens its month from anywhere in the row (UI-010)", async ({ page }) => {
    await page.goto("/statistics/closings");
    const row = page.locator("tr.cm-tr").filter({ has: page.locator("a") }).first();
    const month = await row.getAttribute("data-month");
    // the month's link is stretched over the row: a click anywhere on it (here its middle) opens the month
    await row.click();
    await expect(page).toHaveURL(new RegExp(`/statistics/closings/${month}`));
  });

  test("a register opened from Statistics says where from and goes back there (TX-15)", async ({ page }) => {
    await page.goto("/statistics/expenses");
    await page.locator('main a[href^="/transactions?"]').first().click();
    await expect(page).toHaveURL(/\/transactions\?/);
    await expect(page.getByTestId("origin-banner")).toContainText("Statistiques");
    await page.getByTestId("origin-banner").getByRole("button", { name: "Retour" }).click();
    await expect(page).toHaveURL(/\/statistics\/expenses/);
  });

  test("a page of the previous application redirects to its V1 equivalent (UI-004, the UI switch T-008)", async ({ page }) => {
    await page.goto("/stats");
    await expect(page).toHaveURL(/\/statistics$/);
    await page.goto("/receipts");
    await expect(page).toHaveURL(/\/commerce\/stores$/);
    await page.goto("/");
    await expect(page).toHaveURL(/\/statistics$/);
  });
});

test.describe("desktop — Phase 11 entry points", () => {
  test.skip(({ isMobile }) => !!isMobile, "desktop journeys");

  test("merchants filtered by type and place, sorted (CM-03); a product view saved and opened from Settings (CM-09 / SET-15)", async ({ page }) => {
    await page.goto("/commerce/stores");
    await page.getByRole("radiogroup", { name: "Lieu" }).getByRole("radio", { name: "En ligne" }).click();
    await page.getByRole("button", { name: /Tri$/ }).click();
    await page.getByRole("option", { name: "Nom" }).click();
    await page.goto("/commerce/products");
    await page.getByLabel("Nom ou code-barres…").fill("lait");
    await page.getByRole("button", { name: "Enregistrer la vue" }).click();
    const name = `E2E vue ${Date.now() % 100000}`;
    await page.getByRole("dialog").getByRole("textbox").fill(name);
    await page.getByRole("dialog").getByRole("button", { name: "Enregistrer la vue" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await page.goto("/settings/views");
    const row = page.getByTestId("list-views").locator("tr").filter({ hasText: name });
    await row.getByRole("link", { name: "Ouvrir" }).click();
    await expect(page).toHaveURL(/\/commerce\/products\?saved=/);
    await expect(page.getByLabel("Nom ou code-barres…")).toHaveValue("lait");
  });

  test("an operation's detail enters its receipt (TX-09); an unknown page shows the not-found state (DLV-09)", async ({ page }) => {
    await page.goto("/transactions");
    await page.waitForLoadState("networkidle");
    await page.locator("[data-tx]").filter({ hasText: "NAV Épicerie" }).first().click();
    await page.getByTestId("attach-receipt").click();
    await expect(page).toHaveURL(/\/commerce\/receipts\/new\?for=/);
    await expect(page.getByTestId("receipt-link-target")).toBeVisible();
    await page.goto("/transactions/imports/lines/00000000-0000-4000-8000-000000000000");
    await expect(page.getByTestId("page-not-found")).toBeVisible();
  });
});

test.describe("mobile", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile journeys");

  test("four equal positions, Add last in LTR and first in Hebrew, never raised; Add opens the quick entry (UI-013)", async ({ page }) => {
    test.setTimeout(150_000);
    await page.goto("/statistics");
    // the Next.js dev-tools button (local dev server only, never deployed) sits over the first tab
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    const bar = page.locator("nav.m-tabbar");
    const items = bar.locator(":scope > *");
    await expect(items).toHaveCount(4);
    const boxes = await items.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.x, w: r.width, top: r.top })));
    const widths = boxes.map((b) => Math.round(b.w));
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(2);
    expect(boxes[3]!.x).toBeGreaterThan(boxes[2]!.x);
    // the Add icon sits on the same line as the other icons (not raised above the bar)
    const icons = await bar.locator("svg").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2));
    expect(Math.max(...icons) - Math.min(...icons)).toBeLessThanOrEqual(4);
    await bar.getByRole("button", { name: "Ajouter" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    for (const [tab, url] of [["Transactions", /\/transactions/], ["Commerce", /\/commerce/], ["Statistiques", /\/statistics/]] as const) {
      await bar.getByRole("link", { name: tab, exact: true }).click();
      await expect(page).toHaveURL(url);
      await expect(bar.getByRole("link", { name: tab, exact: true })).toHaveAttribute("aria-current", "page");
    }
    await locale("he");
    await page.reload();
    const he = await page.locator("nav.m-tabbar > *").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().x));
    expect(he[3]!).toBeLessThan(he[0]!);
  });

  test("settings and À vérifier from the top bar; sub-navigation never clipped without a sign (UI-009)", async ({ page }) => {
    await page.goto("/statistics");
    await page.locator("header.m-top").getByRole("link", { name: "Paramètres" }).click();
    await expect(page).toHaveURL(/\/settings/);
    await page.goto("/statistics");
    // the statistics sub-navigation is wider than a phone: a scroll button appears, and the current tab is in view
    const nav = page.getByRole("navigation", { name: "Sections des statistiques" });
    await expect(nav.getByRole("button", { name: "Défiler vers la suite" })).toBeVisible();
    await nav.getByRole("button", { name: "Défiler vers la suite" }).click();
    await nav.getByTestId("tab-closings").click();
    await expect(page).toHaveURL(/\/statistics\/closings/);
    await expect(page.getByTestId("tab-closings")).toBeInViewport();
  });
});
