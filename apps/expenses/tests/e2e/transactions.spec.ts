/**
 * Transactions journeys (Phase 3) on the real app, signed in as the Clerk
 * development test user, against the guarded `e2e` database (synthetic
 * data only). Each journey asserts the stored rows.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Locator, type Page, expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;

async function signIn(page: Page) {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
}

/** A bank account with a deferred card (debit day 10) for these journeys, created once. */
async function seedCard(): Promise<{ card: string; bank: string }> {
  const o = owner();
  let [bank] = await sql`select id from fin.accounts where owner_id = ${o} and name = 'E2E Banque'`;
  bank ??= (await sql`insert into fin.accounts (owner_id, name, type) values (${o}, 'E2E Banque', 'bank') returning id`)[0];
  let [card] = await sql`select id from fin.cards where owner_id = ${o} and name = 'E2E Visa'`;
  if (!card) {
    card = (await sql`insert into fin.cards (owner_id, account_id, name, last4) values (${o}, ${bank!.id}, 'E2E Visa', '1111') returning id`)[0];
    await sql`insert into fin.card_config_versions (owner_id, card_id, effective_month, debit_type, debit_day) values (${o}, ${card!.id}, '2020-01', 'deferred', 10)`;
  }
  const [wallet] = await sql`select id from fin.accounts where owner_id = ${o} and type = 'cash' and archived_at is null`;
  if (!wallet) await sql`insert into fin.accounts (owner_id, name, type) values (${o}, 'E2E Portefeuille', 'cash')`;
  return { card: card!.id as string, bank: bank!.id as string };
}

