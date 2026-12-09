/**
 * Phase 6 journeys (receipts, products, prices, shopping list) on the real
 * app, signed in as the Clerk development test user, against the guarded
 * `e2e` database (synthetic data only). Each journey asserts the stored rows.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Locator, type Page, expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;
const num = (v: unknown) => Number(v);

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
  // typed before hydration, the text would not open the suggestions: retype until they show
  await expect(async () => {
    await box.fill("");
    await box.fill(text);
    await expect(page.getByRole("option", { name: option }).first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await page.getByRole("option", { name: option }).first().click();
  // close any suggestion list still open (it hides the rest of the form from assistive tech)
  if ((await box.getAttribute("aria-expanded")) === "true") await page.mouse.click(2, 300);
  await expect(box).not.toHaveAttribute("aria-expanded", "true");
}

/** Synthetic commerce references: a merchant with two stores, two products and a card. */
async function seed() {
  let [m] = await sql`select id from fin.merchants where owner_id = ${owner()} and name = 'P6 Marché'`;
  if (!m) m = (await sql`insert into fin.merchants (owner_id, name, name_key, kind) values (${owner()}, 'P6 Marché', 'p6 marche', 'supermarket') returning id`)[0];
  let stores = await sql`select id, name from fin.stores where owner_id = ${owner()} and merchant_id = ${m!.id} order by name`;
  if (!stores.length) {
    await sql`insert into fin.stores (owner_id, merchant_id, name, name_key, kind, address) values (${owner()}, ${m!.id}, 'Centre', 'centre', 'physical', '1 rue P6'), (${owner()}, ${m!.id}, 'Nord', 'nord', 'physical', '2 rue P6')`;
    stores = await sql`select id, name from fin.stores where owner_id = ${owner()} and merchant_id = ${m!.id} order by name`;
  }
  let prods = await sql`select id, name from fin.products where owner_id = ${owner()} and name like 'P6 %' and merged_into_id is null order by name`;
  if (prods.length < 2) {
    await sql`insert into fin.products (owner_id, name, name_key, unit, content_milli, content_unit) values (${owner()}, 'P6 Lait 1 L', 'p6 lait 1 l', 'unit', 1000, 'l'), (${owner()}, 'P6 Pain', 'p6 pain', 'unit', null, null)`;
    prods = await sql`select id, name from fin.products where owner_id = ${owner()} and name like 'P6 %' and merged_into_id is null order by name`;
  }
  let [card] = await sql`select c.id from fin.cards c where c.owner_id = ${owner()} and c.archived_at is null and c.name = 'P6 Visa'`;
  if (!card) {
    const [bank] = await sql`insert into fin.accounts (owner_id, name, type) values (${owner()}, 'P6 Banque', 'bank') returning id`;
    card = (await sql`insert into fin.cards (owner_id, account_id, name, last4) values (${owner()}, ${bank!.id}, 'P6 Visa', '6666') returning id`)[0];
    await sql`insert into fin.card_config_versions (owner_id, card_id, effective_month, debit_type) values (${owner()}, ${card!.id}, '2020-01', 'immediate')`;
  }
  return { merchantId: m!.id as string, centre: stores.find((s) => s.name === "Centre")!.id as string, nord: stores.find((s) => s.name === "Nord")!.id as string, milk: prods.find((p) => p.name === "P6 Lait 1 L")!.id as string };
}

