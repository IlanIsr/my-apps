/**
 * Final independent QA corrections (QA-FINAL-01 … 03) on the guarded `e2e` database, synthetic data only:
 * an expected debit due today stays in the projection, marked; reconciliation is offered only where a personal
 * movement exists; the projection page has one main heading.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { expect, test } from "@playwright/test";

import { addDays, financialToday } from "../../domain/dates";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;

/**
 * An account declared yesterday; a 300 debit expected today; a purchase paid by another person; one paid from the account.
 * « Today » is the application's: the financial calendar's date (Asia/Jerusalem), which differs from the UTC date
 * between midnight and the UTC midnight. Names start with `E2E ` so that other journeys' assertions skip them.
 */
async function seed() {
  const today = financialToday();
  const yesterday = addDays(today, -1);
  let [acc] = await sql`select id from fin.accounts where owner_id = ${owner()} and name = 'E2E QF Banque'`;
  if (!acc) acc = (await sql`insert into fin.accounts (owner_id, name, type) values (${owner()}, 'E2E QF Banque', 'bank') returning id`)[0];
  await sql`insert into fin.balance_snapshots (owner_id, account_id, date, amount, source) select ${owner()}, ${acc!.id}, ${yesterday}, 500000, 'manual' where not exists (select 1 from fin.balance_snapshots where owner_id = ${owner()} and account_id = ${acc!.id})`;
  const [cat] = await sql`select id from fin.categories where owner_id = ${owner()} and kind = 'expense' and archived_at is null order by position limit 1`;
  const make = async (counterparty: string, funding: "personal" | "third_party", settled: boolean) => {
    const [t] = await sql`select id from fin.transactions where owner_id = ${owner()} and counterparty = ${counterparty}`;
    if (t) return t.id as string;
    const [x] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, account_id, counterparty, funding) values (${owner()}, 'expense', ${yesterday}, 30000, ${funding === "personal" ? "bank" : null}, ${funding === "personal" ? acc!.id : null}, ${counterparty}, ${funding}) returning id`;
    await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values (${owner()}, ${x!.id}, ${cat!.id}, 30000)`;
    if (settled) await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, account_id) values (${owner()}, ${x!.id}, ${today}, 30000, 'expected', ${acc!.id})`;
    return x!.id as string;
  };
  return { due: await make("QF Débit du jour", "personal", true), third: await make("QF Payé par un tiers", "third_party", false) };
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
  await page.goto("/transactions");
  await page.waitForLoadState("networkidle");
});

test.describe("final QA corrections", () => {
  test.skip(({ isMobile }) => !!isMobile, "desktop journeys");

  test("QA-FINAL-03 / 01 — one main heading; a debit expected today stays in the rest of the month, marked « due today »", async ({ page }) => {
    await seed();
    await page.goto("/statistics/projections");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1, name: "Projections de trésorerie" })).toBeVisible();
    // the first column is the rest of the current month (or the next month on a month's last day): the due debit is in it
    await page.getByTestId("projection-table").locator("thead button").first().click();
    const detail = page.getByTestId("projection-detail");
    await expect(detail.getByRole("link", { name: /QF Débit du jour/ })).toContainText("dû aujourd’hui");
  });

  test("QA-FINAL-02 — « Rapprocher avec un relevé » for a purchase paid from the account, never for one another person paid", async ({ page }) => {
    const { due, third } = await seed();
    await page.goto(`/transactions?open=${due}`);
    await expect(page.getByTestId("detail-actions")).toBeVisible();
    await expect(page.getByRole("link", { name: "Rapprocher avec un relevé" })).toBeVisible();
    await page.goto(`/transactions?open=${third}`);
    await expect(page.getByTestId("detail-actions")).toBeVisible();
    await expect(page.getByRole("link", { name: "Rapprocher avec un relevé" })).toHaveCount(0);
  });
});