const dialog = (page: Page) => page.getByRole("dialog", { name: /opération/ });
async function pick(scope: Page | Locator, page: Page, label: string, option: string) {
  await scope.getByRole("button", { name: new RegExp(`${label}$`) }).first().click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
async function openAdd(page: Page) {
  await page.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(dialog(page).getByText("Ce que cette opération change")).toBeVisible();
}
/** The latest transaction (bigint columns read back as numbers). */
const latest = async (extra = "") => {
  const row = (await sql.query(`select * from fin.transactions where owner_id = $1 ${extra} order by created_at desc limit 1`, [owner()]))[0] as Record<string, unknown>;
  return Object.fromEntries(Object.entries(row ?? {}).map(([k, v]) => [k, typeof v === "string" && /^-?\d+$/.test(v) && k !== "id" ? Number(v) : v]));
};

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test.describe("desktop", () => {
  test.skip(({ isMobile }) => isMobile, "desktop journeys");

  test("quick add from the n shortcut: a cash expense is rounded to 10 agorot and shown in the register", async ({ page }) => {
    await seedCard();
    await page.goto("/transactions");
    await page.locator("main").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("n");
    await expect(dialog(page).getByText("Ce que cette opération change")).toBeVisible();
    await dialog(page).getByLabel("Montant", { exact: true }).fill("12,34");
    await pick(dialog(page), page, "Catégorie", "Supermarché");
    await dialog(page).getByRole("radio", { name: /Espèces/ }).click();
    await expect(dialog(page).getByText(/arrondi à 0,10/)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect(dialog(page)).toBeHidden();
    const t = await latest();
    expect(t).toMatchObject({ kind: "expense", amount: 1230, cash_rounding: -4, method: "cash" });
    await expect(page.locator(`[data-tx="${t.id}"]`)).toBeVisible();
  });

  test("card purchase debited next month; litres; split; validation errors shown", async ({ page }) => {
    await seedCard();
    await page.goto("/transactions");
    await openAdd(page);
    const d = dialog(page);
    await d.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect(d.getByText("Indiquez un montant")).toBeVisible();
    await d.getByRole("button", { name: "Litres" }).click();
    await d.getByLabel("Quantité (L)").fill("32,4");
    await d.getByLabel("Prix par litre").fill("7,05");
    await pick(d, page, "Catégorie", "Carburant");
    await d.getByRole("radio", { name: /E2E Visa/ }).click();
    await d.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect(d).toBeHidden();
    const fuel = await latest();
    expect(fuel).toMatchObject({ amount: 22842, liters_milli: 32400, price_per_liter: 705, method: "card" });
    const [s] = await sql`select status, date::text from fin.transaction_settlements where transaction_id = ${fuel.id}`;
    expect(s!.status).toBe("expected");
    expect(String(s!.date).endsWith("-10")).toBe(true);

    await openAdd(page);
    await d.getByLabel("Montant", { exact: true }).fill("100");
    await d.getByRole("button", { name: /^Ventiler/ }).click();
    const lines = d.locator(".en-line");
    await lines.nth(0).getByRole("button", { name: /Catégorie$/ }).click();
    await page.getByRole("option", { name: "Supermarché", exact: true }).click();
    await lines.nth(0).getByLabel("Montant").fill("60");
    await lines.nth(1).getByRole("button", { name: /Catégorie$/ }).click();
    await page.getByRole("option", { name: "Maison & bricolage", exact: true }).click();
    await lines.nth(1).getByLabel("Montant").fill("40");
    await d.getByRole("radio", { name: /E2E Visa/ }).click();
    await d.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect(d).toBeHidden();
    const split = await latest();
    expect((await sql`select amount::int as amount from fin.transaction_allocations where transaction_id = ${split.id} order by position`).map((r) => r.amount)).toEqual([6000, 4000]);
  });

  test("instalment purchase: one expense, six expected debits, fees apart; the debit-date perspective shows the debits", async ({ page }) => {
    await seedCard();
    await page.goto("/transactions");
    await openAdd(page);
    const d = dialog(page);
    await d.getByLabel("Autre…", { exact: true }).click();
    await page.getByRole("menuitemradio", { name: /Achat en plusieurs fois/ }).click();
    await d.getByLabel("Montant total").fill("3600");
    await pick(d, page, "Catégorie", "Électronique");
    await d.getByLabel("Nombre d’échéances").fill("6");
    await pick(d, page, "Carte", "E2E Visa ••1111");
    await d.getByLabel("Intérêts et frais de financement").fill("45");
    await expect(d.locator(".en-sched > span")).toHaveCount(6);
    await d.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect(d).toBeHidden();
    const p = await latest("and amount = 360000");
    expect(p).toMatchObject({ kind: "expense", schedule_complete: true, commitment_type: "installment" });
    expect((await sql`select count(*)::int n from fin.transaction_settlements where transaction_id = ${p.id}`)[0]!.n).toBe(6);
    // the financing fees: one separate expense created with the purchase (other specs may hold older 45.00 purchases)
    expect((await sql`select count(*)::int n from fin.transactions where owner_id = ${owner()} and amount = 4500 and created_at >= ${p.created_at as Date}`)[0]!.n).toBe(1);
    await page.getByRole("radio", { name: "Date de débit" }).click();
    await expect(page.locator(`[data-tx="${p.id}"]`)).toHaveCount(6);
  });

  test("register: entries behind their toggle; filters as chips; detail panel edit, refund and delete", async ({ page }) => {
    const { bank } = await seedCard();
    await sql`insert into fin.transactions (owner_id, kind, date, amount, account_id) values (${owner()}, 'income', current_date, 100000, ${bank})`;
    await page.goto("/transactions");
    const income = await latest("and kind = 'income'");
    await expect(page.locator(`[data-tx="${income.id}"]`)).toHaveCount(0);
    await page.getByText("Afficher les entrées").click();
    await expect(page.locator(`[data-tx="${income.id}"]`)).toBeVisible();
    await page.getByText("Afficher les entrées").click();

    await page.getByRole("button", { name: /^Filtres/ }).click();
    await page.locator(".tx-fpanel").getByText("Carburant", { exact: true }).click();
    await expect(page.locator(".ex-chip--active", { hasText: "Carburant" })).toBeVisible();
    const fuel = await latest("and liters_milli is not null");
    await expect(page.locator("[data-tx]")).toHaveCount(1);
    await page.getByRole("button", { name: "Réinitialiser" }).first().click();

    // detail → edit the amount
    await page.locator(`[data-tx="${fuel.id}"]`).click();
    await expect(page.getByText("Montants et dates")).toBeVisible();
    await page.getByRole("button", { name: "Rembourser" }).click();
    const d = dialog(page);
    await d.getByLabel("Montant", { exact: true }).fill("20");
    await d.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect(d).toBeHidden();
    const refund = await latest("and kind = 'refund'");
    expect((await sql`select to_id from fin.transaction_links where from_id = ${refund.id}`)[0]!.to_id).toBe(fuel.id);

    const cash = await latest("and cash_rounding <> 0");
    await page.locator(`[data-tx="${cash.id}"]`).click();
    await page.getByRole("button", { name: "Modifier", exact: true }).click();
    await dialog(page).getByLabel("Montant", { exact: true }).fill("15");
    await dialog(page).getByRole("button", { name: "Enregistrer", exact: true }).click();
    await expect.poll(async () => (await sql`select amount::int as amount from fin.transactions where id = ${cash.id}`)[0]!.amount).toBe(1500);

    await page.locator(`[data-tx="${cash.id}"]`).click();
    await page.getByRole("button", { name: "Supprimer", exact: true }).click();
    await page.getByRole("dialog", { name: /^Supprimer/ }).getByRole("button", { name: "Supprimer", exact: true }).click();
    await expect.poll(async () => (await sql`select count(*)::int n from fin.transactions where id = ${cash.id}`)[0]!.n).toBe(0);
  });

  test("bulk: select, preview the impact, change the category; a split is skipped with its reason", async ({ page }) => {
    const o = owner();
    const cat = async (key: string) => (await sql`select id from fin.categories where owner_id = ${o} and default_key = ${key}`)[0]?.id as string | undefined;
    await page.goto("/transactions"); // seeds the default categories
    const g = (await cat("groceries"))!;
    const h = (await cat("home"))!;
    for (const amount of [1000, 2000]) {
      await sql`with t as (insert into fin.transactions (owner_id, kind, date, amount) values (${o}, 'expense', current_date, ${amount}) returning id)
        insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) select ${o}, id, ${g}::uuid, ${amount} from t`;
    }
    await sql`with t as (insert into fin.transactions (owner_id, kind, date, amount) values (${o}, 'expense', current_date, 3000) returning id)
      insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount, position)
      select ${o}, id, ${g}::uuid, 1000, 0 from t union all select ${o}, id, ${h}::uuid, 2000, 1 from t`;
    await page.reload();
    const rows = page.locator("[data-tx]");
    await expect(rows.first()).toBeVisible();
    const n = await rows.count();
    for (let i = 0; i < n; i++) {
      await rows.nth(i).getByRole("checkbox").focus();
      await page.keyboard.press("Space");
    }
    await expect(page.getByText(n > 1 ? `${n} sélectionnées` : `${n} sélectionnée`, { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Changer la catégorie" }).click();
    const d = dialog(page);
    await d.getByRole("button", { name: /Nouvelle valeur$/ }).click();
    await page.getByRole("option", { name: "Loisirs", exact: true }).click();
    await expect(d.getByText("Aperçu de l’impact")).toBeVisible();
    await expect(d.getByText(/ventilées sur plusieurs catégories/)).toBeVisible();
    await d.getByRole("button", { name: "Changer la catégorie" }).click();
    await expect(d).toBeHidden();
    const leisure = (await sql`select id from fin.categories where owner_id = ${owner()} and default_key = 'leisure'`)[0]!.id;
    expect((await sql`select count(*)::int n from fin.transaction_allocations where owner_id = ${owner()} and category_id = ${leisure}`)[0]!.n).toBeGreaterThan(0);
  });

  test("favourites: saved from quick add, used later as a prefilled form; saved views", async ({ page }) => {
    await seedCard();
    await page.goto("/transactions");
    await openAdd(page);
    const d = dialog(page);
    await d.getByLabel("Montant", { exact: true }).fill("18");
    await pick(d, page, "Catégorie", "Restaurant");
    await d.getByText("Enregistrer comme favori").click();
    await d.getByLabel("Nom du favori").fill("Café du matin");
    await d.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect(d).toBeHidden();
    const [fav] = await sql`select template from fin.favorites where owner_id = ${owner()} and name = 'Café du matin'`;
    expect(fav!.template).toMatchObject({ kind: "expense", amount: null });

    await page.goto("/settings/favorites");
    await page.locator("[data-favorite]").filter({ hasText: "Café du matin" }).getByRole("button", { name: "Utiliser" }).click();
    await expect(dialog(page).getByText(/Pré-rempli depuis « Café du matin »/)).toBeVisible();
    await expect(dialog(page).getByLabel("Montant", { exact: true })).toHaveValue("");
    await dialog(page).getByRole("button", { name: "Annuler" }).click();

    await page.goto("/transactions");
    await page.getByRole("button", { name: "Vues" }).click();
    await page.getByRole("menuitem", { name: "Enregistrer la vue actuelle…" }).click();
    const save = page.getByRole("dialog", { name: /Enregistrer la vue/ });
    await save.getByLabel("Nom de la vue").fill("Mes dépenses");
    await save.getByRole("button", { name: "Enregistrer", exact: true }).click();
    await expect.poll(async () => (await sql`select count(*)::int n from fin.saved_views where owner_id = ${owner()} and name = 'Mes dépenses'`)[0]!.n).toBe(1);
    await page.goto("/settings/views");
    await page.locator("[data-view]").first().getByRole("link", { name: "Ouvrir" }).click();
    await expect(page).toHaveURL(/\/transactions\?view=/);
  });
});

test.describe("mobile", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile journeys");

  test("quick add from the floating button; the detail opens as a bottom sheet", async ({ page }) => {
    await seedCard();
    await page.goto("/transactions");
    await page.locator(".m-tabbar").getByRole("button", { name: "Ajouter" }).click();
    const d = dialog(page);
    await expect(d.getByText("Ce que cette opération change")).toBeVisible();
    await d.getByLabel("Montant", { exact: true }).fill("7,50");
    await pick(d, page, "Catégorie", "Transport");
    await d.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect(d).toBeHidden();
    const t = await latest();
    expect(t).toMatchObject({ amount: 750 });
    await page.locator(`[data-tx="${t.id}"]`).click();
    await expect(page.getByText("Montants et dates")).toBeVisible();
  });
});
