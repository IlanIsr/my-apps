/**
 * P7-09 — accessibility basics on the main screens (screen readers remain a
 * manual check): every interactive element has an accessible name, every
 * form field a label, dialogs keep the focus inside and give it back on
 * Escape, the page is usable from the keyboard.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { type Page, expect, test } from "@playwright/test";

import { target } from "./env";

const PAGES = ["/statistics", "/statistics/expenses", "/statistics/budgets", "/statistics/closings", "/transactions", "/transactions/imports", "/commerce/stores", "/commerce/products", "/settings/general", "/settings/reports", "/settings/history", "/settings/admin", "/review"];

test.beforeEach(async ({ page }) => {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
});

/** Visible interactive elements without an accessible name, and fields without a label. */
async function unnamed(page: Page) {
  return page.evaluate(() => {
    const visible = (e: Element) => {
      const r = (e as HTMLElement).getBoundingClientRect();
      const st = getComputedStyle(e as HTMLElement);
      return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && !e.closest("[aria-hidden=true],[inert]");
    };
    const textOf = (id: string) => document.getElementById(id)?.textContent?.trim() ?? "";
    const name = (e: Element) => {
      const lb = e.getAttribute("aria-labelledby");
      if (lb && lb.split(/\s+/).map(textOf).join("").trim()) return true;
      if (e.getAttribute("aria-label")?.trim()) return true;
      if (e.getAttribute("title")?.trim()) return true;
      // (an SVG link of a chart has no innerText: its name comes from its text content)
      if (((e as HTMLElement).innerText ?? e.textContent ?? "").trim()) return true;
      if (e.querySelector("img[alt]:not([alt=''])")) return true;
      const id = e.getAttribute("id");
      if (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent?.trim()) return true;
      if (e.closest("label")?.textContent?.trim()) return true;
      if ((e as HTMLInputElement).placeholder?.trim()) return true;
      return false;
    };
    const sel = "button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=switch], [role=checkbox], [role=radio], [role=tab], [role=combobox]";
    return [...document.querySelectorAll(sel)]
      .filter(visible)
      .filter((e) => !name(e))
      .map((e) => `${e.tagName.toLowerCase()}${e.getAttribute("role") ? `[role=${e.getAttribute("role")}]` : ""}.${(e.getAttribute("class") ?? "").split(" ")[0]}`);
  });
}

test("every control has a name, every field a label", async ({ page, isMobile }) => {
  test.setTimeout(180_000);
  const problems: string[] = [];
  for (const path of PAGES) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    for (const u of await unnamed(page)) problems.push(`${path}${isMobile ? " (phone)" : ""}: ${u}`);
  }
  expect(problems).toEqual([]);
});

test("a dialog keeps the focus inside and gives it back on Escape; the page works from the keyboard", async ({ page, isMobile }) => {
  test.skip(!!isMobile, "keyboard journey");
  await page.goto("/transactions");
  await page.waitForLoadState("networkidle");
  const add = page.getByRole("button", { name: "Ajouter", exact: true }).first();
  await add.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(add).toBeFocused();
  // a focusable element always shows where the focus is
  await page.keyboard.press("Tab");
  const outline = await page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    if (!e || e === document.body) return "none";
    const st = getComputedStyle(e);
    return st.outlineStyle !== "none" || st.boxShadow !== "none" ? "shown" : "none";
  });
  expect(outline).toBe("shown");
});
