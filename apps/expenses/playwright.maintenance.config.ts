import { defineConfig, devices } from "@playwright/test";

import { maintenanceTarget } from "./tests/e2e-maintenance/target";

const db = maintenanceTarget();
const PORT = 3018;
/** A production build of this code (`next build` output), started apart from any `next dev` of this directory. */
const BUILD = process.env.EXPENSES_MAINTENANCE_BUILD_DIR ?? ".";

/**
 * P13-2 — the maintenance journey: a production build started with `EXPENSES_MAINTENANCE=read-only` on the synthetic
 * `e2e` branch, signed in as the Clerk development test user. Run:
 *   EXPENSES_MAINTENANCE_BUILD_DIR=<dir with a next build> npx playwright test -c playwright.maintenance.config.ts
 * Frozen (R2, the cutover's smoke tests): the same journey on a disposable copy of `e2e` whose runtime role is
 * write-frozen — see `tests/e2e-maintenance/target.ts` and `CUTOVER.md` §6.
 */
export default defineConfig({
  testDir: "./tests/e2e-maintenance",
  globalSetup: "./tests/e2e/global.setup.ts",
  workers: 1,
  timeout: 60_000,
  use: { baseURL: `http://localhost:${PORT}`, locale: "fr-FR", ...devices["Desktop Chrome"] },
  webServer: {
    command: `cd ${BUILD} && node node_modules/next/dist/bin/next start -H localhost -p ${PORT}`,
    url: `http://localhost:${PORT}/sign-in`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { DATABASE_URL: db.serverUrl, EXPENSES_MAINTENANCE: process.env.EXPENSES_MAINTENANCE_MODE ?? "read-only", AI_PHOTO_ENABLED: "", RESEND_API_KEY: "", CRON_SECRET: "" },
  },
});
