/** Shared helpers of the credential scripts. Nothing here prints a secret. */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { neon } from "@neondatabase/serverless";

export const APP_ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const SECURE_DIR = `${homedir()}/.config/my-apps/expenses`;
export const TARGETS = JSON.parse(readFileSync(`${APP_ROOT}/scripts/cli-targets.json`, "utf8"));

export const endpointOf = (url) => new URL(url).hostname.split(".")[0].replace(/-pooler$/, "");
export const newPassword = () => randomBytes(32).toString("hex");

/** `file:VARIABLE` → { file, variable }. */
export function ref(text) {
  const i = (text ?? "").lastIndexOf(":");
  if (i <= 0) throw new Stop("expected <file>:<VARIABLE>");
  const file = text.slice(0, i).replace(/^~/, homedir());
  return { file, variable: text.slice(i + 1) };
}

export function readUrl({ file, variable }) {
  const m = readFileSync(file, "utf8").match(new RegExp(`^${variable}=["']?([^"'\\n]+)`, "m"));
  if (!m) throw new Stop(`no ${variable} in the given file`);
  return m[1].trim();
}

/** Writes `VARIABLE=url` to a protected file (0600 in a 0700 directory), replacing it atomically. */
export function writeEnv({ file, variable }, url) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  chmodSync(dirname(file), 0o700);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${variable}=${url}\n`, { mode: 0o600, flag: "wx" });
  renameSync(tmp, file);
  chmodSync(file, 0o600);
}

export const withPassword = (url, password, user) => {
  const u = new URL(url);
  if (user) u.username = user;
  u.password = password;
  return u.href;
};

export async function can(url) {
  try {
    return (await neon(url).query("select 1 as ok"))[0].ok === 1;
  } catch {
    return false;
  }
}

/** Waits until `predicate` holds (the proxy learns a new password after a moment). */
export async function eventually(predicate, tries = 30, ms = 1500) {
  for (let i = 0; i < tries; i++) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, ms));
  }
  return false;
}

/** The endpoint must be the named environment's; production only on explicit request. */
export function assertTarget(env, endpoint, { production = false, disposable = false } = {}) {
  const known = Object.entries(TARGETS).filter(([, t]) => typeof t === "object");
  const owner = known.find(([, t]) => t.endpointId === endpoint)?.[0] ?? null;
  if (disposable) {
    if (owner) throw new Stop(`refused: this endpoint is the ${owner} environment, not a disposable branch`);
    return;
  }
  if (!TARGETS[env] || typeof TARGETS[env] !== "object") throw new Stop("unknown environment");
  if (TARGETS[env].endpointId !== endpoint || owner !== env) throw new Stop("refused: the endpoint is not the one of that environment");
  if (env === "prod" && !production) throw new Stop("refused: production is not authorised");
}

export const mode = (file) => (existsSync(file) ? (statSync(file).mode & 0o777).toString(8) : null);
export const say = (ok, text) => console.log(`${ok ? "pass" : "FAIL"}  ${text}`);
export const args = (name) => {
  const a = process.argv.slice(2);
  return a.includes(name) ? (a[a.indexOf(name) + 1] ?? true) : undefined;
};

/** A refusal or failure worded by these scripts: the only messages ever printed. */
export class Stop extends Error {}
export const stop = (message) => {
  throw new Stop(message);
};
/** Runs a script; an unexpected error is reported by its code only (its text could quote a statement). */
export function run(main) {
  main().then(
    (code) => process.exit(code ?? 0),
    (e) => {
      console.error(e instanceof Stop ? e.message : `failed: ${e?.code ?? e?.name ?? "error"}`);
      process.exit(1);
    },
  );
}
