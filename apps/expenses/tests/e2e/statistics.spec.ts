/**
 * Phase 8 journeys (Statistics, dashboard, custom analysis) on the real
 * app, signed in as the Clerk development test user, against the guarded
 * `e2e` database (synthetic data only). Figures are checked for
 * consistency in the PGlite tests; here: the screens, persistence of the
 * layout and choices (stored rows), drill-downs keeping the context,
 * saved and pinned analyses, strict privacy.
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
async function pick(scope: Page | Locator, page: Page, label: string, option: string | RegExp) {
  await scope.getByRole("button", { name: new RegExp(`${label}$`) }).first().click();
  await page.getByRole("option", { name: option }).first().click();
}
const prefs = async () => (await sql`select prefs from fin.user_preferences where owner_id = ${owner()}`)[0]?.prefs as Record<string, Record<string, unknown>> | undefined;

/** One synthetic purchase this month at a distinctive merchant (for the drill-down). */
async function seed() {
  let [m] = await sql`select id from fin.merchants where owner_id = ${owner()} and name = 'P8 Marché'`;
  if (!m) m = (await sql`insert into fin.merchants (owner_id, name, name_key) values (${owner()}, 'P8 Marché', 'p8 marche') returning id`)[0];
  const [cat] = await sql`select id from fin.categories where owner_id = ${owner()} and kind = 'expense' and archived_at is null order by position limit 1`;
  const [t] = await sql`select id from fin.transactions where owner_id = ${owner()} and merchant_id = ${m!.id}`;
  if (!t) {
    const today = new Date().toISOString().slice(0, 10);
    const [x] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, merchant_id) values (${owner()}, 'expense', ${today}, 3700, 'cash', ${m!.id}) returning id`;
    await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values (${owner()}, ${x!.id}, ${cat!.id}, 3700)`;
    await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values (${owner()}, ${x!.id}, ${today}, 3700, 'confirmed')`;
  }
  return { merchantId: m!.id as string };
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await page.goto("/transactions");
  await page.waitForLoadState("networkidle");
  // at least one recorded operation (without any, the overview shows its empty state — never 0)
  await seed();
  // each journey starts from the default layout and choices, visible figures
  await sql`insert into fin.user_preferences (owner_id, version, prefs) values (${owner()}, 2, '{}'::jsonb) on conflict (owner_id) do nothing`;
  await sql`update fin.user_preferences set prefs = (prefs - 'dashboard' - 'statistics') || jsonb_build_object('privacy', (prefs->'privacy') || '{"active":"visible"}'::jsonb) where owner_id = ${owner()}`;
});

test.describe("desktop", () => {
  test.skip(({ isMobile }) => !!isMobile, "desktop journeys");

  test("overview: the six default KPIs; a KPI opens the register with the period and its filter", async ({ page }) => {
    await page.goto("/statistics");
    const kpis = page.locator(".ov-kpis .ex-kpi");
    await expect(kpis).toHaveCount(6);
    await expect(kpis.nth(0)).toContainText("Dépenses nettes");
    await expect(kpis.nth(5)).toContainText("Liquidités disponibles");
    await kpis.nth(1).click();
    await expect(page).toHaveURL(/\/transactions\?from=\d{4}-\d{2}-01&to=\d{4}-\d{2}-\d{2}&perspective=purchase&kinds=income/);
  });

  test("QA-FINAL-05 — the net expenses KPI and its register tell the same figure: the register states its contribution to net expenses", async ({ page }) => {
    await page.goto("/statistics");
    const net = page.locator(".ov-kpis .ex-kpi").nth(0);
    // whole shekels on the KPI, agorot in the register: compared on the shekel (± 1 for the rounding)
    const shekels = (text: string) => Number(text.replace(/[\u00a0\u202f\s]/g, "").split(",")[0]!.replace(/[^\d]/g, ""));
    const value = shekels(await net.locator(".ex-amt").first().innerText());
    await net.click();
    await expect(page).toHaveURL(/kinds=expense%2Cinstallment%2Crefund%2Creimbursement%2Cloan_pay%2Cdebt_pay/);
    const footer = page.getByTestId("register-net-expense");
    await expect(footer).toBeVisible();
    expect(Math.abs(shekels(await footer.locator(".ex-amt").first().innerText()) - value)).toBeLessThanOrEqual(1);
  });

  test("customising is stored on the account: hide a widget, add a KPI, reload, reset", async ({ page }) => {
    await page.goto("/statistics");
    await page.getByRole("button", { name: "Personnaliser" }).click();
    await page.getByRole("button", { name: "Masquer · Épargne" }).click();
    await expect.poll(async () => ((await prefs())?.dashboard?.hidden as string[] | undefined) ?? []).toContain("savings");
    await page.locator("label").filter({ hasText: /^Dette restante$/ }).click();
    await expect.poll(async () => ((await prefs())?.dashboard?.kpis as string[] | undefined) ?? []).toContain("debt");
    await page.reload();
    await expect(page.locator('[data-w="savings"]')).toHaveCount(0);
    await expect(page.locator(".ov-kpis .ex-kpi")).toHaveCount(7);
    await page.getByRole("button", { name: "Personnaliser" }).click();
    await page.getByRole("button", { name: "Réinitialiser le tableau de bord" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Réinitialiser" }).click();
    await expect.poll(async () => (await prefs())?.dashboard?.kpis).toEqual(["net", "income", "budget", "savings", "flow", "liquidity"]);
    await expect(page.locator('[data-w="savings"]')).toHaveCount(1);
  });

  test("the period travels with the sub-tabs and is remembered", async ({ page }) => {
    await page.goto("/statistics");
    await pick(page, page, "Période", "Mois précédent");
    await expect(page).toHaveURL(/period=prev_month/);
    await page.getByRole("link", { name: "Dépenses", exact: true }).click();
    await expect(page).toHaveURL(/\/statistics\/expenses\?period=prev_month/);
    await expect.poll(async () => (await prefs())?.statistics?.period).toBe("prev_month");
    await page.goto("/statistics/trends");
    await expect(page.getByText("Tendances mensuelles")).toBeVisible();
  });

  test("expenses: a breakdown segment opens exactly its records in the register", async ({ page }) => {
    const { merchantId } = await seed();
    await page.goto("/statistics/expenses?period=month&compare=prev&perspective=purchase");
    await pick(page, page, "Par", "Commerçant");
    await page.getByRole("link", { name: /P8 Marché/ }).first().click();
    await expect(page).toHaveURL(new RegExp(`merchant=${merchantId}`));
    await expect(page.getByText("P8 Marché").first()).toBeVisible();
  });

  test("analysis: saved and pinned at the top of the dashboard; deleting it removes the widget, never a transaction", async ({ page }) => {
    await seed();
    const before = Number((await sql`select count(*)::int as n from fin.transactions where owner_id = ${owner()}`)[0]!.n);
    await sql`delete from fin.saved_views where owner_id = ${owner()} and scope = 'analysis' and name like 'P8 %'`;
    await page.goto("/statistics/analysis");
    await pick(page, page, "Dimension", "Commerçant");
    await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox").fill("P8 Par commerçant");
    await dialog.getByRole("button", { name: "Enregistrer" }).click();
    await expect.poll(async () => (await sql`select pinned from fin.saved_views where owner_id = ${owner()} and scope = 'analysis' and name = 'P8 Par commerçant'`)[0]?.pinned).toBe(true);
    await page.goto("/statistics");
    await expect(page.locator(".ex-dash > section").first()).toContainText("P8 Par commerçant");
    await page.goto("/statistics/analysis");
    await page.getByRole("button", { name: "Supprimer" }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Supprimer" }).click();
    await expect.poll(async () => (await sql`select count(*)::int as n from fin.saved_views where owner_id = ${owner()} and scope = 'analysis' and name = 'P8 Par commerçant'`)[0]!.n).toBe(0);
    expect(((await prefs())?.dashboard?.order as string[]).some((k) => k.startsWith("pin:"))).toBe(false);
    expect(Number((await sql`select count(*)::int as n from fin.transactions where owner_id = ${owner()}`)[0]!.n)).toBe(before);
  });

  test("strict privacy: no figure in KPIs, charts masked, rendered by the server", async ({ page }) => {
    await sql`update fin.user_preferences set prefs = jsonb_set(prefs, '{privacy}', (prefs->'privacy') || '{"active":"strict","eyeLevel":"strict","start":"last"}'::jsonb) where owner_id = ${owner()}`;
    await page.goto("/statistics");
    await expect(page.locator("html")).toHaveAttribute("data-privacy", "strict");
    for (const v of await page.locator(".ov-kpis .ex-kpi__value").allInnerTexts()) expect(v).not.toMatch(/\d/);
    await page.goto("/statistics/expenses");
    const plot = page.locator(".ex-chart-plot").first();
    if (await plot.count()) await expect(plot.locator("> *").first()).toBeHidden();
    await sql`update fin.user_preferences set prefs = jsonb_set(prefs, '{privacy}', (prefs->'privacy') || '{"active":"visible","eyeLevel":"standard"}'::jsonb) where owner_id = ${owner()}`;
  });
});

test.describe("mobile", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile journeys");

  test("overview, finances and projections on a phone", async ({ page }) => {
    await page.goto("/statistics");
    await expect(page.locator(".ov-kpis .ex-kpi")).toHaveCount(6);
    await page.goto("/statistics/finances");
    await expect(page.getByText("Position nette")).toBeVisible();
    await page.goto("/statistics/projections");
    await expect(page.getByTestId("projection-banner")).toBeVisible();
    await expect(page.getByTestId("projection-table")).toBeVisible();
  });
});
