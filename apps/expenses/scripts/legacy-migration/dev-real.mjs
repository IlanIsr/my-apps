/**
 * Starts Expenses V1 locally against the dedicated real-data branch, for the user's manual acceptance (Phase 12.7).
 * Temporary tooling. The connection comes from the protected credential file only (never an argument, never printed);
 * the server listens on the loopback interface only; email, scheduled-job and AI credentials are blanked so nothing can
 * be sent or generated from this environment.
 *
 *   node scripts/legacy-migration/dev-real.mjs [--port 3014]
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { targetUrl } from "./target.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const real = JSON.parse(readFileSync(`${root}/scripts/cli-targets.json`, "utf8")).real;
const { url, endpoint } = targetUrl("v1-real", real.endpointId);
const port = process.argv.includes("--port") ? process.argv[process.argv.indexOf("--port") + 1] : "3014";
if (!/^\d{4,5}$/.test(port ?? "")) throw new Error("invalid port");
console.log(`Expenses V1 — real data (branch v1-real, endpoint ${endpoint}) — http://localhost:${port} — loopback only, no email, no scheduled job`);
const child = spawn(`${root}/node_modules/.bin/next`, ["dev", "-H", "127.0.0.1", "-p", port], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, DATABASE_URL: url, RESEND_API_KEY: "", CRON_SECRET: "", AI_GATEWAY_API_KEY: "", AI_PHOTO_ENABLED: "", EXPENSES_REAL_DATA: "1" },
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child.kill(s));
child.on("exit", (code) => process.exit(code ?? 0));
