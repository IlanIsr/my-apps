/**
 * V1.1 L1 — saved register views (ttZLIJ1Y), on the guarded `e2e` database (synthetic data only), signed in as the
 * Clerk development test user.
 * - The independent reviewer's sequence: filters « Sans catégorie » + « Supermarché », saved with all dates, the chip
 *   removed, the view reopened from « Vues » → the same results as by hand, pagination to the end.
 * - A category-only view with fixed dates; switching between views and manual filters; reopened from Settings and
 *   after a reload.
 * - Out-of-order responses: a slow earlier view never replaces the later one.
 * - A failed request: the register's error state, no stale count, « Réessayer » runs the current query.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Locator, type Page, type Route, expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;
/**
 * A past month no other journey writes to: counts inside it are exact. (Past, so the seeded lines sort below every
 * other journey's recent lines; deleted after this file.)
 */
const MONTH = "2019-03";
const SEEDED = 170;
/** i % 3: 0 « Supermarché », 1 without category, 2 « Restaurants » (the reviewer's mixed view spans two pages). */
const GROCERIES_IN_MONTH = 57;
const NONE_IN_MONTH = 57;
const MIXED = GROCERIES_IN_MONTH + NONE_IN_MONTH;
/** The reviewer's view over all dates: this file's lines plus whatever earlier journeys left (measured by hand first). */
let mixedTotal = MIXED;

