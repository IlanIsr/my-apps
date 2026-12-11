/**
 * Runs a command with a connection taken from a protected file as an environment variable — the value never
 * appears in a command line. Prints the command's exit code and, on request, its output (checked for the secret).
 *
 *   node scripts/credentials/with-env.mjs <file>:<VAR> <TARGET_VARIABLE> [--show] -- <command> [args…]
 */
import { spawnSync } from "node:child_process";
import process from "node:process";

import { readUrl, ref, run, stop } from "./lib.mjs";

run(async () => {
  const a = process.argv.slice(2);
  const split = a.indexOf("--");
  if (split < 2) stop("usage: with-env.mjs <file>:<VAR> <TARGET_VARIABLE> [--show] -- <command> [args…]");
  const url = readUrl(ref(a[0]));
  const r = spawnSync(a[split + 1], a.slice(split + 2), { env: { ...process.env, [a[1]]: url }, encoding: "utf8", maxBuffer: 1 << 28 });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const secret = new URL(url).password;
  if (output.includes(secret)) stop("failed: the command's output contains the credential — not shown");
  if (a.includes("--show")) process.stdout.write(output.split("\n").slice(-12).join("\n"));
  console.log(`exit code ${r.status}`);
  return r.status ?? 1;
});
