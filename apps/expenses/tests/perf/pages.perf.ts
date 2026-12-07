/**
 * Server time (request → last byte of the HTML) and load time of the main V1
 * screens, five runs each after one warm-up, median and maximum. Prints a
 * table; asserts nothing (a measurement, not a gate).
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { test } from "@playwright/test";

import { target } from "../e2e/env";

const PAGES = ["/statistics", "/statistics/expenses", "/statistics/trends", "/statistics/finances", "/statistics/projections", "/statistics/closings", "/transactions", "/transactions/imports", "/commerce/stores", "/commerce/products", "/commerce/shopping", "/review", "/settings/history", "/settings/admin"];

test("page timings", async ({ page }) => {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
  const rows: string[] = [];
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
  for (const path of PAGES) {
    await page.goto(path); // warm-up
    const server: number[] = [];
    const load: number[] = [];
    for (let i = 0; i < 5; i++) {
      await page.goto(path, { waitUntil: "load" });
      const nav = await page.evaluate(() => {
        const n = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
        return { server: n.responseEnd - n.requestStart, load: n.loadEventEnd || n.duration };
      });
      server.push(nav.server);
      load.push(nav.load);
    }
    rows.push(`| ${path} | ${Math.round(med(server))} | ${Math.round(Math.max(...server))} | ${Math.round(med(load))} |`);
  }
  console.log(["PERF", "| Page | server median (ms) | server max (ms) | load median (ms) |", "|---|---|---|---|", ...rows].join("\n"));
});
