// `@repo/env/load` backfills env vars from the monorepo-root `.env` (shared
// defaults, e.g. the Clerk keys) with override:false, so this app's own `.env`
// (its `DATABASE_URL`) still wins. On Vercel the env comes from the project
// settings and no `.env` file exists.
import process from "node:process";

import "@repo/env/load";

// Temporary (Phase 12.7, removed with `scripts/legacy-migration/` at the cutover): see `realDataRedirects`.
import { realDataRedirects } from "./scripts/legacy-migration/dev-real-options.mjs";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Don't let `next dev` write AGENTS.md + CLAUDE.md here — this repo's
  // guidance lives in the root CLAUDE.md.
  agentRules: false,
  // Only when started against the real-data branch: the previous application's pages are never run there.
  redirects: async () => realDataRedirects(process.env),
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
