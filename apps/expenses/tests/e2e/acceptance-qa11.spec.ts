/**
 * Phase 11 final acceptance corrections — the findings of the independent
 * acceptance campaign, replayed on the real app (signed in as the Clerk
 * development test user, synthetic data on the guarded `e2e` branch), with
 * the database and the geometry checked, not only the text on screen.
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

/** Preferences of the test user (locale, theme, privacy), written before a page loads. */
async function prefs(p: { locale?: "fr" | "en" | "he"; theme?: "light" | "dark"; privacy?: "visible" | "standard" | "strict" }) {
  const privacy = p.privacy ?? "visible";
  const patch = { locale: p.locale ?? "fr", theme: p.theme ?? "light" };
  await sql`insert into fin.user_preferences (owner_id, version, prefs) values (${owner()}, 1, '{}'::jsonb) on conflict (owner_id) do nothing`;
  await sql`update fin.user_preferences set prefs = (prefs - 'dashboard') || ${JSON.stringify(patch)}::jsonb || jsonb_build_object('privacy', coalesce(prefs->'privacy', '{}'::jsonb) || ${JSON.stringify({ active: privacy, eyeLevel: privacy === "strict" ? "strict" : "standard", start: "last" })}::jsonb) where owner_id = ${owner()}`;
}

const dialog = (page: Page) => page.getByRole("dialog", { name: /opération/ });
async function openAdd(page: Page) {
  await page.getByRole("button", { name: "Ajouter", exact: true }).first().click();
  await expect(dialog(page).getByText("Ce que cette opération change")).toBeVisible();
}
async function pick(scope: Page | Locator, page: Page, label: string, option: string) {
  await scope.getByRole("button", { name: new RegExp(`${label}$`) }).first().click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await prefs({});
});

test.afterAll(async () => {
  await prefs({});
});

