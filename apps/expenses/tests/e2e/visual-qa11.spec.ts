/**
 * Opt-in « after » screenshots of the screens corrected in D-031 (Phase 11
 * final acceptance), on synthetic data — not assertions. Run with
 * `VISUAL_DIR=<folder> npx playwright test tests/e2e/visual-qa11.spec.ts --project=desktop`.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Page, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const dir = process.env.VISUAL_DIR;
/** Review captures are read by people and agents, never compared pixel by pixel: JPEG, one image pixel per CSS pixel. */
const capture = (name: string) => ({ path: `${dir}/${name}.jpg`, type: "jpeg" as const, quality: 75, scale: "css" as const });
const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;

async function prefs(locale: "fr" | "he", privacy: "visible" | "strict" = "visible") {
  await sql`insert into fin.user_preferences (owner_id, version, prefs) values (${owner()}, 2, '{}'::jsonb) on conflict (owner_id) do nothing`;
  await sql`update fin.user_preferences set prefs = (prefs - 'dashboard') || ${JSON.stringify({ locale, theme: "light" })}::jsonb || jsonb_build_object('privacy', coalesce(prefs->'privacy', '{}'::jsonb) || ${JSON.stringify({ active: privacy, eyeLevel: privacy === "strict" ? "strict" : "standard", start: "last" })}::jsonb) where owner_id = ${owner()}`;
}
async function shot(page: Page, name: string, width: number, path?: string) {
  await page.setViewportSize({ width, height: width < 720 ? 800 : 900 });
  if (path) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
  }
  await page.waitForTimeout(300);
  await page.screenshot({ ...capture(name), fullPage: !path?.includes("transactions") });
}

test.describe.configure({ mode: "serial" });
test.skip(!dir, "set VISUAL_DIR to capture screenshots");
test.skip(({ isMobile }) => !!isMobile, "widths are set explicitly");

test("D-031 after screenshots", async ({ page }) => {
  test.setTimeout(300_000);
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
  await page.goto("/statistics");
  const o = owner();
  // synthetic merchant with long names and figures
  const [m] = await sql`insert into fin.merchants (owner_id, name, name_key, kind) values (${o}, 'Supermarché fictif au nom très long', 'supermarche fictif au nom tres long', 'supermarket') on conflict do nothing returning id`;
  if (m) {
    const [c] = await sql`select id from fin.categories where owner_id = ${o} and default_key = 'groceries'`;
    for (const [d, a] of [["2026-11-03", 25000], ["2026-11-20", 13460]] as const) {
      const [t] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, merchant_id) values (${o}, 'expense', ${d}, ${a}, 'cash', ${m.id}) returning id`;
      await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values (${o}, ${t!.id}, ${c!.id}, ${a})`;
      await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values (${o}, ${t!.id}, ${d}, ${a}, 'confirmed')`;
    }
    await sql`insert into fin.audit_log (owner_id, entity, entity_id, action, before, after, origin, months) values (${o}, 'transaction', 'x', 'update', ${JSON.stringify({ transaction: { amount: 15000 }, allocations: [{ amount: 15000 }] })}::jsonb, ${JSON.stringify({ transaction: { amount: 15100 }, allocations: [{ amount: 15100 }] })}::jsonb, 'user', '{2026-11}')`;
  }
  await prefs("fr");
  // quick entry: litres without a category (FIN-005 / UI-043), dialog width and footer (UI-019), desktop then phone
  for (const [w, n] of [[1440, "qa11-quick-entry-litres-1440"], [360, "qa11-quick-entry-litres-360"]] as const) {
    await page.setViewportSize({ width: w, height: w < 720 ? 800 : 900 });
    await page.goto("/transactions");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Ajouter" }).last().click();
    const d = page.getByRole("dialog");
    await d.getByRole("button", { name: "Litres" }).click();
    await d.getByLabel("Quantité (L)").fill("32,5");
    await d.getByLabel("Prix par litre").fill("7,05");
    await d.getByRole("radio", { name: /Espèces/ }).click();
    await shot(page, n, w);
    if (w === 360) {
      await d.getByRole("button", { name: "Autre…" }).click();
      await shot(page, "qa11-other-operations-menu-360", w);
      await page.keyboard.press("Escape");
    }
    await page.keyboard.press("Escape");
  }
  // responsive toolbars and merchant rows (UI-041 / UI-044), French and Hebrew
  await shot(page, "qa11-statistics-toolbar-360-fr", 360, "/statistics");
  await shot(page, "qa11-commerce-merchants-360-fr", 360, "/commerce/stores");
  await prefs("he");
  await shot(page, "qa11-statistics-toolbar-360-he", 360, "/statistics");
  await shot(page, "qa11-commerce-merchants-360-he", 360, "/commerce/stores");
  // history in strict privacy (QA11-01 / QA11-11)
  await prefs("fr", "strict");
  await shot(page, "qa11-history-strict-1440", 1440, "/settings/history");
  await prefs("fr");
  // exports (UI-039 / UI-040), page-not-found (QA11-05)
  await shot(page, "qa11-data-exports-1440", 1440, "/settings/data");
  await shot(page, "qa11-not-found-1440", 1440, "/transactions/qa11-page-inexistante");
  await shot(page, "qa11-receipt-editor-320", 320, "/commerce/receipts/new");
});
