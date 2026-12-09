/**
 * Starts Expenses V1 locally against the dedicated real-data branch, for the user's manual acceptance (Phase 12.7).
 * Temporary tooling. The connection comes from the protected credential file only (never an argument, never printed);
 * the server listens on a loopback address only; email, scheduled-job and AI credentials are blanked so nothing can
 * be sent or generated from this environment.
 *
 * Once the server answers, it is checked the way a visitor meets it: the sign-in page renders, a page without a session
 * redirects to it, the previous application's home page leads to the V1 statistics (its pages are never run here: their
 * first visit writes into the source tables), and no address of this machine other than loopback accepts a connection. A failed check stops the
 * server — a page that only redirects is not proof that the application can be used (REAL-001).
 *
 *   node scripts/legacy-migration/dev-real.mjs [--port 3014]
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { devServerArgs, devServerEnv, externalAddresses } from "./dev-real-options.mjs";
import { targetUrl } from "./target.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const real = JSON.parse(readFileSync(`${root}/scripts/cli-targets.json`, "utf8")).real;
const { url, endpoint } = targetUrl("v1-real", real.endpointId);
const port = process.argv.includes("--port") ? process.argv[process.argv.indexOf("--port") + 1] : "3014";
const args = devServerArgs(port);
const base = `http://localhost:${port}`;
console.log(`Expenses V1 — real data (branch v1-real, endpoint ${endpoint}) — ${base} — loopback only, no email, no scheduled job`);
const child = spawn(`${root}/node_modules/.bin/next`, args, { cwd: root, stdio: "inherit", env: devServerEnv(process.env, url) });
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child.kill(s));
child.on("exit", (code) => process.exit(process.exitCode ?? code ?? 0));

/** True when something accepts a TCP connection there. */
function accepts(host) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port: Number(port), timeout: 1500 });
    const done = (open) => (socket.destroy(), resolve(open));
    socket.once("connect", () => done(true)).once("error", () => done(false)).once("timeout", () => done(false));
  });
}

async function selfCheck() {
  const started = Date.now();
  const laps = [];
  const lap = (label) => laps.push(`${label} ${((Date.now() - started) / 1000).toFixed(1)} s`);
  const deadline = Date.now() + 240_000;
  let page;
  for (;;) {
    try {
      page = await fetch(`${base}/sign-in`, { redirect: "manual", signal: AbortSignal.timeout(120_000) });
      break;
    } catch {
      if (Date.now() > deadline) throw new Error("the server did not answer");
      await sleep(1000);
    }
  }
  lap("answered");
  const html = await page.text();
  lap("page read");
  if (page.status !== 200 || !html.includes("<html")) throw new Error(`the sign-in page answers ${page.status}`);
  // the previous application's home page is never run here: it leads to the V1 statistics…
  const home = await fetch(`${base}/`, { redirect: "manual", signal: AbortSignal.timeout(120_000) });
  const v1 = new URL(home.headers.get("location") ?? "/", base);
  if (home.status !== 307 || v1.origin !== base || v1.pathname !== "/statistics") throw new Error(`the home page answers ${home.status} → ${v1.pathname} instead of leading to the V1 statistics`);
  // …which, without a session, asks to sign in
  const gate = await fetch(`${base}/statistics`, { redirect: "manual", signal: AbortSignal.timeout(120_000) });
  lap("redirect");
  const to = new URL(gate.headers.get("location") ?? "/", base);
  if (gate.status !== 307 || to.origin !== base || to.pathname !== "/sign-in") throw new Error(`a page without a session answers ${gate.status} → ${to.origin}${to.pathname} instead of redirecting to ${base}/sign-in`);
  const outside = externalAddresses(os.networkInterfaces());
  for (const address of outside) if (await accepts(address)) throw new Error("the server accepts connections from outside this machine");
  console.log(`check  sign-in page renders (200) · home → V1 statistics · no session → sign-in (307) · ${outside.length} non-loopback address(es) of this machine refuse the port (${(lap("ports"), laps.join(", "))})`);
}

selfCheck().catch((e) => {
  console.error(`check  FAILED — ${e.message}. The server is stopped.`);
  process.exitCode = 1;
  child.kill("SIGTERM");
});
