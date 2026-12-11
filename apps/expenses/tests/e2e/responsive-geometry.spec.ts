/**
 * Phase 11 acceptance (§11) — a geometry audit stronger than `responsive.spec`:
 * populated synthetic data with long names, the widths of real phones and
 * desktops, French (LTR) and Hebrew (RTL), light and dark. Measured, not
 * eyeballed: no page wider than the screen; no select value under its
 * chevron; no toolbar hiding controls behind a clipped scroll; no control
 * outside the screen (except inside a deliberately scrollable region); no
 * overlapping merchant figures. Browser emulation — real devices stay a
 * manual check.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Page, expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const owner = () => process.env.EXPENSES_E2E_USER_ID!;

const PAGES = [
  "/statistics",
  "/statistics/expenses",
  "/statistics/budgets",
  "/statistics/finances/accounts",
  "/statistics/finances/commitments",
  "/statistics/closings",
  "/statistics/reports",
  "/transactions",
  "/transactions/planned",
  "/transactions/imports",
  "/commerce/stores",
  "/commerce/stores?view=receipts",
  "/commerce/products",
  "/commerce/shopping",
  "/commerce/receipts/new",
  "/settings",
  "/settings/general",
  "/settings/categories",
  "/settings/favorites",
  "/settings/data",
  "/settings/reports",
  "/settings/history",
  "/settings/admin",
  "/review",
  "/transactions/qa11-page-inexistante",
];

async function seed() {
  const o = owner();
  const [m] = await sql`insert into fin.merchants (owner_id, name, name_key, kind) values (${o}, 'QA11 Supermarché au nom vraiment très long pour tester', 'qa11 supermarche au nom vraiment tres long pour tester', 'supermarket') on conflict do nothing returning id`;
  if (!m) return;
  await sql`insert into fin.stores (owner_id, merchant_id, name, name_key, kind, address) values (${o}, ${m.id}, 'QA11 Succursale centre-ville très longue', 'qa11 succursale centre-ville tres longue', 'physical', 'Rue de la Paix 1'), (${o}, ${m.id}, 'QA11 Boutique en ligne', 'qa11 boutique en ligne', 'online', null)`;
  const [c] = await sql`select id from fin.categories where owner_id = ${o} and default_key = 'groceries'`;
  // a shopping list with long product names (UI-047)
  const [p] = await sql`insert into fin.products (owner_id, name, name_key, unit) values (${o}, 'Lait demi-écrémé bio en bouteille de verre consignée d’un litre', 'qa11 lait demi ecreme bio long', 'unit') on conflict do nothing returning id`;
  if (p) await sql`insert into fin.shopping_items (owner_id, product_id, quantity_milli) values (${o}, ${p.id}, 2000)`;
  for (const [d, a] of [["2026-10-02", 134630], ["2026-11-03", 25000], ["2026-11-20", 99999]] as const) {
    const [t] = await sql`insert into fin.transactions (owner_id, kind, date, amount, method, merchant_id) values (${o}, 'expense', ${d}, ${a}, 'cash', ${m.id}) returning id`;
    if (c) await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values (${o}, ${t!.id}, ${c.id}, ${a})`;
    await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values (${o}, ${t!.id}, ${d}, ${a}, 'confirmed')`;
  }
}

async function prefs(locale: "fr" | "he", theme: "light" | "dark") {
  await sql`insert into fin.user_preferences (owner_id, version, prefs) values (${owner()}, 1, '{}'::jsonb) on conflict (owner_id) do nothing`;
  await sql`update fin.user_preferences set prefs = (prefs - 'dashboard') || ${JSON.stringify({ locale, theme })}::jsonb || jsonb_build_object('privacy', coalesce(prefs->'privacy', '{}'::jsonb) || '{"active":"visible"}'::jsonb) where owner_id = ${owner()}`;
}

/** Every measured problem of the page as it is now. */
async function problems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const vw = window.innerWidth;
    const rtl = document.documentElement.dir === "rtl";
    const visible = (e: Element) => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
    };
    const scrollableAncestor = (e: Element) => {
      for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
        const s = getComputedStyle(p);
        if ((s.overflowX === "auto" || s.overflowX === "scroll") && p.scrollWidth > p.clientWidth + 1) return true;
      }
      return false;
    };
    const name = (e: Element) => (e.getAttribute("aria-label") || e.textContent || e.className.toString()).trim().slice(0, 40);
    const over = document.documentElement.scrollWidth - vw;
    if (over > 1) out.push(`page ${over}px wider than the screen`);
    // select value never under its chevron; chevron inside the trigger
    for (const trig of document.querySelectorAll(".select-field button")) {
      if (!visible(trig)) continue;
      const ind = trig.querySelector(".select__indicator");
      const val = trig.querySelector(".select__value, [data-slot='select-value']");
      if (!ind || !val) continue;
      const a = val.getBoundingClientRect();
      const b = ind.getBoundingClientRect();
      const t = trig.getBoundingClientRect();
      if (!rtl && a.right > b.left + 0.5) out.push(`select « ${name(trig)} »: value under the chevron`);
      if (rtl && a.left < b.right - 0.5) out.push(`select « ${name(trig)} »: value under the chevron (RTL)`);
      if (b.right > t.right + 0.5 || b.left < t.left - 0.5) out.push(`select « ${name(trig)} »: chevron outside`);
    }
    // toolbars: no hidden horizontal scroll
    for (const bar of document.querySelectorAll(".ov-controls, .cm-toolbar, .ex-toolbar")) {
      if (!visible(bar)) continue;
      if (bar.scrollWidth > bar.clientWidth + 1) out.push(`toolbar « ${name(bar)} » clips ${bar.scrollWidth - bar.clientWidth}px`);
    }
    // controls inside the screen (a deliberately scrollable region excepted)
    for (const c of document.querySelectorAll("main button, main a.ex-btn, main input, main .select-field")) {
      if (!visible(c) || scrollableAncestor(c)) continue;
      const r = c.getBoundingClientRect();
      if (r.left < -1 || r.right > vw + 1) out.push(`control « ${name(c)} » outside the screen (${Math.round(r.left)}…${Math.round(r.right)})`);
    }
    // UI-046: inside every segmented control, each label within its own option, no option over its neighbour
    for (const seg of document.querySelectorAll(".segmented")) {
      if (!visible(seg)) continue;
      const opts = [...seg.querySelectorAll(":scope > button, :scope > a")] as HTMLElement[];
      const boxes = opts.map((o) => o.getBoundingClientRect());
      opts.forEach((o, i) => {
        const b = boxes[i]!;
        // the text itself (each line of glyphs), not its span's box: a nowrap text overflows a shrunk span without moving it
        const range = document.createRange();
        range.selectNodeContents(o);
        for (const r of range.getClientRects()) {
          if (r.width && (r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5)) out.push(`segment « ${name(o)} »: label outside its option`);
        }
        for (const span of o.querySelectorAll("span")) if (span.scrollWidth > span.clientWidth + 1) out.push(`segment « ${name(o)} »: label cut`);
        for (let j = i + 1; j < opts.length; j++) {
          const c = boxes[j]!;
          if (b.left < c.right - 0.5 && c.left < b.right - 0.5 && b.top < c.bottom - 0.5 && c.top < b.bottom - 0.5) out.push(`segment « ${name(o)} » overlaps « ${name(opts[j]!)} »`);
        }
      });
    }
    // UI-021: a combo field's text never under its chevron (placeholder included), on the chevron's side whatever the text
    for (const input of document.querySelectorAll(".combo-field input")) {
      if (!visible(input)) continue;
      const trig = input.parentElement?.querySelector("button");
      if (!trig) continue;
      const ib = input.getBoundingClientRect();
      const tb = trig.getBoundingClientRect();
      const cs = getComputedStyle(input);
      const start = ib.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft);
      const end = ib.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
      const chevronLeft = tb.left + tb.width / 2 < ib.left + ib.width / 2;
      if ((chevronLeft && start < tb.right - 0.5) || (!chevronLeft && end > tb.left + 0.5)) out.push(`combo « ${name(input)} »: text under the chevron`);
    }
    // UI-047: a shopping row's delete action never alone on a row below
    for (const row of document.querySelectorAll(".sh-item")) {
      const main = row.querySelector(".sh-item__main")?.getBoundingClientRect();
      const del = row.querySelector(".sh-item__del")?.getBoundingClientRect();
      if (main && del && del.top >= main.bottom - 1) out.push(`shopping row « ${name(row)} »: delete on a row of its own`);
    }
    // UI-049: nothing inside an open dialog scrolls horizontally (its scrolling body exempts its controls from the check above)
    for (const dlg of document.querySelectorAll("[role=dialog]")) {
      for (const e of [dlg, ...dlg.querySelectorAll("*")]) {
        const s = getComputedStyle(e);
        if ((s.overflowX === "auto" || s.overflowX === "scroll") && e.scrollWidth > e.clientWidth + 1) out.push(`dialog « ${name(e)} » scrolls horizontally by ${e.scrollWidth - e.clientWidth}px`);
      }
    }
    // merchant figures never overlap
    for (const row of document.querySelectorAll(".cm-mrow")) {
      const ms = [...row.querySelectorAll(".cm-m")].filter(visible).map((m) => m.getBoundingClientRect());
      for (let i = 0; i < ms.length; i++)
        for (let j = i + 1; j < ms.length; j++) {
          const a = ms[i]!;
          const b = ms[j]!;
          if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push(`merchant figures overlap in « ${name(row)} »`);
        }
    }
    return [...new Set(out)];
  });
}