test.describe("desktop", () => {
  test.skip(({ isMobile }) => !!isMobile, "desktop journeys");

  test("QA11-01 / QA11-10 / QA11-11 — strict privacy: no amount anywhere in the history, at any depth; no fingerprint; readable labels", async ({ page }) => {
    const o = owner();
    const tx = { id: "11111111-1111-4111-8111-111111111111", amount: 15000, date: "2026-11-05", note: "QA11 note" };
    await sql`insert into fin.audit_log (owner_id, entity, entity_id, action, before, after, origin, months) values
      (${o}, 'transaction', ${tx.id}, 'update', ${JSON.stringify({ transaction: tx, allocations: [{ id: "a1", categoryId: null, amount: 15000 }], settlements: [{ id: "s1", amount: 15000, date: "2026-11-05", status: "confirmed" }] })}::jsonb,
        ${JSON.stringify({ transaction: { ...tx, amount: 15100 }, allocations: [{ id: "a1", categoryId: null, amount: 15100 }], settlements: [{ id: "s1", amount: 15100, date: "2026-11-05", status: "confirmed" }] })}::jsonb, 'user', '{2026-11}'),
      (${o}, 'category', 'x', 'merge', null, ${JSON.stringify({ token: "0123456789abcdef0123456789abcdef", budgeted: { before: 58000, after: 50000 } })}::jsonb, 'user', '{}')`;
    await prefs({ privacy: "strict" });
    await page.goto("/settings/history");
    const list = page.getByTestId("history-list");
    await expect(list).toBeVisible();
    const text = await list.innerText();
    for (const leak of ["15000", "15100", "150,00", "151,00", "58000", "580,00", "0123456789abcdef", "{", "}"]) expect(text, leak).not.toContain(leak);
    // the server never sent the fingerprint or a raw JSON blob to the browser
    expect(await page.content()).not.toContain("0123456789abcdef");
    // nested amounts are typed and masked; labels are readable
    // the mask itself is visible (a shape with a real size), named, without digits
    const mask = list.getByRole("img", { name: "Montant masqué" }).first();
    await expect(mask).toBeVisible();
    const box = (await mask.boundingBox())!;
    expect(box.height).toBeGreaterThan(8);
    expect(box.width).toBeGreaterThan(20);
    await expect(list.getByText("Catégories › ligne 1 › Montant").first()).toBeVisible();
    await expect(list.getByText("Débits › ligne 1 › Montant").first()).toBeVisible();
  });

  test("FIN-005 / UI-043 — litres: the amount appears without a category, point or comma, exact; cash rounding apart", async ({ page }) => {
    await page.goto("/transactions");
    await openAdd(page);
    const d = dialog(page);
    await d.getByRole("button", { name: "Litres" }).click();
    for (const [q, p] of [["32.5", "7.05"], ["32,5", "7,05"]] as const) {
      await d.getByLabel("Quantité (L)").fill(q);
      await d.getByLabel("Prix par litre").fill(p);
      await expect(d.getByTestId("fuel-result")).toContainText("229,13");
    }
    // no editable-looking amount: a read-only result
    await expect(d.getByTestId("fuel-amount").locator("input")).toHaveCount(0);
    await d.getByRole("radio", { name: /Espèces/ }).click();
    await expect(d.getByTestId("fuel-amount")).toContainText("229,10");
    await expect(d.getByTestId("cash-rounding")).toContainText("0,03");
    // clearing the unit price: no amount left behind, saving refused
    await d.getByLabel("Prix par litre").fill("");
    await expect(d.getByTestId("fuel-amount")).not.toContainText("229");
    await expect(d.getByTestId("fuel-result")).toContainText("Indiquez la quantité et le prix par litre");
  });

  test("UI-019 / A11Y-001 — the entry dialog is ~720 px, its footer one line; the amount field has focus and its own name", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/transactions");
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => {
      const w = window as unknown as { __focusSeq: string[] };
      w.__focusSeq = [];
      document.addEventListener("focusin", (e) => w.__focusSeq.push((e.target as HTMLElement).getAttribute("role") ?? (e.target as HTMLElement).tagName), true);
    });
    await openAdd(page);
    const box = (await dialog(page).boundingBox())!;
    expect(box.width).toBeGreaterThan(680);
    expect(box.width).toBeLessThanOrEqual(724);
    const fav = (await dialog(page).getByText("Enregistrer comme favori").boundingBox())!;
    const add = (await dialog(page).getByRole("button", { name: "Ajouter", exact: true }).boundingBox())!;
    expect(Math.abs(fav.y + fav.height / 2 - (add.y + add.height / 2))).toBeLessThan(12);
    // A11Y-001: the dialog container never takes the focus on opening (TalkBack then read the whole dialog) — straight to the amount
    expect(await page.evaluate(() => (window as unknown as { __focusSeq?: string[] }).__focusSeq ?? [])).not.toContain("dialog");
    const focused = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null;
      return { tag: e?.tagName, label: e?.getAttribute("aria-label"), inDialog: !!e?.closest('[role="dialog"]') };
    });
    expect(focused).toEqual({ tag: "INPUT", label: "Montant", inDialog: true });
    await expect(dialog(page)).toHaveAttribute("aria-labelledby", /.+/);
    expect(await dialog(page).getAttribute("aria-describedby")).toBeNull();
  });

  test("QA11-12 — an instalment purchase is summarised by its own schedule, never the card's ordinary debit date", async ({ page }) => {
    const o = owner();
    let [bank] = await sql`select id from fin.accounts where owner_id = ${o} and name = 'QA11 Banque'`;
    bank ??= (await sql`insert into fin.accounts (owner_id, name, type) values (${o}, 'QA11 Banque', 'bank') returning id`)[0];
    let [card] = await sql`select id from fin.cards where owner_id = ${o} and name = 'QA11 Visa'`;
    if (!card) {
      card = (await sql`insert into fin.cards (owner_id, account_id, name, last4) values (${o}, ${bank!.id}, 'QA11 Visa', '4242') returning id`)[0];
      await sql`insert into fin.card_config_versions (owner_id, card_id, effective_month, debit_type, debit_day) values (${o}, ${card!.id}, '2020-01', 'deferred', 10)`;
    }
    await page.goto("/transactions");
    await openAdd(page);
    const d = dialog(page);
    await d.getByRole("button", { name: "Autre…" }).click();
    await page.getByRole("menuitemradio", { name: /Achat en plusieurs fois/ }).click();
    await d.getByLabel("Montant total", { exact: true }).fill("1200");
    await d.getByLabel("Nombre d’échéances").fill("12");
    await pick(d, page, "Carte", "QA11 Visa ••4242");
    const first = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    await d.getByLabel("Première échéance").fill(first);
    const more = d.getByRole("button", { name: /Plus d’options/ });
    await expect(more).toContainText("12 échéances à partir du");
    await expect(more).not.toContainText("débit ≈");
    await more.click();
    await expect(d.getByTestId("debit-date")).toHaveCount(0);
    // the working schedule preview is unchanged: twelve debits of 100 ₪ from the first instalment date
    await pick(d, page, "Catégorie", "Supermarché");
    await expect(d.getByText("Échéancier", { exact: true })).toBeVisible();
    const sched = d.locator(".en-sched > span");
    await expect(sched).toHaveCount(12);
    await expect(sched.first()).toContainText(first);
    await expect(sched.first()).toContainText("100,00");
  });

  test("UI-025 — strict privacy: « Ajouter et continuer » shows and announces the confirmation over the open dialog; UI-026 — a favourite needs its name", async ({ page }) => {
    await prefs({ privacy: "strict" });
    await page.goto("/transactions");
    await openAdd(page);
    const d = dialog(page);
    await d.getByLabel("Montant", { exact: true }).fill("12");
    await pick(d, page, "Catégorie", "Supermarché");
    // a favourite asked for without a name: refused, nothing created
    const before = (await sql`select count(*)::int n from fin.transactions where owner_id = ${owner()}`)[0]!.n as number;
    await d.getByText("Enregistrer comme favori").click();
    await d.getByLabel("Nom du favori").fill("");
    await d.getByRole("button", { name: "Ajouter et continuer" }).click();
    await expect(d.getByText("Donnez un nom au favori")).toBeVisible();
    expect((await sql`select count(*)::int n from fin.transactions where owner_id = ${owner()}`)[0]!.n).toBe(before);
    await d.getByLabel("Nom du favori").fill(`QA11 Fav ${Date.now() % 100000}`);
    await d.getByRole("button", { name: "Ajouter et continuer" }).click();
    const toast = page.getByTestId("toast-region").getByRole("status");
    await expect(toast).toBeVisible();
    await expect(toast).toContainText("Opération ajoutée");
    await expect(toast).toContainText("Favori");
    await expect(toast.getByRole("link", { name: "Voir l’opération" })).toBeVisible();
    await expect(d).toBeVisible();
    expect(await toast.evaluate((e) => getComputedStyle(e).display)).not.toBe("none");
    // not hidden from assistive technology by the open dialog
    expect(await page.getByTestId("toast-region").evaluate((e) => e.closest("[aria-hidden=true],[inert]") === null)).toBe(true);
  });

  test("QA11-05 — an unknown address: the localized page-not-found in the app, status 404", async ({ page }) => {
    const res = await page.goto("/transactions/qa11-page-inexistante");
    expect(res?.status()).toBe(404);
    await expect(page.getByTestId("page-not-found")).toContainText("Page introuvable");
    await expect(page.getByRole("link", { name: "Retour aux statistiques" })).toBeVisible();
    await expect(page.locator("header.ex-header")).toBeVisible();
  });

  test("UI-016 — the selection cell of a register row toggles it, never opens the detail; the rest of the row opens it", async ({ page }) => {
    const o = owner();
    const [c] = await sql`select id from fin.categories where owner_id = ${o} and default_key = 'groceries'`;
    const [t] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, note) values (${o}, 'expense', current_date, 4200, 'cash', 'QA11 dead zone') returning id`;
    await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values (${o}, ${t!.id}, ${c!.id}, 4200)`;
    await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values (${o}, ${t!.id}, current_date, 4200, 'confirmed')`;
    await page.goto("/transactions");
    const row = page.locator(`[data-tx="${t!.id}"]`);
    await expect(row).toBeVisible();
    const cell = (await row.getByTestId("row-select").boundingBox())!;
    const box = (await row.locator('[data-slot="checkbox-control"], .checkbox__control').first().boundingBox())!;
    // a point of the cell outside the box itself (the former dead zone)
    await page.mouse.click(cell.x + 2, box.y + box.height + 6 < cell.y + cell.height ? box.y + box.height + 6 : cell.y + cell.height - 3);
    await expect(row).toHaveClass(/tx-row--sel/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.mouse.click(cell.x + 2, cell.y + 3);
    await expect(row).not.toHaveClass(/tx-row--sel/);
    await row.locator(".ex-txn__main").click();
    await expect(page.getByText("QA11 dead zone").last()).toBeVisible();
  });
});

test.describe("mobile", () => {
  test.skip(({ isMobile }) => !isMobile, "touch journeys");

  test("UI-047 — shopping list on a phone: title, then grouping across the width; each row keeps its delete action beside the quantity", async ({ page }) => {
    const o = owner();
    const [p] = await sql`insert into fin.products (owner_id, name, name_key, unit) values (${o}, 'QA11 Yaourt nature au lait entier de brebis en pot de verre', ${`qa11 yaourt ${Date.now()}`}, 'unit') returning id`;
    await sql`insert into fin.shopping_items (owner_id, product_id, quantity_milli) values (${o}, ${p!.id}, 1000)`;
    await page.goto("/commerce/shopping");
    const row = page.getByTestId("shopping-item").filter({ hasText: "QA11 Yaourt" });
    await expect(row).toBeVisible();
    const main = (await row.locator(".sh-item__main").boundingBox())!;
    const del = (await row.locator(".sh-item__del").boundingBox())!;
    const qty = (await row.locator(".sh-item__qty").boundingBox())!;
    expect(del.y).toBeLessThan(main.y + main.height);
    expect(Math.abs(del.y + del.height / 2 - (qty.y + qty.height / 2))).toBeLessThan(6);
    const title = (await page.locator(".sh-head .ex-card__title").boundingBox())!;
    const group = (await page.locator(".sh-head .segmented").boundingBox())!;
    expect(group.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  });

  test("UI-023 — the other operations menu uses the screen's width, scrolls inside, never widens the page", async ({ page }) => {
    await page.goto("/transactions");
    await page.getByRole("button", { name: "Ajouter" }).last().click();
    const d = page.getByRole("dialog");
    await d.getByRole("button", { name: "Autre…" }).click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    const vw = page.viewportSize()!.width;
    const b = (await menu.boundingBox())!;
    expect(b.width).toBeGreaterThan(vw * 0.8);
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(vw + 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    await expect(menu.getByRole("menuitemradio").last()).toBeAttached();
  });

  test("FIN-005 / UI-042 — litres on a phone; the dialog footer stays compact (two rows)", async ({ page }) => {
    await page.goto("/transactions");
    await page.getByRole("button", { name: "Ajouter" }).last().click();
    const d = page.getByRole("dialog");
    await d.getByRole("button", { name: "Litres" }).click();
    await d.getByLabel("Quantité (L)").fill("32,5");
    await d.getByLabel("Prix par litre").fill("7,05");
    await expect(d.getByTestId("fuel-result")).toContainText("229,13");
    const footer = (await d.locator(".modal-actions").boundingBox())!;
    const add = (await d.getByRole("button", { name: "Ajouter", exact: true }).boundingBox())!;
    const more = (await d.getByRole("button", { name: "Ajouter et continuer" }).boundingBox())!;
    // the two actions side by side, the footer no taller than two rows of controls
    expect(Math.abs(add.y - more.y)).toBeLessThan(4);
    expect(footer.height).toBeLessThan(130);
  });
});
