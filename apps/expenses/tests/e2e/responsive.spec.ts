/**
 * P7-06 / DLV-05 — the main screens at 320, 375, 390, 768, 1024 and 1440 px:
 * nothing wider than the screen (no horizontal scrolling of the page), and
 * the navigation is reachable at every width (bottom bar below 720 px, the
 * header from 720 px). Real phones and tablets: manual acceptance.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { expect, test } from "@playwright/test";

import { target } from "./env";

const WIDTHS = [320, 375, 390, 768, 1024, 1440];
const PAGES = ["/statistics", "/statistics/expenses", "/statistics/closings", "/transactions", "/transactions/imports", "/commerce/stores", "/commerce/products", "/commerce/shopping", "/settings/general", "/settings/history", "/settings/admin", "/review"];

test.skip(({ isMobile }) => !!isMobile, "widths are set explicitly");

test("no horizontal overflow and a reachable navigation at every width", async ({ page }) => {
  test.setTimeout(240_000);
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
  const problems: string[] = [];
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 720 ? 800 : 900 });
    for (const path of PAGES) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (over > 1) problems.push(`${path} @${width}: ${over}px too wide`);
      const nav = width < 720 ? page.locator("nav.m-tabbar") : page.locator("header.ex-header nav");
      if (!(await nav.isVisible())) problems.push(`${path} @${width}: navigation hidden`);
    }
  }
  expect(problems).toEqual([]);
});