async function signIn(page: Page) {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
}
async function pick(scope: Page | Locator, page: Page, label: string, option: string) {
  await scope.getByRole("button", { name: new RegExp(`${label}$`) }).first().click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** 170 cash expenses in a quiet month: « Supermarché », without category, « Restaurants », in turn. */
async function seed(page: Page) {
  // the first visit creates the default categories of this fresh database
  await page.goto("/transactions");
  const n = Number((await sql`select count(*)::int n from fin.transactions where owner_id = ${owner()} and note like 'L1 vue %'`)[0]!.n);
  if (n >= SEEDED) return;
  let [w] = await sql`select id from fin.accounts where owner_id = ${owner()} and name = 'E2E L1 Vues'`;
  if (!w) w = (await sql`insert into fin.accounts (owner_id, name, type) values (${owner()}, 'E2E L1 Vues', 'cash') returning id`)[0];
  const [g] = await sql`select id from fin.categories where owner_id = ${owner()} and default_key = 'groceries'`;
  const [r] = await sql`select id from fin.categories where owner_id = ${owner()} and default_key = 'restaurant'`;
  for (let i = 0; i < SEEDED; i++) {
    const day = `${MONTH}-${String(1 + (i % 28)).padStart(2, "0")}`;
    const amount = 1_000 + i;
    const [t] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, account_id, note) values (${owner()}, 'expense', ${day}, ${amount}, 'cash', ${w!.id}, ${`L1 vue ${i}`}) returning id`;
    await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, account_id) values (${owner()}, ${t!.id}, ${day}, ${amount}, 'confirmed', ${w!.id})`;
    const c = i % 3 === 0 ? g!.id : i % 3 === 2 ? r!.id : null;
    if (c) await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount, position) values (${owner()}, ${t!.id}, ${c}, ${amount}, 0)`;
  }
}

const footer = (page: Page) => page.getByTestId("register-footer");
const errorTitle = (page: Page) => page.locator(".ex-empty__title", { hasText: "Le registre n’a pas pu être chargé" });
const chip = (page: Page, text: string) => page.locator(".ex-chip--active", { hasText: text }).first();
async function settled(page: Page) {
  await expect(page.locator(".tx-list")).toHaveAttribute("aria-busy", "false");
}
async function totalOf(page: Page) {
  await settled(page);
  const m = /sur (\d+)/.exec((await footer(page).innerText()) ?? "");
  return Number(m?.[1]);
}
async function filters(page: Page) {
  if (!(await page.locator(".tx-fpanel").isVisible())) await page.getByRole("button", { name: /^Filtres/ }).click();
  return page.locator(".tx-fpanel");
}
async function tick(page: Page, label: string) {
  await (await filters(page)).getByText(label, { exact: true }).click();
}
async function saveView(page: Page, name: string, range?: string) {
  await page.getByRole("button", { name: "Vues" }).click();
  await page.getByRole("menuitem", { name: "Enregistrer la vue actuelle…" }).click();
  const dialog = page.getByRole("dialog", { name: /Enregistrer la vue/ });
  await dialog.getByLabel("Nom de la vue").fill(name);
  if (range) await pick(dialog, page, "Période", range);
  await dialog.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await sql`select count(*)::int n from fin.saved_views where owner_id = ${owner()} and name = ${name}`)[0]!.n).toBe(1);
}
async function openView(page: Page, name: string) {
  await page.getByRole("button", { name: "Vues" }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
/** Server actions are POSTs carrying a `next-action` header. */
const isAction = (route: Route) => route.request().method() === "POST" && !!route.request().headers()["next-action"];

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

// the journeys after this file see the register as it was: this file's lines, views and account are removed
test.afterAll(async () => {
  await sql`delete from fin.saved_views where owner_id = ${owner()} and name like 'L1 QA%'`;
  const ids = (await sql`select id from fin.transactions where owner_id = ${owner()} and note like 'L1 vue %'`).map((r) => r.id as string);
  if (ids.length) {
    await sql`delete from fin.transaction_allocations where transaction_id = any(${ids})`;
    await sql`delete from fin.transaction_settlements where transaction_id = any(${ids})`;
    await sql`delete from fin.transactions where id = any(${ids})`;
  }
  await sql`delete from fin.accounts where owner_id = ${owner()} and name = 'E2E L1 Vues' and not exists (select 1 from fin.transactions t where t.account_id = fin.accounts.id)`;
});

test.describe("desktop", () => {
  test.skip(({ isMobile }) => isMobile, "desktop journeys");

  test("the reviewer's sequence: save « Sans catégorie » + « Supermarché » (all dates), remove the chip, reopen → same results, every page", async ({ page }) => {
    await seed(page);
    await sql`delete from fin.saved_views where owner_id = ${owner()} and name like 'L1 QA%'`;
    await page.goto("/transactions");
    await settled(page);
    await tick(page, "Sans catégorie");
    await tick(page, "Supermarché");
    await expect(chip(page, "Sans catégorie, Supermarché")).toBeVisible();
    const manual = await totalOf(page);
    expect(manual).toBeGreaterThanOrEqual(MIXED);
    mixedTotal = manual;
    const manualText = (await footer(page).textContent())!;

    await saveView(page, "L1 QA mixte");
    const [row] = await sql`select config from fin.saved_views where owner_id = ${owner()} and name = 'L1 QA mixte'`;
    expect(row!.config).toMatchObject({ v: 1, range: "all", filters: { from: null, to: null } });
    expect((row!.config as { filters: { categoryIds: string[] } }).filters.categoryIds).toContain("none");

    // the category chip removed: the register shows every category
    await chip(page, "Sans catégorie, Supermarché").getByRole("button", { name: /Retirer/ }).click();
    await expect(chip(page, "Sans catégorie, Supermarché")).toBeHidden();
    expect(await totalOf(page)).toBeGreaterThan(manual);

    // reopened from the register's « Vues » menu: chips back, results loaded, the same count as by hand
    await openView(page, "L1 QA mixte");
    await expect(chip(page, "Sans catégorie, Supermarché")).toBeVisible();
    await settled(page);
    await expect(errorTitle(page)).toBeHidden();
    await expect(footer(page)).toHaveText(manualText);

    // pagination to the end: 100 → all
    await expect(footer(page)).toContainText(`100 opérations affichées sur ${manual}`);
    while (await page.getByRole("button", { name: "Afficher plus" }).isVisible()) {
      await page.getByRole("button", { name: "Afficher plus" }).click();
      await settled(page);
    }
    await expect(footer(page)).toContainText(`${manual} opérations affichées sur ${manual}`);
    await expect(errorTitle(page)).toBeHidden();
  });

  test("a category-only view with fixed dates; switching between views and manual filters; from Settings and after a reload", async ({ page }) => {
    await seed(page);
    await page.goto("/transactions");
    await settled(page);
    const panel = await filters(page);
    await panel.getByRole("textbox", { name: "Dates (achat) ≥" }).fill(`${MONTH}-01`);
    await panel.getByRole("textbox", { name: "Dates (achat) ≤" }).fill(`${MONTH}-31`);
    await tick(page, "Supermarché");
    await expect(footer(page)).toContainText(`sur ${GROCERIES_IN_MONTH}`);
    await saveView(page, "L1 QA fixe", "Plage fixe (dates des filtres)");
    await page.getByRole("button", { name: "Réinitialiser" }).click();
    await settled(page);
    expect(await totalOf(page)).not.toBe(GROCERIES_IN_MONTH);

    for (let round = 0; round < 3; round++) {
      await openView(page, "L1 QA fixe");
      await expect(chip(page, `${MONTH}-01 → ${MONTH}-31`)).toBeVisible();
      await expect(chip(page, "Supermarché")).toBeVisible();
      await expect(footer(page)).toContainText(`${GROCERIES_IN_MONTH} opérations affichées sur ${GROCERIES_IN_MONTH}`);
      await openView(page, "L1 QA mixte");
      await expect(chip(page, "Sans catégorie, Supermarché")).toBeVisible();
      await expect(chip(page, `${MONTH}-01 → ${MONTH}-31`)).toBeHidden();
      expect(await totalOf(page)).toBe(mixedTotal);
      // a manual change in between: back to the fixed view's filters by hand
      await page.getByRole("button", { name: "Réinitialiser" }).click();
      const p = await filters(page);
      await p.getByRole("textbox", { name: "Dates (achat) ≥" }).fill(`${MONTH}-01`);
      await p.getByRole("textbox", { name: "Dates (achat) ≤" }).fill(`${MONTH}-31`);
      await tick(page, "Sans catégorie");
      await expect(footer(page)).toContainText(`sur ${NONE_IN_MONTH}`);
    }
    await expect(errorTitle(page)).toBeHidden();

    // grouping and sorting are part of the view: by debit date, by category, amount ↑
    await page.getByRole("button", { name: "Réinitialiser" }).click();
    await page.getByRole("radio", { name: "Date de débit" }).click();
    await pick(page, page, "Grouper", "Catégorie");
    await pick(page, page, "Trier", "Montant");
    const p2 = await filters(page);
    await p2.getByRole("textbox", { name: "Dates (achat) ≥" }).fill(`${MONTH}-01`);
    await p2.getByRole("textbox", { name: "Dates (achat) ≤" }).fill(`${MONTH}-31`);
    await expect(footer(page)).toContainText(`sur ${SEEDED}`);
    await saveView(page, "L1 QA débit", "Plage fixe (dates des filtres)");
    const [d] = await sql`select config from fin.saved_views where owner_id = ${owner()} and name = 'L1 QA débit'`;
    expect(d!.config).toMatchObject({ perspective: "settlement", group: "category", sort: "amount_desc" });
    await openView(page, "L1 QA fixe");
    await expect(footer(page)).toContainText(`sur ${GROCERIES_IN_MONTH}`);
    await openView(page, "L1 QA débit");
    await expect(page.getByRole("radio", { name: "Date de débit" })).toBeChecked();
    await expect(footer(page)).toContainText(`100 opérations affichées sur ${SEEDED}`);
    // grouped by category: one group per category, « Sans catégorie » last (on the second page)
    const group = (name: string) => page.locator(`[role="group"][aria-label="${name}"]`);
    await expect(group("Restaurant")).toHaveCount(1);
    await expect(group("Sans catégorie")).toHaveCount(0);
    await page.getByRole("button", { name: "Afficher plus" }).click();
    await expect(footer(page)).toContainText(`${SEEDED} opérations affichées sur ${SEEDED}`);
    for (const name of ["Restaurant", "Supermarché", "Sans catégorie"]) await expect(group(name)).toHaveCount(1);
    const labels = await page.locator('[role="group"][aria-label]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    expect(labels).toHaveLength(3);
    expect(labels.at(-1)).toBe("Sans catégorie");

    // Settings › Vues › Ouvrir, then a reload: the same state and results
    await page.goto("/settings/views");
    await page.locator("[data-view]").filter({ hasText: "L1 QA fixe" }).getByRole("link", { name: "Ouvrir" }).click();
    await expect(page).toHaveURL(/\/transactions\?view=/);
    await expect(footer(page)).toContainText(`${GROCERIES_IN_MONTH} opérations affichées sur ${GROCERIES_IN_MONTH}`);
    await page.reload();
    await expect(chip(page, "Supermarché")).toBeVisible();
    await expect(footer(page)).toContainText(`${GROCERIES_IN_MONTH} opérations affichées sur ${GROCERIES_IN_MONTH}`);
    // the views persist and still open from the menu after the reload
    await openView(page, "L1 QA mixte");
    expect(await totalOf(page)).toBe(mixedTotal);
    await expect(errorTitle(page)).toBeHidden();
  });

  test("out-of-order responses: a slow earlier view never replaces the later one", async ({ page }) => {
    await seed(page);
    await page.goto("/transactions");
    await settled(page);
    let delay = 0;
    await page.route("**/transactions**", async (route) => {
      if (isAction(route) && delay > 0) {
        const ms = delay;
        delay = 0;
        await new Promise((r) => setTimeout(r, ms));
      }
      await route.continue();
    });
    // the mixed view's response is held 3 s; the fixed view, opened just after, answers first
    delay = 3_000;
    await openView(page, "L1 QA mixte");
    await openView(page, "L1 QA fixe");
    await expect(footer(page)).toContainText(`${GROCERIES_IN_MONTH} opérations affichées sur ${GROCERIES_IN_MONTH}`);
    // the late answer arrives and is discarded: the fixed view stays, with its own chips and count
    await page.waitForTimeout(3_500);
    await settled(page);
    await expect(chip(page, `${MONTH}-01 → ${MONTH}-31`)).toBeVisible();
    await expect(footer(page)).toContainText(`${GROCERIES_IN_MONTH} opérations affichées sur ${GROCERIES_IN_MONTH}`);

    // a manual filter change while a view's answer is held: the manual filters win
    delay = 3_000;
    await openView(page, "L1 QA mixte");
    await page.getByRole("button", { name: "Réinitialiser" }).click();
    const p = await filters(page);
    await p.getByRole("textbox", { name: "Dates (achat) ≥" }).fill(`${MONTH}-01`);
    await p.getByRole("textbox", { name: "Dates (achat) ≤" }).fill(`${MONTH}-31`);
    await page.waitForTimeout(3_500);
    await settled(page);
    await expect(chip(page, "Sans catégorie, Supermarché")).toBeHidden();
    await expect(footer(page)).toContainText(`sur ${SEEDED}`);
  });

  test("a failed request: the register's error state without a stale count; « Réessayer » runs the current query", async ({ page }) => {
    await seed(page);
    await page.goto("/transactions");
    await settled(page);
    let fail = true;
    await page.route("**/transactions**", async (route) => {
      if (isAction(route) && fail) {
        fail = false;
        return route.fulfill({ status: 500, body: "" });
      }
      await route.continue();
    });
    await openView(page, "L1 QA fixe");
    await expect(errorTitle(page)).toBeVisible();
    await expect(footer(page)).toBeHidden();
    await expect(page.getByRole("button", { name: "Afficher plus" })).toBeHidden();
    // the chips are the failed query's; retry runs exactly it
    await expect(chip(page, "Supermarché")).toBeVisible();
    await page.getByRole("button", { name: "Réessayer" }).click();
    await expect(errorTitle(page)).toBeHidden();
    await expect(footer(page)).toContainText(`${GROCERIES_IN_MONTH} opérations affichées sur ${GROCERIES_IN_MONTH}`);
  });
});