/** Fills the receipt editor's first line. */
async function line(page: Page, i: number, product: string, qty: string, price: string) {
  const row = page.getByTestId("receipt-line").nth(i);
  await combo(row, page, "Produit", product, product);
  await row.locator(".cm-line__f", { hasText: "Quantité" }).getByRole("textbox").fill(qty);
  await row.locator(".cm-line__f", { hasText: "Prix unitaire" }).getByRole("textbox").fill(price);
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test.describe("desktop", () => {
  test.skip(({ isMobile }) => isMobile, "desktop journeys");

  test("a personal receipt: one transaction, categories, prices observed; nothing for a draft", async ({ page }) => {
    const s = await seed();
    await page.goto("/commerce/receipts/new");
    await combo(page, page, "Magasin", "Centre", "P6 Marché · Centre");
    await pick(page, page, "Moyen de paiement", "P6 Visa ••6666");
    await line(page, 0, "P6 Lait 1 L", "2", "6,40");
    await page.getByRole("button", { name: "Finaliser le ticket" }).click();
    await expect(page.getByRole("heading", { name: /P6 Marché · Centre/ })).toBeVisible();
    const [r] = await sql`select id, status, kind from fin.receipts where owner_id = ${owner()} and store_id = ${s.centre} order by created_at desc limit 1`;
    expect([r!.status, r!.kind]).toEqual(["final", "personal"]);
    const tx = await sql`select amount, receipt_kind, funding from fin.transactions where owner_id = ${owner()} and receipt_id = ${r!.id}`;
    expect(tx.map((t) => [num(t.amount), t.receipt_kind, t.funding])).toEqual([[1280, "personal", "personal"]]);
    const obs = await sql`select effective_price from fin.price_observations where owner_id = ${owner()} and receipt_id = ${r!.id}`;
    expect(obs.map((o) => num(o.effective_price))).toEqual([640]);
    // CM-11: the product page sums up my own purchases (personal receipts, twelve months)
    await page.goto(`/commerce/products/${s.milk}`);
    await expect(page.getByTestId("product-mine")).toContainText("Mes achats (12 derniers mois)");
    await expect(page.getByTestId("product-mine")).toContainText(/\d+ achats?/);

    // a draft without store: saved, but no transaction and no price
    await page.goto("/commerce/receipts/new");
    await line(page, 0, "P6 Pain", "1", "9");
    await page.getByRole("button", { name: "Enregistrer le brouillon" }).click();
    await expect(page.getByText("À compléter avant de finaliser")).toBeVisible();
    const [d] = await sql`select id, status from fin.receipts where owner_id = ${owner()} and store_id is null order by created_at desc limit 1`;
    expect(d!.status).toBe("draft");
    expect(await sql`select 1 from fin.transactions where owner_id = ${owner()} and receipt_id = ${d!.id}`).toHaveLength(0);
    expect(await sql`select 1 from fin.price_observations where owner_id = ${owner()} and receipt_id = ${d!.id}`).toHaveLength(0);
  });

  test("an external receipt only adds prices; a printed total that does not match needs an explicit adjustment", async ({ page }) => {
    const s = await seed();
    await page.goto("/commerce/receipts/new");
    await page.getByRole("radio", { name: /Ticket externe/ }).check();
    await combo(page, page, "Magasin", "Nord", "P6 Marché · Nord");
    await line(page, 0, "P6 Lait 1 L", "1", "5,95");
    await page.getByRole("textbox", { name: "Total imprimé sur le ticket" }).fill("6");
    await page.getByRole("button", { name: "Finaliser le ticket" }).click();
    await expect(page.getByText("Le total imprimé ne correspond pas : corrigez ou ajoutez un ajustement.")).toBeVisible();
    await page.getByRole("button", { name: /Ajouter un ajustement de/ }).click();
    await page.getByRole("button", { name: "Finaliser le ticket" }).click();
    await expect(page.getByRole("heading", { name: /P6 Marché · Nord/ })).toBeVisible();
    const [r] = await sql`select id, kind from fin.receipts where owner_id = ${owner()} and store_id = ${s.nord} order by created_at desc limit 1`;
    expect(r!.kind).toBe("external");
    expect(await sql`select 1 from fin.transactions where owner_id = ${owner()} and receipt_id = ${r!.id}`).toHaveLength(0);
    // the adjustment line is never a price; the external price weighs like a personal one
    const obs = await sql`select effective_price, receipt_kind from fin.price_observations where owner_id = ${owner()} and receipt_id = ${r!.id}`;
    expect(obs.map((o) => [num(o.effective_price), o.receipt_kind])).toEqual([[595, "external"]]);
    await page.goto(`/commerce/products/${s.milk}`);
    await expect(page.getByTestId("observation-row")).toHaveCount(2);
    await page.getByRole("radio", { name: "Externes" }).click();
    await expect(page.getByTestId("observation-row")).toHaveCount(1);
  });

  test("changing a personal receipt to external needs an explicit choice; the kept transaction is detached", async ({ page }) => {
    const s = await seed();
    const [r] = await sql`select id from fin.receipts where owner_id = ${owner()} and store_id = ${s.centre} and kind = 'personal' order by created_at desc limit 1`;
    await page.goto(`/commerce/receipts/${r!.id}`);
    await pick(page, page, "Changer le type", "Ticket externe");
    const dlg = page.getByRole("dialog", { name: "Changer le type du ticket" });
    await expect(dlg.getByTestId("convert-dialog")).toBeVisible();
    // nothing is chosen by default: the confirmation stays disabled
    await expect(dlg.getByRole("button", { name: "Changer le type" })).toBeDisabled();
    await dlg.getByRole("radio", { name: /Conserver la transaction/ }).check();
    await dlg.getByRole("button", { name: "Changer le type" }).click();
    await expect(page.getByText("Type du ticket changé")).toBeVisible();
    const [after] = await sql`select kind from fin.receipts where id = ${r!.id}`;
    expect(after!.kind).toBe("external");
    const tx = await sql`select receipt_id from fin.transactions where owner_id = ${owner()} and amount = 1280 and merchant_id = ${s.merchantId}`;
    expect(tx.map((t) => t.receipt_id)).toEqual([null]);
    const audit = await sql`select action from fin.audit_log where owner_id = ${owner()} and entity_id = ${r!.id} and action = 'convert'`;
    expect(audit).toHaveLength(1);
  });

  test("the shopping list prices from every receipt; a product never seen is missing, never 0", async ({ page }) => {
    await seed();
    await sql`delete from fin.shopping_items where owner_id = ${owner()}`;
    await page.goto("/commerce/shopping");
    await combo(page, page, "Ajouter", "P6 Lait", "P6 Lait 1 L");
    await expect(page.getByTestId("shopping-item").filter({ hasText: "P6 Lait 1 L" })).toBeVisible();
    await combo(page, page, "Ajouter", "P6 Pain", "P6 Pain");
    await expect(page.getByTestId("shopping-item")).toHaveCount(2);
    const plan = page.getByTestId("shopping-plan");
    await expect(plan.getByText("Panier incomplet")).toBeVisible();
    await expect(plan.getByText(/1 \/ 2 articles avec un prix/)).toBeVisible();
    await expect(page.getByTestId("shopping-item").filter({ hasText: "P6 Pain" }).getByText("jamais vu dans ces magasins")).toBeVisible();
    const items = await sql`select quantity_milli from fin.shopping_items where owner_id = ${owner()}`;
    expect(items.map((i) => num(i.quantity_milli))).toEqual([1000, 1000]);
    // CM-30: a list item opens its product
    await page.getByTestId("shopping-item").filter({ hasText: "P6 Lait 1 L" }).getByRole("link", { name: /Voir le produit/ }).click();
    await expect(page).toHaveURL(/\/commerce\/products\/[0-9a-f-]{36}/);
    await expect(page.getByTestId("product-mine")).toBeVisible();
  });

  test("duplicates: the merge is previewed and confirmed; history follows the kept product", async ({ page }) => {
    const s = await seed();
    let [twin] = await sql`select id from fin.products where owner_id = ${owner()} and name = 'P6 Lait 1L'`;
    if (!twin) twin = (await sql`insert into fin.products (owner_id, name, name_key, unit, content_milli, content_unit) values (${owner()}, 'P6 Lait 1L', 'p6 lait 1l', 'unit', 1000, 'l') returning id`)[0];
    await page.goto("/commerce/products?view=duplicates");
    const row = page.getByTestId("duplicate-row").filter({ hasText: "P6 Lait 1L" });
    await row.getByRole("button", { name: "Fusionner…" }).click();
    const dlg = page.getByRole("dialog", { name: "Fusionner les produits" });
    await expect(dlg.getByText(/passent sur le produit gardé/)).toBeVisible();
    await dlg.getByRole("button", { name: "Fusionner" }).click();
    await expect(page.getByText("Produits fusionnés")).toBeVisible();
    const merged = await sql`select merged_into_id from fin.products where id = ${twin!.id}`;
    expect([s.milk, twin!.id]).toContain(merged[0]!.merged_into_id ?? twin!.id);
    expect(merged[0]!.merged_into_id).not.toBeNull();
  });
});

test.describe("mobile", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile journeys");

  test("the Commerce tabs and the shopping list work on a phone", async ({ page }) => {
    await seed();
    await page.goto("/commerce/shopping");
    await expect(page.getByRole("link", { name: "Liste de courses" })).toBeVisible();
    await expect(page.getByTestId("shopping-plan")).toBeVisible();
    await page.getByRole("link", { name: "Commerçants" }).click();
    await expect(page.getByText("P6 Marché")).toBeVisible();
  });
});
