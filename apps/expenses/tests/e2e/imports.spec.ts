/**
 * Phase 7 journeys (statement import, reconciliation, idempotence, rollback)
 * on the real app, signed in as the Clerk development test user, against
 * the guarded `e2e` database (synthetic data only). Each journey asserts the
 * stored rows.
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
async function pick(scope: Page | Locator, page: Page, label: string, option: string | RegExp) {
  await scope.getByRole("button", { name: new RegExp(`${label}$`) }).first().click();
  await page.getByRole("option", { name: option }).first().click();
}

/** A deferred card on its bank account, and one purchase typed before the statement. */
async function seed() {
  let [card] = await sql`select c.id, c.account_id from fin.cards c where c.owner_id = ${owner()} and c.name = 'P7 Visa'`;
  if (!card) {
    const [bank] = await sql`insert into fin.accounts (owner_id, name, type) values (${owner()}, 'P7 Banque', 'bank') returning id`;
    card = (await sql`insert into fin.cards (owner_id, account_id, name, last4) values (${owner()}, ${bank!.id}, 'P7 Visa', '7777') returning id, account_id`)[0];
    // statements required from November (explicit, effective-dated — D-019)
    await sql`insert into fin.statement_requirements (owner_id, source_key, "from") values (${owner()}, ${"acc:" + bank!.id}, '2026-11-01'), (${owner()}, ${"card:" + card!.id}, '2026-11-01')`;
    await sql`insert into fin.card_config_versions (owner_id, card_id, effective_month, debit_type, debit_day) values (${owner()}, ${card!.id}, '2020-01', 'deferred', 10)`;
  }
  let [m] = await sql`select id from fin.merchants where owner_id = ${owner()} and name = 'P7 Cafe Noir'`;
  if (!m) m = (await sql`insert into fin.merchants (owner_id, name, name_key) values (${owner()}, 'P7 Cafe Noir', 'p7 cafe noir') returning id`)[0];
  // the default categories exist (the app creates them on the first visit, see beforeEach)
  const [cat] = await sql`select id from fin.categories where owner_id = ${owner()} and kind = 'expense' and archived_at is null order by position limit 1`;
  const [typed] = await sql`select id from fin.transactions where owner_id = ${owner()} and merchant_id = ${m!.id}`;
  if (!typed) {
    const [t] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, merchant_id, card_id, account_id) values (${owner()}, 'expense', '2026-11-05', 4500, 'card', ${m!.id}, ${card!.id}, ${card!.account_id}) returning id`;
    await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values (${owner()}, ${t!.id}, ${cat!.id}, 4500)`;
    await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, account_id) values (${owner()}, ${t!.id}, '2026-12-10', 4500, 'expected', ${card!.account_id})`;
  }
  return { cardId: card!.id as string };
}

const CSV = "תאריך עסקה,שם בית העסק,קטגוריה,סכום חיוב,תאריך חיוב\n05/11/2026,P7 CAFE NOIR TLV,מסעדות,45.00,10/12/2026\n06/11/2026,P7 SUPER YUDA,מזון,120.50,10/12/2026\n";

async function startImport(page: Page) {
  await page.goto("/transactions/imports/new");
  await page.waitForLoadState("networkidle");
  // set the file once the page is interactive (a file set before hydration is lost)
  await pick(page, page, "Compte ou carte du relevé", /P7 Visa/);
  await expect(async () => {
    await page.locator('input[type="file"]').setInputFiles({ name: "p7-visa.csv", mimeType: "text/csv", buffer: Buffer.from(CSV, "utf8") });
    await expect(page.getByRole("button", { name: "Lire le fichier" })).toBeEnabled({ timeout: 2000 });
  }).toPass({ timeout: 20000 });
  await page.getByRole("button", { name: "Lire le fichier" }).click();
  await expect(page.getByText("3. Période couverte")).toBeVisible();
  for (const next of ["4. Ligne d’en-tête", "5. Colonnes", "6. Aperçu des lignes"]) {
    await page.getByRole("button", { name: "Continuer" }).click();
    await expect(page.getByText(next)).toBeVisible();
  }
  await page.getByRole("button", { name: "Continuer" }).click();
  await expect(page.getByText("7. Classement")).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await signIn(page);
  // creates the owner's default categories when they do not exist yet (never a test-only category)
  await page.goto("/transactions");
  await page.waitForLoadState("networkidle");
});

test.describe("desktop", () => {
  test.skip(({ isMobile }) => isMobile, "desktop journeys");

  test("a card statement: the typed purchase is matched, the new one created, one expected bill; nothing counted twice", async ({ page }) => {
    const { cardId } = await seed();
    await startImport(page);
    const lines = page.getByTestId("import-line");
    await expect(lines.filter({ hasText: "P7 CAFE NOIR TLV" })).toHaveAttribute("data-status", "match");
    await expect(lines.filter({ hasText: "P7 SUPER YUDA" })).toHaveAttribute("data-status", "new");
    // steps 8–9: the new purchase needs its category (nothing is guessed)
    await page.getByRole("button", { name: "Continuer" }).click();
    await page.getByRole("button", { name: "Continuer" }).click();
    await expect(page.getByText("9. Résultats du rapprochement")).toBeVisible();
    const yuda = lines.filter({ hasText: "P7 SUPER YUDA" });
    await yuda.getByRole("button", { name: /P7 SUPER YUDA/ }).click();
    await yuda.getByRole("button", { name: /Catégorie$/ }).first().click();
    await page.getByRole("option").nth(1).click();
    await page.getByRole("button", { name: "Continuer" }).click();
    await expect(page.getByTestId("import-impact")).toBeVisible();
    await page.getByRole("button", { name: "Continuer" }).click();
    await page.getByText("J’ai vérifié les lignes et leur impact ; appliquer cet import.").click();
    await page.getByRole("button", { name: "Appliquer l’import" }).click();
    await expect(page.getByTestId("detail-line").first()).toBeVisible();
    const lns = await sql`select l.outcome, l.state from fin.statement_lines l join fin.import_batches b on b.id = l.batch_id where b.owner_id = ${owner()} and b.card_id = ${cardId} and b.status = 'applied' order by l.row_index`;
    expect(lns.map((l) => [l.outcome, l.state])).toEqual([
      ["matched", "applied"],
      ["created", "applied"],
    ]);
    const bills = await sql`select amount from fin.transactions where owner_id = ${owner()} and kind = 'card_settlement' and card_id = ${cardId}`;
    expect(bills.map((b) => num(b.amount))).toEqual([16550]);
    const linked = await sql`select s.status, s.date::text as date from fin.transaction_settlements s join fin.transactions t on t.id = s.transaction_id where t.owner_id = ${owner()} and t.card_id = ${cardId} and t.kind = 'expense' and s.via_card_bill_id is not null`;
    expect(linked.map((x) => [x.status, x.date])).toEqual([
      ["expected", "2026-12-10"],
      ["expected", "2026-12-10"],
    ]);
  });

  test("the same statement again: every line « already imported », nothing created", async ({ page }) => {
    const { cardId } = await seed();
    const before = await sql`select count(*)::int n from fin.transactions where owner_id = ${owner()} and card_id = ${cardId}`;
    await startImport(page);
    await expect(page.getByTestId("import-line")).toHaveCount(2);
    for (const l of await page.getByTestId("import-line").all()) await expect(l).toHaveAttribute("data-status", "already");
    for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Continuer" }).click();
    await page.getByText("J’ai vérifié les lignes et leur impact ; appliquer cet import.").click();
    await page.getByRole("button", { name: "Appliquer l’import" }).click();
    await expect(page.getByTestId("detail-line").first()).toBeVisible();
    const after = await sql`select count(*)::int n from fin.transactions where owner_id = ${owner()} and card_id = ${cardId}`;
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  test("undoing the first import removes what it created and keeps its lines as history", async ({ page }) => {
    const { cardId } = await seed();
    const [batch] = await sql`select b.id from fin.import_batches b where b.owner_id = ${owner()} and b.card_id = ${cardId} and b.status = 'applied' and exists (select 1 from fin.statement_lines l where l.batch_id = b.id and l.outcome = 'created') order by b.created_at limit 1`;
    await page.goto(`/transactions/imports/${batch!.id}`);
    await expect(page.getByTestId("detail-line")).toHaveCount(2);
    await page.getByRole("button", { name: "Annuler l’import…" }).click();
    const dlg = page.getByRole("dialog", { name: "Annuler l’import" });
    await expect(dlg.getByTestId("rollback-dialog")).toBeVisible();
    await dlg.getByRole("button", { name: "Annuler l’import" }).click();
    await expect(page.getByText("Import annulé : ses lignes restent dans l’historique.")).toBeVisible();
    const [b] = await sql`select status from fin.import_batches where id = ${batch!.id}`;
    expect(b!.status).toBe("rolled_back");
    const lines = await sql`select state from fin.statement_lines where batch_id = ${batch!.id}`;
    expect(lines.map((l) => l.state)).toEqual(["rolled_back", "rolled_back"]);
    const yuda = await sql`select 1 from fin.transactions t join fin.merchants m on m.id = t.merchant_id where t.owner_id = ${owner()} and m.name ilike '%yuda%'`;
    expect(yuda).toHaveLength(0);
    const typed = await sql`select s.via_card_bill_id from fin.transaction_settlements s join fin.transactions t on t.id = s.transaction_id join fin.merchants m on m.id = t.merchant_id where t.owner_id = ${owner()} and m.name = 'P7 Cafe Noir'`;
    expect(typed.map((x) => x.via_card_bill_id)).toEqual([null]);
  });
});

test.describe("pending lines (Phase 11, FW-09)", () => {
  test.skip(({ isMobile }) => !!isMobile, "desktop journey");

  test("a line left « later » is reconciled on its own, side by side, without re-importing — reached by clicks", async ({ page }) => {
    const { cardId } = await seed();
    await startImport(page);
    const lines = page.getByTestId("import-line");
    for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Continuer" }).click();
    const yuda = lines.filter({ hasText: "P7 SUPER YUDA" });
    await yuda.getByRole("button", { name: /P7 SUPER YUDA/ }).click();
    await yuda.getByTestId("decide-later").click();
    await page.getByRole("button", { name: "Continuer" }).click();
    await page.getByRole("button", { name: "Continuer" }).click();
    await page.getByText("J’ai vérifié les lignes et leur impact ; appliquer cet import.").click();
    await page.getByRole("button", { name: "Appliquer l’import" }).click();
    await expect(page.getByTestId("detail-line").first()).toBeVisible();
    // by clicks: Transactions › Imports, the pending lines, the line
    await page.getByRole("link", { name: "Transactions", exact: true }).first().click();
    await page.getByRole("link", { name: "Imports", exact: true }).first().click();
    const row = page.getByTestId("pending-line-row").filter({ hasText: "P7 SUPER YUDA" });
    await expect(row).toBeVisible();
    await row.click(); // the line link is stretched over the row
    await expect(page).toHaveURL(/\/transactions\/imports\/lines\//);
    await expect(page.getByTestId("pending-line")).toContainText("P7 SUPER YUDA");
    // create it as a purchase, as the import would have
    await page.getByRole("button", { name: /Catégorie$/ }).click();
    await page.getByRole("option").first().click();
    await page.getByRole("button", { name: "Créer et rapprocher" }).click();
    // back on the imports page once resolved (not the line page any more)
    await expect(page).toHaveURL(/\/transactions\/imports(#pending)?$/, { timeout: 30_000 });
    await expect(page.getByTestId("pending-line-row").filter({ hasText: "P7 SUPER YUDA" })).toHaveCount(0);
    const [l] = await sql`select l.outcome from fin.statement_lines l join fin.import_batches b on b.id = l.batch_id where b.owner_id = ${owner()} and b.card_id = ${cardId} and l.description = 'P7 SUPER YUDA' and l.state = 'applied' order by l.created_at desc limit 1`;
    expect(l!.outcome).toBe("created");
    const pending = await sql`select count(*)::int n from fin.statement_lines where owner_id = ${owner()} and state = 'applied' and outcome = 'later'`;
    expect(pending[0]!.n).toBe(0);
  });
});

test.describe("cash withdrawn with a card (D-047)", () => {
  test.skip(({ isMobile }) => !!isMobile, "desktop journey");

  test("a withdrawal left « later » becomes a transfer to the wallet — no expense, the card's debit carries it", async ({ page }) => {
    // its own card and wallet: nothing shared with the journeys above
    let [card] = await sql`select c.id, c.account_id from fin.cards c where c.owner_id = ${owner()} and c.name = 'P12 Visa'`;
    if (!card) {
      const [bank] = await sql`insert into fin.accounts (owner_id, name, type) values (${owner()}, 'P12 Banque', 'bank') returning id`;
      card = (await sql`insert into fin.cards (owner_id, account_id, name, last4) values (${owner()}, ${bank!.id}, 'P12 Visa', '1212') returning id, account_id`)[0];
      await sql`insert into fin.card_config_versions (owner_id, card_id, effective_month, debit_type, debit_day) values (${owner()}, ${card!.id}, '2020-01', 'deferred', 10)`;
    }
    let [wallet] = await sql`select id from fin.accounts where owner_id = ${owner()} and name = 'P12 Portefeuille'`;
    if (!wallet) wallet = (await sql`insert into fin.accounts (owner_id, name, type) values (${owner()}, 'P12 Portefeuille', 'cash') returning id`)[0];
    const csv = "תאריך עסקה,שם בית העסק,קטגוריה,סכום חיוב,תאריך חיוב\n02/11/2026,P12 GUICHET AUTOMATIQUE,משיכת מזומן,300.00,04/11/2026\n";
    await page.goto("/transactions/imports/new");
    await page.waitForLoadState("networkidle");
    await pick(page, page, "Compte ou carte du relevé", /P12 Visa/);
    await expect(async () => {
      await page.locator('input[type="file"]').setInputFiles({ name: "p12-visa.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") });
      await expect(page.getByRole("button", { name: "Lire le fichier" })).toBeEnabled({ timeout: 2000 });
    }).toPass({ timeout: 20000 });
    await page.getByRole("button", { name: "Lire le fichier" }).click();
    for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Continuer" }).click();
    await expect(page.getByText("7. Classement")).toBeVisible();
    for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Continuer" }).click();
    const line = page.getByTestId("import-line").filter({ hasText: "P12 GUICHET AUTOMATIQUE" });
    await line.getByRole("button", { name: /P12 GUICHET AUTOMATIQUE/ }).click();
    await line.getByTestId("decide-later").click();
    await page.getByRole("button", { name: "Continuer" }).click();
    await page.getByRole("button", { name: "Continuer" }).click();
    await page.getByText("J’ai vérifié les lignes et leur impact ; appliquer cet import.").click();
    await page.getByRole("button", { name: "Appliquer l’import" }).click();
    await expect(page.getByTestId("detail-line").first()).toBeVisible();
    // the pending line: a cash withdrawal, to the wallet
    await page.goto("/transactions/imports");
    await page.getByTestId("pending-line-row").filter({ hasText: "P12 GUICHET AUTOMATIQUE" }).click();
    await expect(page.getByTestId("pending-line")).toContainText("P12 GUICHET AUTOMATIQUE");
    await page.waitForLoadState("networkidle");
    await pick(page, page, "Nature", /Retrait d’espèces/);
    await expect(page.getByTestId("withdrawal-help")).toContainText("n’est pas une dépense");
    await pick(page, page, "Vers le compte", /P12 Portefeuille/);
    await page.getByRole("button", { name: "Créer et rapprocher" }).click();
    await expect(page).toHaveURL(/\/transactions\/imports(#pending)?$/, { timeout: 30_000 });
    const [t] = await sql`select kind, amount, card_id, counter_account_id, method from fin.transactions where owner_id = ${owner()} and card_id = ${card!.id} and kind <> 'card_settlement'`;
    expect([t!.kind, num(t!.amount), t!.counter_account_id, t!.method]).toEqual(["transfer", 30000, wallet!.id, "card"]);
    // the wallet received the cash on the withdrawal's day; the account waits for the card's debit
    const legs = await sql`select s.account_id, s.status, s.date::text as date from fin.transaction_settlements s join fin.transactions t on t.id = s.transaction_id where t.owner_id = ${owner()} and t.card_id = ${card!.id} and t.kind = 'transfer' order by s.status`;
    expect(legs.map((l) => [l.account_id === wallet!.id ? "wallet" : "card", l.status])).toEqual([
      ["wallet", "confirmed"],
      ["card", "expected"],
    ]);
  });
});

test.describe("statement requirements", () => {
  test.skip(({ isMobile }) => !!isMobile, "desktop journey");

  test("the start of a card's requirement is moved explicitly; earlier months stay not applicable", async ({ page }) => {
    const { cardId } = await seed();
    await page.goto("/transactions/imports");
    // the date is typed once the page is interactive: typed into the server-rendered field, it would be reset by hydration
    await page.waitForLoadState("networkidle");
    const row = page.getByTestId("requirement").filter({ hasText: "P7 Visa" });
    await expect(row).toContainText("exigé depuis le");
    await row.getByLabel(/Date · P7 Visa/).fill("2026-10-01");
    await expect(row.getByLabel(/Date · P7 Visa/)).toHaveValue("2026-10-01");
    await row.getByRole("button", { name: "Exiger à partir du" }).click();
    await expect(row).toContainText("2026");
    await expect
      .poll(async () => (await sql`select "from"::text as f, "to" from fin.statement_requirements where owner_id = ${owner()} and source_key = ${"card:" + cardId}`).map((r) => [r.f, r.to]))
      .toEqual([["2026-10-01", null]]);
    // and back to November for the other journeys
    await sql`update fin.statement_requirements set "from" = '2026-11-01' where owner_id = ${owner()} and source_key = ${"card:" + cardId}`;
  });
});

test.describe("mobile", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile journeys");

  test("the imports page: coverage and history on a phone", async ({ page }) => {
    await seed();
    await page.goto("/transactions/imports");
    await expect(page.getByTestId("coverage")).toBeVisible();
    await expect(page.getByRole("link", { name: "Importer un relevé" })).toBeVisible();
  });
});
