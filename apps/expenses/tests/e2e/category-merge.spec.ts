/**
 * SET-06 in the screen: merging two budgeted categories needs an explicit
 * budget decision (nothing preselected, confirmation blocked until then), the
 * resulting budget is shown before confirming, and the database holds what
 * was shown. Synthetic data, `e2e` branch.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;

async function category(name: string, amount: number) {
  const [pos] = await sql`select coalesce(max(position), 0) + 1 as p from fin.categories where owner_id = ${owner()}`;
  const [c] = await sql`insert into fin.categories (owner_id, kind, name, icon, position) values (${owner()}, 'expense', ${name}, 'tag', ${pos!.p}) returning id`;
  const [b] = await sql`insert into fin.budgets (owner_id, category_id) values (${owner()}, ${c!.id}) returning id`;
  await sql`insert into fin.budget_versions (owner_id, budget_id, effective_month, amount, pace) values (${owner()}, ${b!.id}, '2026-01', ${amount}, 'linear')`;
  return c!.id as string;
}

test("two budgeted categories: the budget is chosen explicitly, shown, then written", async ({ page, isMobile }) => {
  test.skip(!!isMobile, "desktop journey");
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
  await page.goto("/settings/categories");
  await page.waitForLoadState("networkidle");
  const tag = Date.now() % 100000;
  const a = await category(`CM Source ${tag}`, 30000);
  const b = await category(`CM Cible ${tag}`, 50000);
  await page.reload();

  await page.locator(`[data-cat="${a}"]`).getByRole("button", { name: "Fusionner" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator(".ex-trigger").first().click();
  await page.getByRole("option", { name: `CM Cible ${tag}`, exact: true }).click();
  const budget = dialog.getByTestId("merge-budget");
  await expect(budget).toHaveAttribute("data-situation", "conflict");
  // nothing preselected; the merge cannot be confirmed yet
  const group = budget.getByRole("radiogroup", { name: "Budgets" });
  for (const r of await group.getByRole("radio").all()) await expect(r).not.toBeChecked();
  await expect(dialog.getByText("Faites les choix demandés ci-dessus pour pouvoir fusionner.")).toBeVisible();
  await dialog.getByText(/^Je confirme la fusion/).click();
  const confirm = dialog.getByRole("button", { name: "Fusionner", exact: true });
  await expect(confirm).toBeDisabled();

  await group.getByText("Additionner les deux budgets").click();
  await expect(dialog.getByTestId("merge-budget-result")).toContainText("800,00");
  await expect(dialog.getByTestId("merge-budget-total")).not.toContainText("calculé après votre choix");
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(dialog).toBeHidden();

  const month = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);
  const vs = await sql`select v.effective_month, v.amount::int as amount from fin.budget_versions v join fin.budgets b on b.id = v.budget_id where b.category_id = ${b} order by 1`;
  expect(vs.map((v) => [v.effective_month, v.amount])).toEqual([["2026-01", 50000], [month, 80000]]);
  const [src] = await sql`select archived_at is not null as archived from fin.budgets where category_id = ${a}`;
  expect(src!.archived).toBe(true);
});
