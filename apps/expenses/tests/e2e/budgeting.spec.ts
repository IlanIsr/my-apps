/**
 * Phase 5 journeys (budgets, envelopes, cash to put back, closing, savings,
 * goals) on the real app, signed in as the Clerk development test user,
 * against the guarded `e2e` database (synthetic data only). Each journey
 * asserts the stored rows.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Locator, type Page, expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
const month = today.slice(0, 7);
const [y, m] = month.split("-").map(Number) as [number, number];
const prev = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, "0")}`;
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
const groceries = async () => ((await sql`select id from fin.categories where owner_id = ${owner()} and default_key = 'groceries'`)[0]!.id as string);

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test.describe("desktop", () => {
  test.skip(({ isMobile }) => isMobile, "desktop journeys");

  test("a budget applies from the current month by default; it shows with its pace and projection", async ({ page }) => {
    await page.goto("/settings/budgets");
    await pick(page, page, "Catégorie…", "Supermarché");
    await page.getByRole("textbox", { name: "Montant mensuel" }).fill("1 500");
    await expect(page.getByTestId("budget-preview")).toBeVisible();
    await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
    await expect(page.getByTestId("budget-row").filter({ hasText: "Supermarché" })).toBeVisible();
    const rows = await sql`select v.effective_month, v.amount, v.pace from fin.budget_versions v join fin.budgets b on b.id = v.budget_id where b.owner_id = ${owner()}`;
    expect(rows.map((r) => [r.effective_month, num(r.amount), r.pace])).toEqual([[month, 150000, "linear"]]);
    await page.goto("/statistics/budgets");
    const line = page.getByTestId("budget-line").filter({ hasText: "Supermarché" });
    await expect(line).toBeVisible();
    await expect(line.getByText("Linéaire", { exact: true })).toBeVisible();
  });

  test("an envelope funds a card purchase: cash to put back, marked without any money movement", async ({ page }) => {
    await page.goto("/settings/envelopes");
    await page.getByRole("button", { name: "Nouvelle enveloppe" }).click();
    await page.getByPlaceholder("ex. Courses en espèces").fill("Courses P5");
    await page.getByRole("textbox", { name: "Allocation mensuelle" }).fill("1 000");
    await page.locator(".ex-field", { hasText: "Catégories financées par défaut" }).getByText("Supermarché", { exact: true }).click();
    await page.getByRole("button", { name: "Mois choisi" }).or(page.getByRole("radio", { name: "Un mois choisi" })).first().click();
    await page.getByLabel("Un mois choisi").last().fill(prev);
    await page.getByRole("button", { name: "Créer l’enveloppe" }).click();
    await expect(page.getByTestId("envelope-row").filter({ hasText: "Courses P5" })).toBeVisible();
    const [env] = await sql`select e.id, v.effective_month from fin.envelopes e join fin.envelope_versions v on v.envelope_id = e.id where e.owner_id = ${owner()} and e.name = 'Courses P5'`;
    expect(env!.effective_month).toBe(prev);

    // a card purchase in the category: the envelope is proposed, the cash is to put back
    let [card] = await sql`select c.id, c.name from fin.cards c where c.owner_id = ${owner()} and c.archived_at is null limit 1`;
    if (!card) {
      const [bank] = await sql`insert into fin.accounts (owner_id, name, type) values (${owner()}, 'P5 Banque', 'bank') returning id`;
      card = (await sql`insert into fin.cards (owner_id, account_id, name, last4) values (${owner()}, ${bank!.id}, 'P5 Visa', '5555') returning id, name`)[0];
      await sql`insert into fin.card_config_versions (owner_id, card_id, effective_month, debit_type) values (${owner()}, ${card!.id}, '2020-01', 'immediate')`;
    }
    await page.goto("/statistics/budgets");
    await page.getByRole("button", { name: "Ajouter", exact: true }).click();
    const q = page.getByRole("dialog", { name: /opération/ });
    await q.getByLabel("Montant", { exact: true }).fill("120");
    await pick(q, page, "Catégorie", "Supermarché");
    await q.getByRole("radio", { name: new RegExp(card!.name as string) }).click();
    await expect(q.getByTestId("to-return-effect")).toBeVisible();
    await q.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect(q).toBeHidden();
    const [t] = await sql`select id, envelope_id, method from fin.transactions where owner_id = ${owner()} and envelope_id is not null order by created_at desc limit 1`;
    expect([t!.envelope_id, t!.method]).toEqual([env!.id, "card"]);
    await page.reload();
    const row = page.getByTestId("to-return").first();
    await expect(row).toBeVisible();
    const before = num((await sql`select count(*) n from fin.transactions where owner_id = ${owner()}`)[0]!.n);
    await row.getByRole("button", { name: "Remis" }).click();
    await expect(page.getByText("Marqué comme remis")).toBeVisible();
    expect((await sql`select returned_on::text d from fin.transactions where id = ${t!.id}`)[0]!.d).toBe(today);
    expect(num((await sql`select count(*) n from fin.transactions where owner_id = ${owner()}`)[0]!.n)).toBe(before);
  });

  test("closing last month's envelopes: a virtual allocation to savings; re-closing creates nothing new; a correction replaces it", async ({ page }) => {
    const o = owner();
    const [env] = await sql`select id from fin.envelopes where owner_id = ${o} and name = 'Courses P5'`;
    const g = await groceries();
    const spend = (amount: number) =>
      sql`with t as (insert into fin.transactions (owner_id, kind, date, amount, method, envelope_id) values (${o}, 'expense', ${`${prev}-10`}::date, ${amount}, 'cash', ${env!.id}) returning id)
          insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) select ${o}, id, ${g}::uuid, ${amount} from t`;
    await spend(70000);
    const txBefore = num((await sql`select count(*) n from fin.transactions where owner_id = ${o}`)[0]!.n);
    await page.goto(`/statistics/budgets?month=${prev}`);
    await expect(page.getByTestId("envelope").filter({ hasText: "Courses P5" })).toBeVisible();
    await page.getByRole("button", { name: /^Clôturer les enveloppes/ }).click();
    const d = page.getByRole("dialog", { name: /Clôturer les enveloppes/ });
    await expect(d.getByText("vers l’épargne générale")).toBeVisible();
    await d.getByRole("button", { name: "Clôturer", exact: true }).click();
    await expect(d).toBeHidden();
    const eff = async () => sql`select revision, to_savings from fin.envelope_closings where owner_id = ${o} and month = ${prev} and effective`;
    expect((await eff()).map((r) => [r.revision, num(r.to_savings)])).toEqual([[1, 30000]]);
    // again, unchanged: no new revision
    await page.reload();
    await page.getByRole("button", { name: /^Clôturer à nouveau/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Clôturer", exact: true }).click();
    await expect(page.getByText("Rien n’a changé : aucune nouvelle révision.")).toBeVisible();
    expect(num((await sql`select count(*) n from fin.envelope_closings where owner_id = ${o} and month = ${prev}`)[0]!.n)).toBe(1);
    // a forgotten purchase: the closing is shown as to revalidate, and re-closing replaces (250, not 550)
    await spend(5000);
    await page.goto(`/statistics/budgets?month=${prev}`);
    await expect(page.getByText(/à revalider/).first()).toBeVisible();
    await page.getByRole("button", { name: /^Clôturer à nouveau/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Clôturer", exact: true }).click();
    await expect.poll(async () => (await eff()).map((r) => [r.revision, num(r.to_savings)])).toEqual([[2, 25000]]);
    // no money moved: only the two seeded purchases were added
    expect(num((await sql`select count(*) n from fin.transactions where owner_id = ${o}`)[0]!.n)).toBe(txBefore + 1);
    await expect(page.getByTestId("savings-indicators").getByText(/250,00/)).toBeVisible();
  });

  test("goals: a monthly cash cap gives the derived cash savings goal; savings are allocated virtually and never below zero", async ({ page }) => {
    await page.goto("/settings/goals");
    await page.getByRole("button", { name: "Nouvel objectif" }).click();
    const d = page.getByRole("dialog", { name: "Nouvel objectif" });
    await d.getByRole("textbox").first().fill("Espèces du mois");
    await d.getByRole("radio", { name: "Moyen de paiement" }).click();
    await d.getByRole("textbox", { name: "Plafond mensuel" }).fill("3 000");
    await d.getByRole("button", { name: "Créer" }).click();
    await expect(d).toBeHidden();
    const [goal] = await sql`select g.kind, g.scope, g.method, v.amount from fin.goals g join fin.goal_versions v on v.goal_id = g.id where g.owner_id = ${owner()}`;
    expect([goal!.kind, goal!.scope, goal!.method, num(goal!.amount)]).toEqual(["spending", "method", "cash", 300000]);
    await page.goto("/statistics/budgets");
    await expect(page.getByTestId("cash-savings-goal")).toBeVisible();
    // release more than allocated: refused
    await page.getByRole("button", { name: "Affecter ou libérer" }).click();
    const s = page.getByRole("dialog", { name: "Épargne générale affectée" });
    await s.getByRole("radio", { name: "Libérer" }).click();
    await s.getByRole("textbox", { name: "Montant" }).fill("100 000");
    await s.getByRole("button", { name: "Libérer" }).click();
    await expect(s.getByText(/invalide|Valeur/)).toBeVisible();
    await s.getByRole("radio", { name: "Affecter" }).click();
    await s.getByRole("textbox", { name: "Montant" }).fill("100");
    await s.getByRole("button", { name: "Affecter" }).click();
    await expect(s).toBeHidden();
    expect((await sql`select amount from fin.savings_allocations where owner_id = ${owner()}`).map((r) => num(r.amount))).toEqual([10000]);
  });
});

test.describe("mobile", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile journeys");

  test("budgets on a phone: concepts, budgets, envelopes and savings readable", async ({ page }) => {
    await page.goto("/statistics/budgets");
    await expect(page.getByText("Une limite de dépense par catégorie et par mois.", { exact: false })).toBeVisible();
    await expect(page.getByTestId("budget-line").first()).toBeVisible();
    await expect(page.getByTestId("savings-indicators")).toBeVisible();
  });
});
