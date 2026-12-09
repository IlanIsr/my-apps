/**
 * Phase 9 journeys: the projection screen from the shared engine (starting
 * point, monthly table, month detail linked to its sources, horizon and
 * scenario), Settings › Projections (validated, stored, only projections
 * change), and nothing written by projecting. Synthetic data, `e2e` branch.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** A liquid account declared today and one recorded purchase debited on the 5th of next month. */
async function seed() {
  let [acc] = await sql`select id from fin.accounts where owner_id = ${owner()} and name = 'P9 Banque'`;
  if (!acc) acc = (await sql`insert into fin.accounts (owner_id, name, type) values (${owner()}, 'P9 Banque', 'bank') returning id`)[0];
  const today = iso(new Date());
  await sql`insert into fin.balance_snapshots (owner_id, account_id, date, amount, source) select ${owner()}, ${acc!.id}, ${today}, 100000, 'manual' where not exists (select 1 from fin.balance_snapshots where owner_id = ${owner()} and account_id = ${acc!.id})`;
  const [cat] = await sql`select id from fin.categories where owner_id = ${owner()} and kind = 'expense' and archived_at is null order by position limit 1`;
  const n = new Date();
  const debit = iso(new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 5)));
  const [t] = await sql`select id from fin.transactions where owner_id = ${owner()} and counterparty = 'P9 Achat différé'`;
  if (!t) {
    const [x] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, account_id, counterparty) values (${owner()}, 'expense', ${today}, 20000, 'bank', ${acc!.id}, 'P9 Achat différé') returning id`;
    await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values (${owner()}, ${x!.id}, ${cat!.id}, 20000)`;
    await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, account_id) values (${owner()}, ${x!.id}, ${debit}, 20000, 'expected', ${acc!.id})`;
    return { tx: x!.id as string, debit };
  }
  return { tx: t.id as string, debit };
}
const counts = async () => (await sql`select (select count(*)::int from fin.transactions where owner_id = ${owner()}) t, (select count(*)::int from fin.balance_snapshots where owner_id = ${owner()}) b`)[0];

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
  await page.goto("/transactions");
  await page.waitForLoadState("networkidle");
  await sql`insert into fin.user_preferences (owner_id, version, prefs) values (${owner()}, 2, '{}'::jsonb) on conflict (owner_id) do nothing`;
  await sql`update fin.user_preferences set prefs = (prefs - 'projection') || jsonb_build_object('privacy', coalesce(prefs->'privacy', '{}'::jsonb) || '{"active":"visible"}'::jsonb) where owner_id = ${owner()}`;
});

test.describe("desktop", () => {
  test.skip(({ isMobile }) => !!isMobile, "desktop journeys");

  test("the projection: starting point, a recorded debit in its month linked to its transaction, horizon and scenario; nothing written", async ({ page }) => {
    const { tx } = await seed();
    const before = await counts();
    await page.goto("/statistics/projections");
    await expect(page.getByTestId("projection-banner")).toContainText("estimations");
    await expect(page.getByText("P9 Banque").first()).toBeVisible();
    // the month of the debit: its detail lists the recorded purchase, linked to it
    const table = page.getByTestId("projection-table");
    await table.locator("thead button").nth(1).click();
    const detail = page.getByTestId("projection-detail");
    await expect(detail.getByRole("link", { name: /P9 Achat différé/ })).toHaveAttribute("href", `/transactions?open=${tx}`);
    // horizon and scenario travel in the URL
    await page.getByRole("radiogroup", { name: "Horizon" }).getByRole("radio", { name: "3 mois" }).click();
    await expect(page).toHaveURL(/h=3/);
    await expect(table.locator("thead button")).toHaveCount(4);
    await page.getByRole("radiogroup", { name: "Scénario" }).getByRole("radio", { name: "Prudent" }).click();
    await expect(page).toHaveURL(/scenario=conservative/);
    await expect(page.getByTestId("projection-assumptions")).toContainText("+12");
    expect(await counts()).toEqual(before);
  });

  test("Settings › Projections: validated whole percentages, stored, applied to the projection only", async ({ page }) => {
    await seed();
    const before = await counts();
    await page.goto("/settings/projections");
    const realistic = page.getByRole("textbox", { name: "Réaliste" }).first();
    await realistic.fill("150");
    await expect(page.getByText("Pourcentages : nombres entiers entre −99 et 99.")).toBeVisible();
    await realistic.fill("5");
    await page.getByRole("button", { name: "Enregistrer" }).click();
    await expect
      .poll(async () => ((await sql`select prefs from fin.user_preferences where owner_id = ${owner()}`)[0]?.prefs as { projection?: { variable?: { realistic?: number } } })?.projection?.variable?.realistic)
      .toBe(5);
    await page.goto("/statistics/projections?scenario=realistic");
    await expect(page.getByTestId("projection-assumptions")).toContainText("+5");
    expect(await counts()).toEqual(before);
  });
});
