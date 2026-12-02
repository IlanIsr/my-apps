/**
 * Phase 4 journeys (accounts, commitments, recurring operations) on the real
 * app, signed in as the Clerk development test user, against the guarded
 * `e2e` database (synthetic data only). Each journey asserts the stored rows.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Locator, type Page, expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
const num = (v: unknown) => Number(v);
const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

async function signIn(page: Page) {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
}

async function seedBank(): Promise<string> {
  const o = owner();
  let [bank] = await sql`select id from fin.accounts where owner_id = ${o} and name = 'P4 Banque'`;
  bank ??= (await sql`insert into fin.accounts (owner_id, name, type) values (${o}, 'P4 Banque', 'bank') returning id`)[0];
  const [wallet] = await sql`select id from fin.accounts where owner_id = ${o} and type = 'cash' and archived_at is null`;
  if (!wallet) await sql`insert into fin.accounts (owner_id, name, type) values (${o}, 'P4 Portefeuille', 'cash')`;
  return bank!.id as string;
}

async function pick(scope: Page | Locator, page: Page, label: string, option: string) {
  await scope.getByRole("button", { name: new RegExp(`${label}$`) }).first().click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
const box = (scope: Page | Locator, name: string) => scope.getByRole("textbox", { name, exact: true });
const modal = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test.describe("desktop", () => {
  test.skip(({ isMobile }) => isMobile, "desktop journeys");

  test("declared balance: declare, estimate with its gaps, a correction keeps the old value", async ({ page }) => {
    const bank = await seedBank();
    await page.goto("/statistics/finances/accounts");
    await page.getByRole("link", { name: "P4 Banque" }).click();
    await expect(page.getByText("Jamais déclaré").first()).toBeVisible();
    await box(page, "Solde lu sur la banque").fill("1 000");
    await page.getByRole("button", { name: "Enregistrer le solde" }).click();
    await expect(page.getByText("Solde enregistré")).toBeVisible();
    // no statement imported yet: the estimate says so (partial), never assumes it complete
    await expect(page.getByText("Aucun relevé importé pour ce compte")).toBeVisible();
    await expect(page.getByText("Partiel").first()).toBeVisible();
    await page.getByRole("button", { name: "Corriger" }).click();
    const d = modal(page, "Corriger un solde déclaré");
    await box(d, "Valeur correcte").fill("950");
    await d.getByRole("button", { name: "Enregistrer la correction" }).click();
    await expect(d.getByText("Le motif est obligatoire pour une correction")).toBeVisible();
    await d.getByRole("textbox").last().fill("lu deux fois");
    await d.getByRole("button", { name: "Enregistrer la correction" }).click();
    await expect(d).toBeHidden();
    await expect(page.getByText("Corrigé")).toBeVisible();
    const rows = await sql`select amount, source, reason, superseded_by_id from fin.balance_snapshots where owner_id = ${owner()} and account_id = ${bank} order by created_at`;
    expect(rows.map((r) => [num(r.amount), r.source, r.reason, !!r.superseded_by_id])).toEqual([
      [100000, "manual", null, true],
      [95000, "correction", "lu deux fois", false],
    ]);
  });

  test("loan: added with its outstanding, a Prime previewed, the repayment split checked, a reconciliation gap explained", async ({ page }) => {
    await seedBank();
    await page.goto("/statistics/finances/commitments");
    await page.getByRole("button", { name: "Prêt bancaire" }).click();
    const n = modal(page, "Nouveau prêt bancaire");
    await n.getByRole("textbox").nth(0).fill("Prêt P4");
    await n.getByRole("textbox").nth(1).fill("Banque P4");
    await pick(n, page, "Compte débité", "P4 Banque");
    await n.getByLabel("Marge sur le Prime (%)").fill("0,4");
    await box(n, "Encours actuel selon la banque").fill("100 000");
    // the lender's figure of yesterday: today's repayment comes after it
    await n.locator(".ex-field", { hasText: "Date de cet encours" }).locator("input[type=date]").fill(yesterday);
    await n.getByRole("button", { name: "Enregistrer" }).click();
    await expect(page.getByRole("heading", { name: /Prêt P4/ })).toBeVisible();
    await expect(page.getByText("taux inconnu").first()).toBeVisible();

    await page.getByRole("button", { name: "Nouveau taux Prime" }).click();
    const p = modal(page, "Nouveau taux Prime");
    await p.getByLabel("Valeur du Prime (%)").fill("6");
    await expect(p.getByText("6,4 %")).toBeVisible();
    await p.getByRole("button", { name: "Enregistrer" }).click();
    await expect(p).toBeHidden();
    await expect(page.locator(".ex-kpi", { hasText: "Taux effectif actuel" }).getByText("6,4 %")).toBeVisible();

    await page.getByRole("button", { name: "Enregistrer un remboursement" }).click();
    const r = modal(page, /Enregistrer un remboursement/);
    await box(r, "Montant débité").fill("1 000");
    await box(r, "Capital").fill("700");
    await box(r, "Intérêts").fill("250");
    await box(r, "Frais").fill("40");
    await expect(r.getByText(/ne correspond pas au montant débité/)).toBeVisible();
    await expect(r.getByRole("button", { name: "Enregistrer" })).toBeDisabled();
    await box(r, "Frais").fill("50");
    await r.getByRole("button", { name: "Enregistrer" }).click();
    await expect(r).toBeHidden();
    const [loan] = await sql`select id from fin.commitments where owner_id = ${owner()} and name = 'Prêt P4'`;
    const [t] = await sql`select kind, amount, principal, interest, fees from fin.transactions where owner_id = ${owner()} and commitment_id = ${loan!.id}`;
    expect([t!.kind, num(t!.amount), num(t!.principal), num(t!.interest), num(t!.fees)]).toEqual(["repayment", 100000, 70000, 25000, 5000]);

    await page.getByRole("button", { name: "Rapprocher l’encours" }).click();
    const c = modal(page, "Rapprocher l’encours du prêt");
    await box(c, "Encours selon la banque").fill("99 000");
    await c.getByRole("button", { name: "Enregistrer le relevé" }).click();
    await expect(c.getByText("Expliquez l’écart pour l’enregistrer")).toBeVisible();
    await c.getByPlaceholder("ex. intérêts courus non encore prélevés").fill("intérêts courus");
    await c.getByRole("button", { name: "Enregistrer le relevé" }).click();
    await expect(c).toBeHidden();
    const [b] = await sql`select amount, estimate, gap, reason from fin.commitment_balances where owner_id = ${owner()} and commitment_id = ${loan!.id} and kind = 'statement'`;
    expect([num(b!.amount), num(b!.estimate), num(b!.gap), b!.reason]).toEqual([9900000, 9930000, -30000, "intérêts courus"]);
    // a reconciliation never invents a transaction
    expect(await sql`select id from fin.transactions where owner_id = ${owner()} and commitment_id = ${loan!.id}`).toHaveLength(1);
  });

  test("personal debt: never repaid beyond what is owed; the balance confirmed with a documented gap", async ({ page }) => {
    await seedBank();
    await page.goto("/statistics/finances/commitments");
    await page.getByRole("button", { name: "Dette ou créance" }).first().click();
    const n = modal(page, "Nouvelle dette ou créance");
    await n.getByRole("textbox").first().fill("Yossi P4");
    await box(n, "Montant").fill("1 500");
    await pick(n, page, "Compte", "P4 Banque");
    await n.getByRole("button", { name: "Créer" }).click();
    await expect(page.getByRole("heading", { name: "Dette envers Yossi P4" })).toBeVisible();
    await page.getByRole("button", { name: "Enregistrer un remboursement" }).click();
    const r = modal(page, /Remboursement à Yossi P4/);
    await box(r, "Montant").fill("2 000");
    await expect(r.getByText("Plus que ce qui reste dû")).toBeVisible();
    await expect(r.getByRole("button", { name: "Enregistrer" })).toBeDisabled();
    await box(r, "Montant").fill("500");
    await r.getByRole("button", { name: "Enregistrer" }).click();
    await expect(r).toBeHidden();
    await page.getByRole("button", { name: "Confirmer le solde" }).click();
    const c = modal(page, /Confirmer le solde/);
    await box(c, "Solde convenu").fill("900");
    await c.getByPlaceholder("ex. remise accordée").fill("remise de Yossi");
    await c.getByRole("button", { name: "Confirmer" }).click();
    await expect(c).toBeHidden();
    const [d] = await sql`select id from fin.commitments where owner_id = ${owner()} and type = 'debt' and counterparty = 'Yossi P4'`;
    const txs = await sql`select kind, amount from fin.transactions where owner_id = ${owner()} and commitment_id = ${d!.id} order by created_at`;
    expect(txs.map((x) => [x.kind, num(x.amount)])).toEqual([
      ["borrowing", 150000],
      ["repayment", 50000],
    ]);
    const [b] = await sql`select amount, gap, reason from fin.commitment_balances where owner_id = ${owner()} and commitment_id = ${d!.id}`;
    expect([num(b!.amount), num(b!.gap), b!.reason]).toEqual([90000, -10000, "remise de Yossi"]);
  });

  test("recurring rule: created with a preview; occurrences confirmed, matched, ignored and restored; nothing created automatically", async ({ page }) => {
    await seedBank();
    const day = Number(today.slice(8));
    const [y, m] = today.split("-").map(Number) as [number, number];
    const start = `${m <= 2 ? y - 1 : y}-${String(((m + 9) % 12) + 1).padStart(2, "0")}-01`;
    await page.goto("/settings/recurring/new");
    await page.getByPlaceholder("ex. Assurance habitation").fill("Vaad P4");
    await box(page, "Montant attendu").fill("180");
    await page.locator(".ex-field", { hasText: "Jour du mois" }).getByRole("textbox").fill(String(day));
    await page.locator(".ex-field", { hasText: "Début" }).locator("input[type=date]").fill(start);
    await pick(page, page, "Compte ou moyen de paiement", "P4 Banque");
    await pick(page, page, "Catégorie", "Supermarché");
    await expect(page.getByTestId("rule-preview")).toBeVisible();
    await page.getByRole("button", { name: "Créer la règle" }).click();
    await expect(page.getByRole("heading", { name: "Vaad P4" })).toBeVisible();
    const [rule] = await sql`select id from fin.recurring_rules where owner_id = ${owner()} and name = 'Vaad P4'`;
    const txCount = async () => num((await sql`select count(*) n from fin.transactions where owner_id = ${owner()} and recurring`)[0]!.n);
    const before = await txCount();

    await page.goto("/transactions/planned");
    const aw = page.locator("section, .ex-card").filter({ hasText: "À confirmer" }).first();
    await expect(page.getByTestId("occurrence").filter({ hasText: "Vaad P4" }).first()).toBeVisible();
    expect(await txCount()).toBe(before); // a rule creates nothing by itself
    void aw;

    // confirm the oldest: one real transaction
    await page.getByTestId("occurrence").filter({ hasText: "Vaad P4" }).first().getByRole("button", { name: "Confirmer" }).click();
    await page.getByRole("button", { name: "Confirmer et créer la transaction" }).click();
    await expect(page.getByText(/Confirmée · transaction créée/)).toBeVisible();
    expect(await txCount()).toBe(before + 1);
    const occ = await sql`select due_date::text d, resolution, how from fin.recurring_occurrences where owner_id = ${owner()} and rule_id = ${rule!.id} order by due_date`;
    expect(occ.map((o) => [o.d, o.resolution, o.how])).toEqual([[start.slice(0, 8) + String(day).padStart(2, "0"), "confirmed", "created"]]);

    // today's occurrence: an expense already entered matches it — nothing is created
    await page.getByRole("button", { name: "Ajouter", exact: true }).click();
    const q = page.getByRole("dialog", { name: /opération/ });
    await q.getByLabel("Montant", { exact: true }).fill("180");
    await pick(q, page, "Catégorie", "Supermarché");
    await q.getByRole("radio", { name: /Espèces/ }).click();
    await q.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect(q).toBeHidden();
    const all = async () => num((await sql`select count(*) n from fin.transactions where owner_id = ${owner()}`)[0]!.n);
    const n0 = await all();
    await page.reload();
    const todays = page.getByTestId("occurrence").filter({ hasText: "Vaad P4" }).last();
    await todays.getByRole("button", { name: "Associer" }).click();
    await expect(page.getByText("montant identique").first()).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Associer", exact: true }).first().click();
    await expect(page.getByText(/Associée · aucune transaction créée/)).toBeVisible();
    expect(await all()).toBe(n0);
    const [matched] = await sql`select how from fin.recurring_occurrences where owner_id = ${owner()} and rule_id = ${rule!.id} and due_date = ${today}`;
    expect(matched!.how).toBe("matched");

    // the remaining one: ignored, then restored
    const left = page.getByTestId("occurrence").filter({ hasText: "À confirmer" }).filter({ hasText: "Vaad P4" }).first();
    await left.getByRole("button", { name: "Plus d’actions" }).click();
    await page.getByRole("menuitem", { name: /Ignorer cette échéance/ }).click();
    await modal(page, /Ignorer « Vaad P4 »/).getByRole("button", { name: "Ignorer cette fois" }).click();
    await expect(page.getByText(/Échéance ignorée/)).toBeVisible();
    expect(num((await sql`select count(*) n from fin.recurring_occurrences where owner_id = ${owner()} and rule_id = ${rule!.id} and resolution = 'ignored'`)[0]!.n)).toBe(1);
    await page.getByTestId("occurrence").filter({ hasText: "Ignorée" }).getByRole("button", { name: "Rétablir" }).click();
    await expect(page.getByText("Échéance rétablie")).toBeVisible();
    expect(num((await sql`select count(*) n from fin.recurring_occurrences where owner_id = ${owner()} and rule_id = ${rule!.id} and resolution = 'ignored'`)[0]!.n)).toBe(0);
    expect(await all()).toBe(n0);
  });
});

test.describe("mobile", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile journeys");

  test("planned operations on a phone: the confirmation opens as a bottom sheet", async ({ page }) => {
    const bank = await seedBank();
    const o = owner();
    const [r] = await sql`insert into fin.recurring_rules (owner_id, name) values (${o}, 'Mobile P4') returning id`;
    const anchor = `${yesterday.slice(0, 8)}01`;
    await sql`insert into fin.recurring_rule_versions (owner_id, rule_id, effective_date, frequency, anchor, kind, amount, payment_kind, account_id)
              values (${o}, ${r!.id}, ${anchor}, 'w1', ${anchor}, 'expense', 5000, 'account', ${bank})`;
    await page.goto("/transactions/planned");
    const row = page.getByTestId("occurrence").filter({ hasText: "À confirmer" }).first();
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Confirmer" }).click();
    await expect(page.getByRole("button", { name: "Confirmer et créer la transaction" })).toBeVisible();
    const sheet = page.locator(".ex-panel-drawer");
    const boxSheet = await sheet.boundingBox();
    const vp = page.viewportSize()!;
    expect(boxSheet!.y + boxSheet!.height).toBeGreaterThan(vp.height - 4);
  });
});
