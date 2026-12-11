/**
 * Build check (D-026): every route that prints a PDF must ship the pinned
 * @sparticuz/chromium archives and the report fonts at the paths the runtime
 * reads them from — under the app root (`node_modules/@sparticuz/chromium/bin`,
 * `assets/report-fonts`), the working directory of the deployed function.
 * Reads Next's output traces (`.next/server/app/<route>/route.js.nft.json`);
 * exits 1 with the missing files, so a deployment that could not print fails
 * at build time instead of at the first report.
 * Run: node scripts/check-pdf-trace.mjs (after `next build`).
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import process from "node:process";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const PRINTING_ROUTES = ["api/reports/diagnostic", "api/jobs/run", "api/cron/jobs"];
export const CHROMIUM_BIN = ["node_modules", "@sparticuz", "chromium", "bin"].join("/");
export const FONTS_DIR = "assets/report-fonts";

/** Files (app-relative, `/`-separated) a printing route must ship. */
export function requiredFiles(appRoot) {
  const archives = readdirSync(join(appRoot, CHROMIUM_BIN)).filter((f) => f.endsWith(".br"));
  const fonts = readdirSync(join(appRoot, FONTS_DIR)).filter((f) => !f.startsWith("."));
  if (!archives.includes("chromium.br")) throw new Error(`no chromium.br in ${CHROMIUM_BIN}`);
  return [...archives.map((f) => `${CHROMIUM_BIN}/${f}`), ...fonts.map((f) => `${FONTS_DIR}/${f}`)];
}

/**
 * Missing files per route, empty when every route is complete.
 * @param {string} appRoot
 * @returns {Record<string, string[]>}
 */
export function missingPdfAssets(appRoot) {
  const required = requiredFiles(appRoot);
  /** @type {Record<string, string[]>} */
  const out = {};
  for (const route of PRINTING_ROUTES) {
    const nft = join(appRoot, ".next", "server", "app", ...route.split("/"), "route.js.nft.json");
    if (!existsSync(nft)) {
      out[route] = ["(no trace: route not built)"];
      continue;
    }
    const files = JSON.parse(readFileSync(nft, "utf8")).files.map((f) => relative(appRoot, resolve(dirname(nft), f)).split(sep).join("/"));
    const have = new Set(files);
    const missing = required.filter((f) => !have.has(f));
    if (missing.length) out[route] = missing;
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const missing = missingPdfAssets(appRoot);
  const routes = Object.keys(missing);
  if (routes.length) {
    for (const r of routes) console.error(`[check-pdf-trace] ${r}: missing ${missing[r].join(", ")}`);
    process.exit(1);
  }
  console.log(`[check-pdf-trace] ${PRINTING_ROUTES.length} printing routes ship the Chromium archives and report fonts`);
}
