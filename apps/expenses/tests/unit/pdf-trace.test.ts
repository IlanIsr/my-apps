/**
 * D-026 — on Vercel the Chromium archives are read from the app root, where
 * the trace ships them, never from next to the package's real (pnpm-store)
 * path; the build fails if a printing route does not ship them there.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import nextConfig from "@/next.config.js";
import { CHROMIUM_BIN, chromiumBinDir } from "@/server/pdf";
import { PRINTING_ROUTES, CHROMIUM_BIN as TRACE_BIN, missingPdfAssets } from "@/scripts/check-pdf-trace.mjs";

const ARCHIVES = ["al2023.tar.br", "chromium.br", "fonts.tar.br", "swiftshader.tar.br"];

/** A fake built app: archives under its node_modules, one font, and a trace per printing route listing `files` (app-relative). */
function app(files: (route: string) => string[]) {
  const root = mkdtempSync(join(tmpdir(), "pdf-trace-"));
  mkdirSync(join(root, CHROMIUM_BIN), { recursive: true });
  for (const a of ARCHIVES) writeFileSync(join(root, CHROMIUM_BIN, a), "x");
  mkdirSync(join(root, "assets/report-fonts"), { recursive: true });
  writeFileSync(join(root, "assets/report-fonts/IBMPlexSans-Regular.woff2"), "x");
  for (const r of PRINTING_ROUTES) {
    const dir = join(root, ".next/server/app", r);
    mkdirSync(dir, { recursive: true });
    const up = "../".repeat(3 + r.split("/").length);
    writeFileSync(join(dir, "route.js.nft.json"), JSON.stringify({ version: 1, files: files(r).map((f) => up + f) }));
  }
  return root;
}

describe("Chromium archives on Vercel", () => {
  it("are read from the app root's node_modules/@sparticuz/chromium/bin, the traced location", () => {
    expect(chromiumBinDir("/var/task/apps/expenses")).toBe("/var/task/apps/expenses/node_modules/@sparticuz/chromium/bin");
    expect(CHROMIUM_BIN).toBe(TRACE_BIN);
  });

  it("every printing route includes them (and the fonts) in next.config.js at that path", () => {
    const inc = (nextConfig as { outputFileTracingIncludes: Record<string, string[]> }).outputFileTracingIncludes;
    for (const r of PRINTING_ROUTES) {
      expect(inc[`/${r}`]).toContain(`./${TRACE_BIN}/**`);
      expect(inc[`/${r}`]).toContain("./assets/report-fonts/**");
    }
  });

  it("the build check passes when each route ships them under the app root", () => {
    const all = [...ARCHIVES.map((a) => `${TRACE_BIN}/${a}`), "assets/report-fonts/IBMPlexSans-Regular.woff2"];
    expect(missingPdfAssets(app(() => all))).toEqual({});
  });

  it("the build check fails when the archives are only next to the package's pnpm-store path (the deployed failure)", () => {
    const store = "../../node_modules/.pnpm/@sparticuz+chromium@158.0.0/node_modules/@sparticuz/chromium/bin";
    const root = app(() => [...ARCHIVES.map((a) => `${store}/${a}`), "assets/report-fonts/IBMPlexSans-Regular.woff2"]);
    const missing = missingPdfAssets(root);
    expect(Object.keys(missing).sort()).toEqual([...PRINTING_ROUTES].sort());
    expect(missing["api/jobs/run"]).toContain(`${TRACE_BIN}/chromium.br`);
  });

  it("the build check fails for a route that is not built", () => {
    const root = app((r) => (r === "api/cron/jobs" ? [] : [...ARCHIVES.map((a) => `${TRACE_BIN}/${a}`), "assets/report-fonts/IBMPlexSans-Regular.woff2"]));
    expect(Object.keys(missingPdfAssets(root))).toEqual(["api/cron/jobs"]);
  });
});
