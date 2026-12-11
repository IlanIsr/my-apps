/**
 * P13-1 — the only way the schema of a shared database changes: explicitly, with the environment's migration
 * (owner) credential, never inside an application build and never with a runtime credential.
 *
 *   node scripts/db/migrate.mjs --env preprod|e2e|test|real|prod [--expect <applied count>] [--apply] [--confirm-prod]
 *   node scripts/db/migrate.mjs --env disposable --endpoint <ep-id> --credential <protected file>:<VARIABLE> [--apply]
 *
 * Guards: the credential comes from the environment's protected file (never an argument, never printed); its endpoint
 * must be the one `scripts/cli-targets.json` names for that environment (a disposable branch: an endpoint no
 * environment uses); the journal must be the code's or a strict prefix of it (`--expect` pins the count); production
 * needs `--confirm-prod`. A dry run by default; `--apply` applies every pending migration in one transaction, then
 * checks the journal equals the code's. Recovery: the transaction is all-or-nothing — on failure nothing is applied;
 * after a successful migration that must be undone, restore the branch (Neon) from the backup taken before it.
 */
import process from "node:process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";

import { migrationState } from "./state.mjs";

const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const fail = (message) => {
  console.error(`refused: ${message}`);
  process.exit(1);
};
const root = fileURLToPath(new URL("../..", import.meta.url));
const migrationsFolder = `${root}/drizzle`;
const targets = JSON.parse(readFileSync(`${root}/scripts/cli-targets.json`, "utf8"));
const known = Object.entries(targets).filter(([, t]) => typeof t === "object");
const config = `${homedir()}/.config/my-apps/expenses`;
const CREDENTIALS = {
  preprod: [`${config}/preprod.env`, "DATABASE_URL"],
  e2e: [`${config}/e2e.env`, "EXPENSES_E2E_DATABASE_URL"],
  test: [`${config}/test.env`, "EXPENSES_TEST_DATABASE_URL"],
  prod: [`${config}/prod-owner.env`, "EXPENSES_PROD_OWNER_DATABASE_URL"],
  real: [`${homedir()}/expenses-backups/phase12/v1-real.env`, "LEGACY_MIGRATION_DATABASE_URL"],
};

const env = arg("--env");
const apply = process.argv.includes("--apply");
let file, variable, expected;
if (env === "disposable") {
  const c = arg("--credential");
  expected = arg("--endpoint");
  if (!c || !expected) fail("a disposable branch needs --endpoint and --credential <file>:<VARIABLE>");
  [file, variable] = c.split(":");
  if (known.some(([, t]) => t.endpointId === expected)) fail("that endpoint belongs to an environment, not a disposable branch");
} else if (env && CREDENTIALS[env] && targets[env]) {
  [file, variable] = CREDENTIALS[env];
  expected = targets[env].endpointId;
  if (env === "prod" && !process.argv.includes("--confirm-prod")) fail("production needs --confirm-prod (and the user's authorisation)");
} else fail("usage: --env preprod|e2e|test|real|prod|disposable …");

const line = readFileSync(file, "utf8").match(new RegExp(`^${variable}=["']?([^"'\\n]+)`, "m"));
if (!line) fail("the credential file has no such variable");
const url = line[1];
const endpoint = new URL(url).hostname.split(".")[0].replace(/-pooler$/, "");
if (endpoint !== expected) fail("the credential does not point at the expected endpoint");

const code = readMigrationFiles({ migrationsFolder });
const pool = new Pool({ connectionString: url });
const journal = async () => {
  const exists = (await pool.query(`select to_regclass('drizzle.__drizzle_migrations') is not null as e`)).rows[0].e;
  return exists ? (await pool.query(`select hash, created_at from drizzle.__drizzle_migrations order by created_at`)).rows : [];
};
try {
  const before = migrationState(code, await journal());
  console.log(`target: ${env} (endpoint ${endpoint}) — journal ${before.status}, ${before.applied} / ${code.length}`);
  if (before.status === "diverged" || before.status === "ahead") fail(`the database journal is ${before.status}`);
  if (arg("--expect") !== undefined && Number(arg("--expect")) !== before.applied) fail(`expected ${arg("--expect")} applied migration(s), found ${before.applied}`);
  if (before.status === "current") console.log("nothing to do: every migration is applied");
  else if (!apply) console.log(`dry run: migration(s) ${before.pending.join(", ")} would be applied in one transaction; add --apply`);
  else {
    await migrate(drizzle(pool), { migrationsFolder });
    const after = migrationState(code, await journal());
    console.log(`applied ${after.applied - before.applied} migration(s): journal ${after.status}, ${after.applied} / ${code.length}`);
    if (after.status !== "current") process.exitCode = 1;
  }
} catch (e) {
  console.error(`failed: ${e.code ?? e.name} — nothing is applied unless the journal says so`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
