import { join } from "node:path";

import { defineConfig, devices } from "@playwright/test";

import { e2eEnv } from "../e2e/env";

const env = e2eEnv();
const PORT = 3015;

/**
 * Part D — performance measured before optimizing: the production build
 * (`next start`, run `next build` first) against the guarded Neon `e2e`
 * branch as the E2E journeys left it (synthetic data; no reset here).
 * Run: npx playwright test -c tests/perf/playwright.perf.config.ts
 */
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.perf.ts",
  globalSetup: "./global.perf.ts",
  workers: 1,
  timeout: 300_000,
  use: { baseURL: `http://localhost:${PORT}`, locale: "fr-FR" },
  projects: [{ name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } } }],
  webServer: {
    command: `next start --port ${PORT}`,
    cwd: join(import.meta.dirname, "../.."),
    url: `http://localhost:${PORT}/sign-in`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { DATABASE_URL: env.databaseUrl, AI_PHOTO_ENABLED: "", RESEND_API_KEY: "", CRON_SECRET: "" },
  },
});
