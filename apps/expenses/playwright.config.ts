import { chromium, defineConfig, devices } from "@playwright/test";

import { e2eEnv } from "./tests/e2e/env";

const env = e2eEnv();
const PORT = 3014;

/**
 * E2E: a dedicated `next dev` on :3014 whose DATABASE_URL is the guarded Neon
 * `e2e` branch (synthetic data only), signed in as the Clerk development
 * test user. Run: pnpm --filter expenses test:e2e
 */
export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global.setup.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure", locale: "fr-FR" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: `next dev --port ${PORT}`,
    url: `http://localhost:${PORT}/sign-in`,
    reuseExistingServer: false,
    timeout: 180_000,
    // no real email from E2E (the root .env may hold another app's Resend key); report PDFs printed with Playwright's Chromium
    env: { DATABASE_URL: env.databaseUrl, AI_PHOTO_ENABLED: "", RESEND_API_KEY: "", CRON_SECRET: "", EXPENSES_CHROME_PATH: chromium.executablePath(), EXPENSES_UI_HARNESS: "1" },
  },
});
