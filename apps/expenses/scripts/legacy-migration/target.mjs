/**
 * The database a migration script may reach: only the one named by a
 * protected credential file, and never an endpoint of an environment the
 * application uses (production, preprod, e2e, test), whatever the file says.
 */
import process from "node:process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PROTECTED_DIR } from "./source.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

export function endpointOf(url) {
  return new URL(url).hostname.split(".")[0].replace(/-pooler$/, "");
}

/** `name` → the URL of `~/expenses-backups/phase12/<name>.env`; `expectedEndpoint` pins it when the caller knows it. */
export function targetUrl(name, expectedEndpoint) {
  if (!/^[a-z0-9-]+$/.test(name ?? "")) throw new Error("missing or invalid target name");
  const line = readFileSync(`${PROTECTED_DIR}/phase12/${name}.env`, "utf8").match(/^LEGACY_MIGRATION_DATABASE_URL=(.+)$/m);
  if (!line) throw new Error("the credential file has no LEGACY_MIGRATION_DATABASE_URL");
  const url = line[1].trim();
  const endpoint = endpointOf(url);
  const targets = JSON.parse(readFileSync(`${root}/scripts/cli-targets.json`, "utf8"));
  const forbidden = Object.entries(targets).filter(([k, t]) => typeof t === "object" && k !== "real").map(([, t]) => t.endpointId);
  if (forbidden.includes(endpoint)) throw new Error("refused: this endpoint belongs to an environment the application uses");
  for (const v of ["DATABASE_URL", "EXPENSES_PROD_DATABASE_URL", "EXPENSES_E2E_DATABASE_URL", "EXPENSES_TEST_DATABASE_URL"]) {
    if (process.env[v] && endpointOf(process.env[v]) === endpoint) throw new Error(`refused: the target is the database of ${v}`);
  }
  if (expectedEndpoint && endpoint !== expectedEndpoint) throw new Error("refused: the credential file does not point at the expected endpoint");
  return { url, endpoint };
}
