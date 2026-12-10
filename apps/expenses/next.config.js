// `@repo/env/load` backfills env vars from the monorepo-root `.env` (shared
// defaults, e.g. the Clerk keys) with override:false, so this app's own `.env`
// (its `DATABASE_URL`) still wins. On Vercel the env comes from the project
// settings and no `.env` file exists.

import "@repo/env/load";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Don't let `next dev` write AGENTS.md + CLAUDE.md here — this repo's
  // guidance lives in the root CLAUDE.md.
  agentRules: false,
  // A receipt photo (resized in the browser) goes through a server action.
  experimental: { serverActions: { bodySizeLimit: "6mb" } },
  // Report PDFs (Phase 10): headless Chromium is loaded at runtime, never bundled.
  serverExternalPackages: ["puppeteer-core", "@sparticuz/chromium"],
  // …and its binaries and the report fonts ship with the routes that print or preview.
  outputFileTracingIncludes: {
    "/api/jobs/run": ["./node_modules/@sparticuz/chromium/bin/**", "./assets/report-fonts/**"],
    "/api/cron/jobs": ["./node_modules/@sparticuz/chromium/bin/**", "./assets/report-fonts/**"],
    "/api/reports/[id]/html": ["./assets/report-fonts/**"],
    "/api/reports/diagnostic": ["./node_modules/@sparticuz/chromium/bin/**", "./assets/report-fonts/**"],
  },
};

export default nextConfig;
