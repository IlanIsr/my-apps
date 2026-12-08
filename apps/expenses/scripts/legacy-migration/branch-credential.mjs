/**
 * Gives a newly created non-production Neon branch its own database password
 * without ever showing a secret:
 *
 * 1. connects to the given endpoint with the password the branch was created
 *    with, read from a local env file (never printed, never an argument);
 * 2. sets a random password generated here (ALTER ROLE applies to that branch only);
 * 3. writes the new connection string to a protected local file (mode 600,
 *    refuses to overwrite) and checks that it works and that the previous
 *    password no longer does.
 *
 * Refuses every endpoint the application already uses (production, preprod, e2e, test).
 *
 *   node scripts/legacy-migration/branch-credential.mjs <name> <endpoint host> <env file> <variable>
 */
import process from "node:process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { neon } from "@neondatabase/serverless";

import { PROTECTED_DIR } from "./source.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const [name, host, envFile, envVar] = process.argv.slice(2);
if (!/^[a-z0-9-]+$/.test(name ?? "") || !/^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/.test(host ?? "") || !envFile || !/^[A-Z_]+$/.test(envVar ?? "")) {
  console.error("usage: branch-credential.mjs <name> <endpoint host> <env file> <variable>");
  process.exit(2);
}
const endpoint = host.split(".")[0];
const targets = JSON.parse(readFileSync(`${root}/scripts/cli-targets.json`, "utf8"));
const known = Object.entries(targets).filter(([k, t]) => typeof t === "object" && k !== "real").map(([, t]) => t.endpointId);
if (known.includes(endpoint)) {
  console.error("refused: this endpoint belongs to an environment the application uses");
  process.exit(1);
}
const out = `${PROTECTED_DIR}/phase12/${name}.env`;
if (existsSync(out)) {
  console.error("refused: a credential file of that name already exists");
  process.exit(1);
}
const previous = new URL(readFileSync(envFile, "utf8").match(new RegExp(`^${envVar}=["']?([^"'\\n]+)`, "m"))[1]);
const urlWith = (password) => {
  const u = new URL(previous.href);
  u.hostname = host;
  u.password = password;
  u.search = "?sslmode=require";
  return u.href;
};
const can = async (url) => {
  try {
    return (await neon(url).query("select 1 as ok"))[0].ok === 1;
  } catch {
    return false;
  }
};
if (!(await can(urlWith(previous.password)))) {
  console.error("failed: that password does not open this branch");
  process.exit(1);
}
const password = randomBytes(32).toString("hex");
await neon(urlWith(previous.password)).query(`ALTER ROLE "${previous.username}" PASSWORD '${password}'`);
mkdirSync(`${PROTECTED_DIR}/phase12`, { recursive: true, mode: 0o700 });
writeFileSync(out, `LEGACY_MIGRATION_DATABASE_URL=${urlWith(password)}\n`, { mode: 0o600, flag: "wx" });
// the proxy may take a moment to learn the new password
let fresh = false;
for (let i = 0; i < 20 && !fresh; i++) {
  fresh = await can(urlWith(password));
  if (!fresh) await new Promise((r) => setTimeout(r, 1500));
}
const stale = await can(urlWith(previous.password));
console.log(`${fresh ? "pass" : "FAIL"}  the branch opens with its own password (kept in the protected folder)`);
console.log(`${stale ? "FAIL" : "pass"}  the previous password no longer opens it`);
process.exit(fresh && !stale ? 0 : 1);