test.skip(({ isMobile }) => !!isMobile, "widths are set explicitly");

for (const [locale, theme, widths] of [
  ["fr", "light", [320, 360, 375, 390, 412, 768, 1024, 1440]],
  ["he", "light", [360, 412, 1024]],
  ["fr", "dark", [360, 1440]],
] as const) {
  test(`geometry — ${locale} ${theme}`, async ({ page }) => {
    test.setTimeout(600_000);
    await setupClerkTestingToken({ page });
    await page.goto("/sign-in");
    await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
    await page.goto("/statistics");
    await seed();
    await prefs(locale, theme);
    const found: string[] = [];
    try {
      for (const path of PAGES) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        for (const width of widths) {
          await page.setViewportSize({ width, height: width < 720 ? 800 : 900 });
          await page.waitForTimeout(150);
          for (const p of await problems(page)) found.push(`${path} @${width}: ${p}`);
        }
      }
      // the quick entry dialog (its segmented choices, combos and selects), opened at each width
      for (const width of widths) {
        await page.setViewportSize({ width, height: width < 720 ? 800 : 900 });
        await page.goto("/transactions");
        await page.waitForLoadState("networkidle");
        await page.evaluate(() => window.dispatchEvent(new CustomEvent("expenses:quick-add", { detail: {} })));
        await expect(page.getByRole("dialog")).toBeVisible();
        await expect(page.getByRole("dialog").locator("input").first()).toBeVisible();
        await page.waitForTimeout(200);
        for (const p of await problems(page)) found.push(`quick entry @${width}: ${p}`);
        await page.keyboard.press("Escape");
      }
    } finally {
      await prefs("fr", "light");
    }
    expect(found).toEqual([]);
  });
}
