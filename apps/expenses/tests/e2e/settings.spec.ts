/**
 * Settings journeys (Phase 2) on the real app, signed in as the Clerk
 * development test user, against the guarded `e2e` database. Each journey
 * asserts the stored data, not only what the screen shows.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Page, expect, test } from "@playwright/test";

import { e2eEnv, signInTicket } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;

async function signIn(page: Page) {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "ticket", ticket: await signInTicket(owner()) } });
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test("général: privacy level is saved and rendered by the server (no flash)", async ({ page }) => {
  await page.goto("/settings/general");
  await expect(page.getByRole("heading", { name: "Préférences générales" })).toBeVisible();
  await page.getByRole("button", { name: "Confidentialité des montants" }).click();
  await page.getByRole("menuitemradio", { name: "Masquer les montants" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-privacy", "on");
  await expect
    .poll(async () => (await sql`select prefs->'privacy'->>'level' as l from fin.user_preferences where owner_id = ${owner()}`)[0]?.l)
    .toBe("standard");
  // the server renders the saved level on the next load
  const response = await page.request.get("/settings/general");
  expect(await response.text()).toContain('data-privacy="on"');
  await page.getByRole("button", { name: "Confidentialité des montants" }).click();
  await page.getByRole("menuitemradio", { name: "Montants visibles" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-privacy", "off");
});

test("général: language switch to English is saved and applied (then back)", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop journey");
  await page.goto("/settings/general");
  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("heading", { name: "General preferences" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  expect((await sql`select prefs->>'locale' as l from fin.user_preferences where owner_id = ${owner()}`)[0]?.l).toBe("en");
  await page.getByRole("button", { name: "עברית" }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.getByRole("button", { name: "Français" }).click();
  await page.getByRole("button", { name: "שמירה" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
});

test("catégories: defaults are seeded; a new sub-category is stored under its parent", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop journey");
  await page.goto("/settings/categories");
  await expect(page.getByText("Supermarché")).toBeVisible();
  await page.getByRole("button", { name: "Ajouter une catégorie" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nom").fill("Boulangerie");
  await dialog.getByRole("button", { name: "Catégorie parente" }).click();
  await page.getByRole("option", { name: "Supermarché" }).click();
  await dialog.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Boulangerie")).toBeVisible();
  const rows = await sql`
    select c.name, p.default_key as parent from fin.categories c join fin.categories p on p.id = c.parent_id
    where c.owner_id = ${owner()} and c.name = 'Boulangerie'`;
  expect(rows).toEqual([{ name: "Boulangerie", parent: "groceries" }]);
});

test("commerçants: merchant, Hebrew alias and store are stored", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop journey");
  await page.goto("/settings/merchants");
  await page.getByLabel("Nouveau commerçant").fill("Rami Levy");
  await page.getByRole("button", { name: "Ajouter", exact: true }).first().click();
  await page.getByText("Rami Levy").first().click();
  await page.getByRole("textbox", { name: "Nouvel alias" }).fill("רמי לוי");
  await page.getByRole("button", { name: "Ajouter", exact: true }).nth(1).click();
  await expect(page.getByText("רמי לוי")).toBeVisible();
  await page.getByRole("textbox", { name: "Nouveau magasin" }).fill("Talpiot");
  await page.getByRole("button", { name: "Ajouter", exact: true }).nth(2).click();
  await expect(page.getByText("Talpiot")).toBeVisible();
  const rows = await sql`
    select m.name, a.alias, s.name as store from fin.merchants m
    join fin.merchant_aliases a on a.merchant_id = m.id join fin.stores s on s.merchant_id = m.id
    where m.owner_id = ${owner()}`;
  expect(rows).toEqual([{ name: "Rami Levy", alias: "רמי לוי", store: "Talpiot" }]);
});

test("comptes: account and deferred card with its debit configuration", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop journey");
  await page.goto("/settings/accounts");
  await page.getByLabel("Nom du compte").fill("Banque Leumi");
  await page.getByRole("button", { name: "Ajouter", exact: true }).click();
  await page.getByRole("button", { name: "Ajouter une carte" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nom de la carte").fill("Visa");
  await dialog.getByLabel("4 derniers chiffres").fill("4821");
  await dialog.getByRole("button", { name: "Débit différé" }).click();
  await dialog.getByLabel("Jour du débit").fill("2");
  await dialog.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Débit différé le 2")).toBeVisible();
  const rows = await sql`
    select c.last4, v.debit_type, v.debit_day from fin.cards c join fin.card_config_versions v on v.card_id = c.id
    where c.owner_id = ${owner()}`;
  expect(rows).toEqual([{ last4: "4821", debit_type: "deferred", debit_day: 2 }]);
});

test("mobile: settings are reachable and the bottom tab bar is shown", async ({ page, isMobile }) => {
  test.skip(!isMobile, "mobile only");
  await page.goto("/settings/general");
  await expect(page.getByRole("heading", { name: "Préférences générales" })).toBeVisible();
  await expect(page.locator(".ex-tabbar")).toBeVisible();
});
