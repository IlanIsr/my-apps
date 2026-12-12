/**
 * V1.1 L1 — register and monthly review journeys, on the guarded `e2e` database (synthetic data only), signed in as
 * the Clerk development test user. Each journey asserts the stored rows.
 * - SY1Utrof: a receipt's operation changes its categories from its detail; only the categories move.
 * - zG0aiFZ7: « Sans catégorie » from the statistics opens the register filtered on it, with a removable chip.
 * - 6U0gbsud: grouping and sorting by category never repeat a category group.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Locator, type Page, expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;
const num = (v: unknown) => Number(v);
const today = new Date().toISOString().slice(0, 10);

async function signIn(page: Page) {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
}
async function pick(scope: Page | Locator, page: Page, label: string, option: string) {
  await scope.getByRole("button", { name: new RegExp(`${label}$`) }).first().click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
async function combo(scope: Page | Locator, page: Page, label: string, text: string, option: string) {
  const box = scope.getByRole("combobox", { name: label }).first();
  // typed before hydration, the text would not open the suggestions: retype until they show (as commerce.spec)
  await expect(async () => {
    await box.fill("");
    await box.fill(text);
    await expect(page.getByRole("option", { name: option }).first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await page.getByRole("option", { name: option }).first().click();
  if ((await box.getAttribute("aria-expanded")) === "true") await page.mouse.click(2, 300);
  await expect(box).not.toHaveAttribute("aria-expanded", "true");
}

/** A synthetic hardware store with two products and a card. */
async function seed() {
  let [m] = await sql`select id from fin.merchants where owner_id = ${owner()} and name = 'L1 Quincaillerie'`;
  if (!m) m = (await sql`insert into fin.merchants (owner_id, name, name_key, kind) values (${owner()}, 'L1 Quincaillerie', 'l1 quincaillerie', 'other') returning id`)[0];
  let [st] = await sql`select id from fin.stores where owner_id = ${owner()} and merchant_id = ${m!.id}`;
  if (!st) st = (await sql`insert into fin.stores (owner_id, merchant_id, name, name_key, kind, address) values (${owner()}, ${m!.id}, 'Centre', 'centre', 'physical', '1 rue L1') returning id`)[0];
  let prods = await sql`select id, name from fin.products where owner_id = ${owner()} and name like 'L1 %' order by name`;
  if (prods.length < 2) {
    await sql`insert into fin.products (owner_id, name, name_key, unit) values (${owner()}, 'L1 Vis', 'l1 vis', 'unit'), (${owner()}, 'L1 Peinture', 'l1 peinture', 'unit')`;
    prods = await sql`select id, name from fin.products where owner_id = ${owner()} and name like 'L1 %' order by name`;
  }
  let [card] = await sql`select id from fin.cards where owner_id = ${owner()} and name = 'L1 Visa'`;
  if (!card) {
    const [bank] = await sql`insert into fin.accounts (owner_id, name, type) values (${owner()}, 'L1 Banque', 'bank') returning id`;
    card = (await sql`insert into fin.cards (owner_id, account_id, name, last4) values (${owner()}, ${bank!.id}, 'L1 Visa', '7777') returning id`)[0];
    await sql`insert into fin.card_config_versions (owner_id, card_id, effective_month, debit_type, debit_day) values (${owner()}, ${card!.id}, '2020-01', 'deferred', 10)`;
  }
  return { store: st!.id as string };
}
const catId = async (key: string) => (await sql`select id from fin.categories where owner_id = ${owner()} and default_key = ${key}`)[0]!.id as string;

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test.describe("desktop", () => {
  test.skip(({ isMobile }) => isMobile, "desktop journeys");

  test("SY1Utrof — a receipt's operation: categories change from its detail, nothing else moves", async ({ page }) => {
    const s = await seed();
    await page.goto("/commerce/receipts/new");
    await combo(page, page, "Magasin", "Centre", "L1 Quincaillerie · Centre");
    await pick(page, page, "Moyen de paiement", "L1 Visa ••7777");
    const row = (i: number) => page.getByTestId("receipt-line").nth(i);
    await combo(row(0), page, "Produit", "L1 Vis", "L1 Vis");
    await row(0).locator(".cm-line__f", { hasText: "Quantité" }).getByRole("textbox").fill("1");
    await row(0).locator(".cm-line__f", { hasText: "Prix unitaire" }).getByRole("textbox").fill("12,30");
    await page.getByRole("button", { name: "Ajouter une ligne" }).click();
    await combo(row(1), page, "Produit", "L1 Peinture", "L1 Peinture");
    await row(1).locator(".cm-line__f", { hasText: "Quantité" }).getByRole("textbox").fill("1");
    await row(1).locator(".cm-line__f", { hasText: "Prix unitaire" }).getByRole("textbox").fill("4,00");
    await page.getByRole("button", { name: "Finaliser le ticket" }).click();
    await expect(page.getByRole("heading", { name: /L1 Quincaillerie · Centre/ })).toBeVisible();
    const [r] = await sql`select id, revision from fin.receipts where owner_id = ${owner()} and store_id = ${s.store} order by created_at desc limit 1`;
    const [tx] = await sql`select id, amount, method, card_id, date::text from fin.transactions where owner_id = ${owner()} and receipt_id = ${r!.id}`;
    const items0 = await sql`select id, label, unit_price, quantity_milli, paid, category_id from fin.receipt_items where receipt_id = ${r!.id} order by position`;
    const sett0 = await sql`select id, date::text, amount, status, account_id, via_card_bill_id from fin.transaction_settlements where transaction_id = ${tx!.id} order by id`;
    const obs0 = await sql`select item_id, effective_price from fin.price_observations where receipt_id = ${r!.id} order by item_id`;

    // the operation's detail: « Modifier » explains and opens the categories of the receipt's lines
    await page.goto(`/transactions?open=${tx!.id}`);
    await page.getByTestId("detail-actions").getByRole("button", { name: "Modifier" }).click();
    await expect(page.getByText("Cette opération vient d’un ticket")).toBeVisible();
    const lines = page.getByTestId("receipt-category-line");
    await expect(lines).toHaveCount(2);
    await lines.filter({ hasText: "L1 Vis" }).getByRole("button").click();
    await page.getByRole("option", { name: "Maison & bricolage", exact: true }).click();
    await page.getByRole("button", { name: "Enregistrer les catégories" }).click();
    await expect(page.getByText("Catégories enregistrées")).toBeVisible();

    // only the categories moved
    const items1 = await sql`select id, label, unit_price, quantity_milli, paid, category_id from fin.receipt_items where receipt_id = ${r!.id} order by position`;
    expect(items1.map((i) => [i.id, i.label, num(i.unit_price), num(i.quantity_milli), num(i.paid)])).toEqual(items0.map((i) => [i.id, i.label, num(i.unit_price), num(i.quantity_milli), num(i.paid)]));
    expect(items1.find((i) => i.label === "L1 Vis")!.category_id).toBe(await catId("home"));
    expect(items1.find((i) => i.label === "L1 Peinture")!.category_id).toBe(items0.find((i) => i.label === "L1 Peinture")!.category_id);
    const [tx1] = await sql`select amount, method, card_id, date::text from fin.transactions where id = ${tx!.id}`;
    expect([num(tx1!.amount), tx1!.method, tx1!.card_id, tx1!.date]).toEqual([num(tx!.amount), tx!.method, tx!.card_id, tx!.date]);
    expect(await sql`select id, date::text, amount, status, account_id, via_card_bill_id from fin.transaction_settlements where transaction_id = ${tx!.id} order by id`).toEqual(sett0);
    expect(await sql`select item_id, effective_price from fin.price_observations where receipt_id = ${r!.id} order by item_id`).toEqual(obs0);
    const alloc = await sql`select category_id, amount from fin.transaction_allocations where transaction_id = ${tx!.id}`;
    expect(alloc.reduce((sum, a) => sum + num(a.amount), 0)).toBe(num(tx!.amount));
    const home = await catId("home");
    expect(alloc.find((a) => a.category_id === home)).toBeTruthy();
    const [r1] = await sql`select revision from fin.receipts where id = ${r!.id}`;
    expect(num(r1!.revision)).toBe(num(r!.revision) + 1);
  });

  test("zG0aiFZ7 — « Sans catégorie » from the statistics opens the register filtered on it, with a removable chip", async ({ page }) => {
    const [wallet] = await sql`select id from fin.accounts where owner_id = ${owner()} and type = 'cash' and archived_at is null`;
    const w = wallet ?? (await sql`insert into fin.accounts (owner_id, name, type) values (${owner()}, 'L1 Portefeuille', 'cash') returning id`)[0];
    // an operation without category (as an unclassified import leaves it)
    await sql`insert into fin.transactions (owner_id, kind, date, amount, method, account_id, note) values (${owner()}, 'expense', ${today}, 4321, 'cash', ${w!.id}, 'L1 sans catégorie')`;
    const [t] = await sql`select id from fin.transactions where owner_id = ${owner()} and note = 'L1 sans catégorie' order by created_at desc limit 1`;
    await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, account_id) values (${owner()}, ${t!.id}, ${today}, 4321, 'confirmed', ${w!.id})`;

    await page.goto("/statistics/expenses?period=month&compare=none&perspective=purchase");
    await page.getByRole("link", { name: /Sans catégorie/ }).first().click();
    await expect(page).toHaveURL(/\/transactions\?.*category=none/);
    await expect(page).toHaveURL(/kinds=expense%2Cinstallment%2Crefund%2Cloan_pay%2Cdebt_pay/);
    // the register lists the operation, shown as uncategorised (one operation in this fresh database)
    await expect(page.getByRole("button", { name: /Sans catégorie · Espèces 43,21/ })).toBeVisible();
    const chip = page.locator(".ex-chip--active", { hasText: "Sans catégorie" }).first();
    await expect(chip).toBeVisible();
    await expect(chip.getByRole("button", { name: /Retirer/ })).toBeVisible();
    // every listed operation is uncategorised: the register's contribution equals the statistic's
    await expect(page.getByTestId("register-net-expense")).toContainText("43,21");
  });

  test("6U0gbsud — grouping and sorting by category never repeat a category group", async ({ page }) => {
    const [w] = await sql`select id from fin.accounts where owner_id = ${owner()} and type = 'cash' and archived_at is null`;
    // interleaved dates and categories in the current month
    const cats = [await catId("groceries"), await catId("home"), await catId("health")];
    for (let i = 0; i < 9; i++) {
      const day = `${today.slice(0, 8)}${String(1 + i).padStart(2, "0")}`;
      if (day > today) continue;
      const [t] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, account_id, note) values (${owner()}, 'expense', ${day}, ${1000 + i * 10}, 'cash', ${w!.id}, ${`L1 groupe ${i}`}) returning id`;
      await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount, position) values (${owner()}, ${t!.id}, ${cats[i % 3]!}, ${1000 + i * 10}, 0)`;
      await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, account_id) values (${owner()}, ${t!.id}, ${day}, ${1000 + i * 10}, 'confirmed', ${w!.id})`;
    }
    await page.goto(`/transactions?from=${today.slice(0, 8)}01&to=${today}`);
    const groups = page.locator('[role="group"][aria-label]');
    const labels = async () => (await groups.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))).filter(Boolean) as string[];
    await pick(page, page, "Grouper", "Catégorie");
    await expect.poll(async () => (await labels()).includes("Maison & bricolage")).toBe(true);
    for (const sort of ["Catégorie", "Montant", "Date"]) {
      await pick(page, page, "Trier", sort);
      await page.waitForTimeout(400);
      const l = await labels();
      expect(new Set(l).size).toBe(l.length);
    }
  });
});
