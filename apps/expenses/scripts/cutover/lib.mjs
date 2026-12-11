/**
 * Phase 13 cutover — shared helpers of the temporary cutover tooling (deleted after the cutover, CUTOVER.md §8).
 * Never prints a secret or an identifier: owners are named by their role in the owner map (`development`,
 * `production`), credentials are read from protected files only.
 */
import process from "node:process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const PHASE13 = `${homedir()}/expenses-backups/phase13`;
export const OWNER_MAP = `${homedir()}/expenses-backups/phase12/owner-map.json`;
export const TARGETS = JSON.parse(readFileSync(`${ROOT}/scripts/cli-targets.json`, "utf8"));
/** The endpoints of every environment the application uses (production, preprod, e2e, test, the real-data branch). */
export const KNOWN = Object.fromEntries(Object.entries(TARGETS).filter(([, t]) => typeof t === "object").map(([k, t]) => [t.endpointId, k]));

export class Stop extends Error {}
export const stop = (m) => {
  throw new Stop(m);
};
export const say = (ok, text) => console.log(`${ok ? "pass" : "FAIL"}  ${text}`);
export const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
export const flag = (name) => process.argv.includes(name);

/** `<file>:<VARIABLE>` → the connection URL it holds (never printed). */
export function readUrl(ref) {
  const [file, variable] = ref.split(":");
  if (!existsSync(file)) stop("credential file missing");
  const m = readFileSync(file, "utf8").match(new RegExp(`^${variable}=["']?([^"'\\n]+)`, "m"));
  if (!m) stop("credential variable missing");
  return m[1];
}
export const endpointOf = (url) => new URL(url).hostname.split(".")[0].replace(/-pooler$/, "");

/**
 * A cutover target is a branch no environment uses: the real-data branch, production and every application
 * environment are refused, whatever the command.
 */
export function assertDisposable(url, expected) {
  const ep = endpointOf(url);
  if (expected && ep !== expected) stop("the credential is not on the expected endpoint");
  if (KNOWN[ep]) stop(`refused: this endpoint is the ${KNOWN[ep]} environment`);
  return ep;
}

/** The two identities of the owner map; `--owner-map <protected json>` names another map of the same shape (a synthetic rehearsal). */
export function owners() {
  const m = JSON.parse(readFileSync(arg("--owner-map") ?? OWNER_MAP, "utf8"));
  const development = m.destinations["v1-real"].ownerId;
  const production = m.destinations.production.ownerId;
  if (!/^user_[A-Za-z0-9]+$/.test(development) || !/^user_[A-Za-z0-9]+$/.test(production) || development === production) stop("owner map unusable");
  return { development, production };
}

export function run(main) {
  main().then(
    (code) => process.exit(code ?? 0),
    (e) => {
      console.error(e instanceof Stop ? e.message : `failed: ${e.code ?? e.name}${e.code === "42725" || e.code === "42883" ? ` (${String(e.message).slice(0, 120)})` : ""}`);
      process.exit(1);
    },
  );
}
