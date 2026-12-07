/**
 * Settings journeys (Phase 2) on the real app, signed in as the Clerk
 * development test user (email + verification code), against the guarded
 * `e2e` database reset by the global setup. Each journey asserts the stored
 * data, not only what the screen shows. Only synthetic data.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Locator, type Page, expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;
const prefs = async () => (await sql`select prefs from fin.user_preferences where owner_id = ${owner()}`)[0]?.prefs as Record<string, Record<string, unknown>> | undefined;

/** Starts a journey with amounts visible and the standard eye level (independent of earlier journeys). */
async function resetPrivacy() {
  await sql`update fin.user_preferences
    set prefs = jsonb_set(prefs, '{privacy}', (prefs->'privacy') || '{"active":"visible","eyeLevel":"standard","start":"last"}'::jsonb)
    where owner_id = ${owner()}`;
}

async function signIn(page: Page) {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
}

/** An option of a segmented control (React Aria toggle-button group) named by its label. */
const seg = (scope: Page | Locator, group: string, option: string) => scope.getByRole("radiogroup", { name: group }).getByRole("radio", { name: option, exact: true });

async function pick(scope: Page | Locator, page: Page, index: number, option: string) {
  await scope.locator(".ex-trigger").nth(index).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test.describe("desktop", () => {
  test.skip(({ isMobile }) => isMobile, "desktop journeys");

  test("privacy: the eye masks at its level, the state is stored and rendered by the server; h toggles it", async ({ page }) => {
    await resetPrivacy();
    await page.goto("/settings/general");
    await expect(page.getByRole("heading", { name: "Préférences générales" })).toBeVisible();
    await page.getByRole("button", { name: "Masquer les montants" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-privacy", "on");
    await expect.poll(async () => (await prefs())?.privacy?.active).toBe("standard");
    const html = await (await page.request.get("/settings/general")).text();
    expect(html).toContain('data-privacy="on"');
    // the level chosen in the eye's menu applies at once while masked
    await page.getByRole("button", { name: "Niveau de masquage de l’œil" }).click();
    await page.getByRole("menuitemradio", { name: "Strict : montants, pourcentages et graphiques" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-privacy", "strict");
    await expect.poll(async () => (await prefs())?.privacy?.eyeLevel).toBe("strict");
    // single-key shortcut, outside any field
    await page.locator("main").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("h");
    await expect(page.locator("html")).toHaveAttribute("data-privacy", "off");
    await expect.poll(async () => (await prefs())?.privacy?.active).toBe("visible");
    // never while typing
    await page.getByRole("textbox", { name: "Rechercher un paramètre…" }).fill("h");
    await expect(page.locator("html")).toHaveAttribute("data-privacy", "off");
  });

  test("general: each change saves at once; language and theme apply; freshness is validated", async ({ page }) => {
    await page.goto("/settings/general");
    await seg(page, "Densité", "Compacte").click();
    await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
    await expect.poll(async () => (await prefs())?.display?.density).toBe("compact");

    await seg(page, "Thème", "Sombre").click();
    await expect.poll(async () => (await prefs())?.theme).toBe("dark");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await seg(page, "Langue de l’interface", "English").click();
    await expect(page.getByRole("heading", { name: "General preferences" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await seg(page, "Interface language", "עברית").click();
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await seg(page, "שפת הממשק", "Français").click();
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    // the language change refreshes the page: let it settle before typing
    await page.waitForLoadState("networkidle");

    const warn = page.getByLabel("Solde à mettre à jour après");
    await warn.fill("0");
    await expect(page.getByText("Nombre entier de jours entre 1 et 365")).toBeVisible();
    await warn.fill("45");
    await expect(page.getByText("« À mettre à jour » (45 j) doit rester inférieur à « peu fiable » (30 j).")).toBeVisible();
    await warn.fill("14");
    await expect.poll(async () => (await prefs())?.freshness?.balanceAttentionDays).toBe(14);

    // collapsing a section is remembered
    await page.locator("#set-g-look").getByRole("button", { name: "Replier la section" }).click();
    await expect.poll(async () => ((await prefs())?.sections?.collapsed as Record<string, boolean>)?.["set:g-look"]).toBe(true);
  });

  test("general: « Tout réinitialiser » restores the defaults after confirmation", async ({ page }) => {
    await page.goto("/settings/general");
    await page.getByRole("button", { name: "Tout réinitialiser" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Réinitialiser" }).click();
    await expect.poll(async () => (await prefs())?.theme).toBe("system");
    const p = await prefs();
    expect(p?.display).toMatchObject({ density: "comfortable", decimals: "auto" });
    expect(p?.freshness).toMatchObject({ balanceAttentionDays: 7, balanceUnreliableDays: 30 });
    expect(p?.sections?.collapsed).toEqual({});
  });

  test("categories: sub-category created on its page; archive cascades; merge with impact and confirmation", async ({ page }) => {
    await page.goto("/settings/categories");
    await expect(page.getByText("Supermarché", { exact: true })).toBeVisible();
    const groceries = (await sql`select id from fin.categories where owner_id = ${owner()} and default_key = 'groceries'`)[0]!.id as string;
    await page.locator(`[data-cat="${groceries}"]`).getByRole("link", { name: "Ajouter une sous-catégorie" }).click();
    await expect(page).toHaveURL(/\/settings\/categories\/new\?parent=/);
    await page.getByLabel("Nom").fill("Boulangerie");
    await page.getByRole("button", { name: "Créer", exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/categories$/);
    await expect(page.getByText("Boulangerie", { exact: true })).toBeVisible();
    expect(await sql`select c.name, p.default_key as parent from fin.categories c join fin.categories p on p.id = c.parent_id where c.owner_id = ${owner()} and c.name = 'Boulangerie'`).toEqual([
      { name: "Boulangerie", parent: "groceries" },
    ]);

    // a duplicate top-level category, then merged into Supermarché
    await page.getByRole("link", { name: "Nouvelle catégorie" }).click();
    await page.getByLabel("Nom").fill("Courses");
    await page.getByRole("button", { name: "Créer", exact: true }).click();
    await expect(page.getByText("Courses", { exact: true })).toBeVisible();
    const courses = (await sql`select id from fin.categories where owner_id = ${owner()} and name = 'Courses'`)[0]!.id as string;
    await page.locator(`[data-cat="${courses}"]`).getByRole("button", { name: "Fusionner" }).click();
    const dialog = page.getByRole("dialog");
    await pick(dialog, page, 0, "Supermarché");
    await expect(dialog.getByText("Aperçu de l’impact")).toBeVisible();
    const confirm = dialog.getByRole("button", { name: "Fusionner", exact: true });
    await expect(confirm).toBeDisabled();
    await dialog.getByText("Je confirme la fusion de 0 transaction(s)").click();
    await confirm.click();
    await expect(dialog).toBeHidden();
    expect((await sql`select merged_into_id from fin.categories where id = ${courses}`)[0]!.merged_into_id).toBe(groceries);

    // archiving the parent archives its sub-category too
    await page.locator(`[data-cat="${groceries}"]`).getByRole("button", { name: "Archiver" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Archiver" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    const archived = await sql`select name, default_key, archived_at is not null as a from fin.categories where owner_id = ${owner()} and (default_key = 'groceries' or name = 'Boulangerie') order by 2 nulls last`;
    expect(archived.map((r) => r.a)).toEqual([true, true]);
    // reactivated together
    await page.locator(`[data-cat="${groceries}"]`).getByRole("button", { name: "Réactiver" }).click();
    await expect.poll(async () => (await sql`select count(*)::int n from fin.categories where owner_id = ${owner()} and archived_at is not null and merged_into_id is null`)[0]!.n).toBe(0);
  });

  test("merchants: editor with aliases, store address rule, rename keeps the old name, duplicates dismissed", async ({ page }) => {
    await page.goto("/settings/merchants");
    await page.getByRole("link", { name: "Nouveau commerçant" }).click();
    await page.getByLabel("Nom").fill("Rami Levy");
    await page.getByRole("textbox", { name: "Libellé tel qu’il apparaît sur le relevé" }).fill("רמי לוי");
    await page.locator("main .ex-card").getByRole("button", { name: "Ajouter", exact: true }).click();
    await page.getByRole("button", { name: "Créer le commerçant" }).click();
    await expect(page).toHaveURL(/\/settings\/merchants$/);
    const m = (await sql`select id from fin.merchants where owner_id = ${owner()} and name = 'Rami Levy'`)[0]!.id as string;
    expect(await sql`select alias from fin.merchant_aliases where merchant_id = ${m}`).toEqual([{ alias: "רמי לוי" }]);

    // a physical store needs an address; no fictitious store
    await page.locator(`[data-merchant="${m}"]`).getByRole("link", { name: "Ajouter un magasin" }).click();
    await page.getByLabel("Nom de la succursale").fill("Inconnu");
    await page.getByRole("button", { name: "Créer le magasin" }).click();
    await expect(page.getByText("Pas de magasin fictif")).toBeVisible();
    await expect(page.getByText("Adresse obligatoire pour un magasin physique")).toBeVisible();
    await page.getByLabel("Nom de la succursale").fill("Talpiot");
    await page.getByLabel("Adresse").fill("Ha-Uman 18, Jérusalem");
    await page.getByRole("button", { name: "Créer le magasin" }).click();
    await expect(page).toHaveURL(/\/settings\/merchants$/);
    expect(await sql`select name, address, kind from fin.stores where merchant_id = ${m}`).toEqual([{ name: "Talpiot", address: "Ha-Uman 18, Jérusalem", kind: "physical" }]);

    // leaving a modified editor asks first
    await page.locator(`[data-merchant="${m}"]`).getByRole("link", { name: "Modifier le commerçant" }).click();
    await page.getByLabel("Nom").fill("Rami Levy Hashikma");
    await page.getByRole("link", { name: "Commerçants, alias et magasins" }).first().click();
    await expect(page.getByRole("dialog", { name: "Quitter sans enregistrer ?" })).toBeVisible();
    await page.getByRole("button", { name: "Continuer la modification" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/merchants$/);
    expect((await sql`select alias from fin.merchant_aliases where merchant_id = ${m} order by alias`).map((r) => r.alias)).toEqual(["Rami Levy", "רמי לוי"]);

    // a second merchant whose name contains the first: suggested, then dismissed (remembered)
    await page.getByRole("link", { name: "Nouveau commerçant" }).click();
    await page.getByLabel("Nom").fill("Rami Levy Hashikma Online");
    await page.getByRole("button", { name: "Créer le commerçant" }).click();
    await expect(page.getByText("Doublons possibles")).toBeVisible();
    await page.getByRole("button", { name: "Ce ne sont pas des doublons" }).click();
    await expect(page.getByText("Doublons possibles")).toBeHidden();
    expect((await sql`select count(*)::int n from fin.dismissed_duplicates where owner_id = ${owner()}`)[0]!.n).toBe(1);

    // search covers aliases
    await page.getByRole("textbox", { name: "Commerçant, alias, magasin, adresse…" }).fill("רמי");
    await expect(page.locator(`[data-merchant="${m}"]`)).toBeVisible();
  });

  test("accounts: account with last four digits, deferred card validated (day 1–31), payment method made default", async ({ page }) => {
    await page.goto("/settings/accounts");
    await expect(page.getByText("4 derniers chiffres", { exact: false }).first()).toBeVisible();
    await page.getByRole("button", { name: "Nouveau compte" }).click();
    let dialog = page.getByRole("dialog");
    await dialog.getByLabel("Nom").fill("Banque Leumi");
    await dialog.getByLabel("Banque").fill("Leumi");
    await dialog.getByLabel("Numéro (4 derniers chiffres)").fill("12345678");
    await dialog.getByRole("button", { name: "Créer le compte" }).click();
    await expect(dialog).toBeHidden();
    expect(await sql`select name, institution, number_last4, liquid from fin.accounts where owner_id = ${owner()} and name !~ '^(P[0-9]+|E2E) ' order by created_at`).toEqual([
      { name: "Banque Leumi", institution: "Leumi", number_last4: "1234", liquid: true },
    ]);

    await page.getByRole("button", { name: "Nouvelle carte" }).click();
    dialog = page.getByRole("dialog");
    await dialog.getByLabel("Nom").fill("Visa");
    // other journeys may have added accounts first: attach the card to this one explicitly
    await dialog.getByRole("button", { name: /Compte débité$/ }).click();
    await page.getByRole("option", { name: "Banque Leumi", exact: true }).click();
    await dialog.getByLabel("4 derniers chiffres").fill("4821");
    await dialog.getByLabel("Jour de débit").fill("32");
    await dialog.getByRole("button", { name: "Ajouter la carte" }).click();
    await expect(dialog.getByText("Jour entre 1 et 31")).toBeVisible();
    await dialog.getByLabel("Jour de débit").fill("10");
    await dialog.getByRole("button", { name: "Ajouter la carte" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Différé · le 10 du mois suivant").first()).toBeVisible();
    expect(await sql`select c.last4, v.debit_type, v.debit_day from fin.cards c join fin.card_config_versions v on v.card_id = c.id where c.owner_id = ${owner()} and c.name = 'Visa'`).toEqual([
      { last4: "4821", debit_type: "deferred", debit_day: 10 },
    ]);

    await page.getByRole("button", { name: "Moyen de paiement", exact: true }).click();
    dialog = page.getByRole("dialog");
    await dialog.getByLabel("Nom").fill("Bit");
    await dialog.getByRole("button", { name: "Ajouter", exact: true }).click();
    await expect(dialog).toBeHidden();
    const bit = (await sql`select id from fin.payment_methods where owner_id = ${owner()} and name = 'Bit'`)[0]!.id as string;
    await page.getByRole("row", { name: /Bit/ }).getByRole("button", { name: "Définir par défaut" }).click();
    await expect.poll(async () => (await prefs())?.transactionDefaults?.payment).toBe(`pm:${bit}`);

    // an account with an active card cannot be archived
    await page.getByRole("row", { name: /Banque Leumi/ }).first().getByRole("button", { name: "Archiver" }).click();
    await expect(page.getByRole("dialog").getByRole("button", { name: "Archiver" })).toBeDisabled();
  });
});

test.describe("mobile", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile journeys");

  test("settings list first, then a page with its back link; bottom tab bar", async ({ page }) => {
    await page.goto("/settings");
    await expect(page.getByRole("button", { name: "Références financières" })).toBeVisible();
    await expect(page.locator(".ex-tabbar")).toBeVisible();
    await page.getByRole("link", { name: "Préférences générales" }).click();
    await expect(page.getByRole("heading", { name: "Préférences générales" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Paramètres" }).first()).toBeVisible();
    await expect(page.locator(".st-nav")).toBeHidden();
  });

  test("Hebrew renders right to left; the eye masks amounts", async ({ page }) => {
    await resetPrivacy();
    await page.goto("/settings/general");
    await seg(page, "Langue de l’interface", "עברית").click();
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.getByRole("heading", { name: "העדפות כלליות" })).toBeVisible();
    await page.getByRole("button", { name: "הסתרת סכומים" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-privacy", /on|strict/);
    await page.getByRole("button", { name: "הצגת סכומים" }).click();
    await seg(page, "שפת הממשק", "Français").click();
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  });
});
