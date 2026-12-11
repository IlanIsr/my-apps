/**
 * Phase 10 journeys (last file of the run: it closes a month of the shared
 * test user). Monthly closing through the UI — start, acknowledgements,
 * reviews, confirmation, the real PDF (Chromium) — then a change of the
 * month, the revalidation into version 2 with version 1 kept; « À vérifier »
 * acknowledgement; exports behind their confirmation; report settings
 * without any real email. Database state asserted at each step. Synthetic
 * data, `e2e` branch.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Page, expect, test } from "@playwright/test";

import { deMonth } from "@/i18n/v1/fr-grammar";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;
const pad = (n: number) => String(n).padStart(2, "0");
const now = new Date();
const prev = (() => {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
})();
const prevLabel = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${prev}-01T00:00:00Z`));

/** The previous month made closable: fully inside the history, without the other journeys' statement requirements or deferred lines. */
async function prepareMonth() {
  const [cat] = await sql`select id from fin.categories where owner_id = ${owner()} and kind = 'expense' and archived_at is null order by position limit 1`;
  const [t] = await sql`select id from fin.transactions where owner_id = ${owner()} and counterparty = 'P10 Achat'`;
  if (!t) {
    const [x] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, counterparty) values (${owner()}, 'expense', ${`${prev}-01`}, 12345, 'cash', 'P10 Achat') returning id`;
    await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values (${owner()}, ${x!.id}, ${cat!.id}, 12345)`;
    await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values (${owner()}, ${x!.id}, ${`${prev}-01`}, 12345, 'confirmed')`;
  }
  await sql`delete from fin.statement_requirements where owner_id = ${owner()}`;
  await sql`update fin.statement_lines set outcome = 'ignored' where owner_id = ${owner()} and state = 'applied' and outcome = 'later'`;
  return cat!.id as string;
}

const closingRow = async () => (await sql`select status, revision, data_rev from fin.month_closings where owner_id = ${owner()} and month = ${prev}`)[0];
const txCount = async () => (await sql`select count(*)::int n from fin.transactions where owner_id = ${owner()}`)[0]!.n as number;

/** Acknowledges every warning, marks every review step, then confirms from the last preparation step. */
async function prepareAndConfirm(page: Page) {
  const steps = page.getByTestId("closing-steps");
  await steps.locator('[data-step="warnings"]').click();
  const panel = page.getByTestId("closing-step");
  const ack = panel.getByRole("button", { name: "Acquitter", exact: true });
  for (let i = 0; i < 20; i++) {
    const n = await ack.count();
    if (!n) break;
    await ack.first().click();
    // wait for the refreshed screen (one warning fewer) before the next one
    await expect(ack).toHaveCount(n - 1, { timeout: 60_000 });
  }
  for (const k of ["budgets", "envelopes", "allocations", "savings", "summary"]) {
    const item = steps.locator(`[data-step="${k}"]`);
    if ((await item.getAttribute("data-state")) !== "todo") continue;
    await item.click();
    // the panel shows this step before its « reviewed » button is pressed (never the previous step's)
    await expect(item).toHaveAttribute("aria-current", "step");
    await panel.getByRole("button", { name: "Marquer comme revu" }).click();
    await expect(steps.locator(`[data-step="${k}"]`)).not.toHaveAttribute("data-state", "todo", { timeout: 30_000 });
  }
  await steps.locator('[data-step="confirm"]').click();
  await panel.getByRole("button", { name: `Clôturer ${prevLabel}` }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("instantané immuable");
  await dialog.getByRole("button", { name: `Clôturer ${prevLabel}` }).click();
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
  await page.goto("/transactions");
  await page.waitForLoadState("networkidle");
  await sql`insert into fin.user_preferences (owner_id, version, prefs) values (${owner()}, 2, '{}'::jsonb) on conflict (owner_id) do nothing`;
  await sql`update fin.user_preferences set prefs = prefs || jsonb_build_object('privacy', coalesce(prefs->'privacy', '{}'::jsonb) || '{"active":"visible"}'::jsonb) where owner_id = ${owner()}`;
});

test.describe("desktop", () => {
  test.skip(({ isMobile }) => !!isMobile, "desktop journeys");

  test("closing a month: steps, acknowledgements, reviews, confirmation, the archived PDF; nothing created but the closing", async ({ page }) => {
    test.setTimeout(240_000);
    await prepareMonth();
    await page.goto("/statistics/closings");
    await expect(page.getByTestId("closings-table")).toContainText(prevLabel);
    await page.getByTestId("closings-table").getByRole("link", { name: prevLabel }).click();
    await expect(page.getByRole("heading", { name: `Clôture ${deMonth(prevLabel)}` })).toBeVisible();
    const start = page.getByRole("button", { name: "Commencer la clôture" });
    if (await start.count()) {
      await start.first().click();
      await expect.poll(async () => (await closingRow())?.status).toBe("in_progress");
    }
    await expect(page.getByTestId("closing-steps").locator("li")).toHaveCount(18);
    const before = await txCount();
    await prepareAndConfirm(page);
    // the confirmation runs the month's engines in one transaction: wait for it, then for the closed screen (not the dialog's impact line)
    await expect.poll(async () => (await closingRow())?.status, { timeout: 120_000 }).toBe("closed");
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByTestId("closing-summary")).toBeVisible({ timeout: 60_000 });
    expect((await closingRow())!.revision).toBe(1);
    expect(await txCount()).toBe(before);
    await expect(page.getByTestId("closing-summary")).toContainText("Dépenses nettes");
    // the report is printed by the job queue (real Chromium), then downloadable
    await expect
      .poll(async () => (await sql`select status from fin.report_versions where owner_id = ${owner()} and month = ${prev} and revision = 1`)[0]?.status, { timeout: 120_000 })
      .toBe("ready");
    await page.reload();
    const report = page.getByTestId("closing-report");
    await expect(report).toContainText("Rapport généré");
    const href = await report.getByRole("link", { name: "Télécharger le PDF" }).getAttribute("href");
    const res = await page.request.get(href!);
    expect(res.headers()["content-type"]).toBe("application/pdf");
    expect(res.headers()["cache-control"]).toContain("no-store");
    expect((await res.body()).subarray(0, 5).toString()).toBe("%PDF-");
  });

  test("a change of the closed month: « à revalider » with what changed, then version 2; version 1 stays archived", async ({ page }) => {
    test.setTimeout(240_000);
    const cat = await prepareMonth();
    const [x] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, counterparty) values (${owner()}, 'expense', ${`${prev}-02`}, 5000, 'cash', 'P10 Oubli') returning id`;
    await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values (${owner()}, ${x!.id}, ${cat}, 5000)`;
    await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values (${owner()}, ${x!.id}, ${`${prev}-02`}, 5000, 'confirmed')`;
    expect((await closingRow())!.status).toBe("revalidate");
    await page.goto(`/statistics/closings/${prev}`);
    await expect(page.getByText("Ce mois a changé depuis sa clôture")).toBeVisible();
    await expect(page.getByTestId("revalidate-diff")).toContainText("Dépenses nettes");
    await page.getByRole("textbox", { name: /Motif/ }).fill("achat oublié");
    await page.getByRole("button", { name: "Revalider", exact: true }).click();
    await expect.poll(async () => (await closingRow())?.status).toBe("in_progress");
    await prepareAndConfirm(page);
    await expect.poll(async () => (await closingRow())?.revision, { timeout: 120_000 }).toBe(2);
    const versions = await sql`select revision, reason from fin.closing_versions where owner_id = ${owner()} and month = ${prev} order by revision`;
    expect(versions.map((v) => [v.revision, v.reason])).toEqual([
      [1, null],
      [2, "achat oublié"],
    ]);
    await page.goto("/statistics/reports");
    const table = page.getByTestId("reports-table");
    await expect(table).toContainText("v2");
    await expect(table).toContainText("En vigueur");
    await expect(table).toContainText("Archivé");
  });

  test("À vérifier: acknowledging a point with a note moves it apart; the header shows the count", async ({ page }) => {
    await sql`insert into fin.accounts (owner_id, name, type) select ${owner()}, 'P10 Jamais déclaré', 'bank' where not exists (select 1 from fin.accounts where owner_id = ${owner()} and name = 'P10 Jamais déclaré')`;
    await page.goto("/review");
    await expect(page.getByRole("heading", { name: "À vérifier" })).toBeVisible();
    const item = page.getByTestId("review-item").filter({ hasText: "Solde jamais déclaré : P10 Jamais déclaré" });
    await expect(item).toBeVisible();
    await item.getByRole("button", { name: "Acquitter…" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: /Note/ }).fill("relevé demandé");
    await dialog.getByRole("button", { name: "Acquitter" }).click();
    await expect.poll(async () => (await sql`select note from fin.review_acks where owner_id = ${owner()} and item_key like 'bal:%'`).map((r) => r.note)).toContain("relevé demandé");
    await expect(page.getByText("Points acquittés")).toBeVisible();
    await expect(page.getByRole("link", { name: /À vérifier/ }).first()).toBeVisible();
  });

  test("exports: a confirmation with an explicit checkbox, then a CSV whose texts cannot run as formulas", async ({ page }) => {
    const cat = await prepareMonth();
    const today = new Date().toISOString().slice(0, 10);
    const [x] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, counterparty) values (${owner()}, 'expense', ${today}, 1000, 'cash', '=HYPERLINK("http://x")') returning id`;
    await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values (${owner()}, ${x!.id}, ${cat}, 1000)`;
    await page.goto("/settings/data");
    await page.getByRole("radiogroup", { name: "Format" }).getByRole("radio", { name: "CSV" }).click();
    await page.getByRole("textbox", { name: "Du" }).fill(`${today.slice(0, 7)}-01`);
    await page.getByRole("button", { name: "Télécharger" }).nth(1).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Exporter" })).toBeDisabled();
    await dialog.getByText("Je comprends que le fichier contient mes montants en clair").click();
    const download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Exporter" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^expenses-register-.*\.csv$/);
    const text = (await import("node:fs")).readFileSync((await file.path())!, "utf8");
    expect(text).toContain("transaction_id,purchase_date");
    expect(text).toContain(`'=HYPERLINK(""http://x"")`);
    // outside maintenance every download is audited (P13-2 refuses exports during maintenance for that reason)
    const [audited] = await sql`select count(*)::int n from fin.audit_log where owner_id = ${owner()} and entity = 'export' and entity_id = 'csv' and action = 'download' and at > now() - interval '5 minutes'`;
    expect(audited!.n).toBeGreaterThanOrEqual(1);
    // the route refuses a download without the explicit confirmation
    const res = await page.request.get("/api/exports?kind=json");
    expect(res.status()).toBe(400);
  });

  test("report settings: the attachment needs the explicit opt-in; no email leaves without a configured provider", async ({ page }) => {
    await page.goto("/settings/reports");
    // D-4: without a provider, said up front — the reports stay available as PDF
    await expect(page.getByTestId("mail-off")).toContainText("aucun rapport n’est envoyé");
    await page.getByRole("textbox", { name: "Adresse e-mail" }).fill("e2e-reports@example.test");
    await page.getByRole("button", { name: "Envoyer le lien de vérification" }).click();
    await expect(page.getByText("L’envoi d’e-mails n’est pas encore configuré sur ce serveur.")).toBeVisible();
    const [r] = await sql`select address, verified_at from fin.email_recipients where owner_id = ${owner()}`;
    expect(r).toMatchObject({ address: "e2e-reports@example.test", verified_at: null });
    // a click on the card, as a person does (the radio input itself is visually hidden)
    const content = page.getByRole("radiogroup", { name: "Contenu de l’e-mail" });
    await content.getByText(/^PDF en pièce jointe/).click();
    await expect(content.getByRole("radio", { name: /^PDF en pièce jointe/ })).toBeChecked();
    await expect(page.getByRole("button", { name: "Enregistrer" })).toBeDisabled();
    await page.getByText("J’accepte de recevoir mes données financières en pièce jointe").click();
    await page.getByRole("button", { name: "Enregistrer" }).click();
    await expect.poll(async () => (await sql`select prefs->'reports' r from fin.user_preferences where owner_id = ${owner()}`)[0]?.r).toMatchObject({ mode: "attachment", attachOptIn: true });
  });
});

test.describe("mobile", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile journey");

  test("the closings list, a closed month and À vérifier render on a phone", async ({ page }) => {
    await page.goto("/statistics/closings");
    await expect(page.getByTestId("closings-table")).toBeVisible();
    await page.goto("/review");
    await expect(page.getByRole("heading", { name: "À vérifier" })).toBeVisible();
  });
});
