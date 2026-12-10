/**
 * Phase 13 — gives a branch created for the cutover (rehearsal or production candidate) credentials of its own.
 * A Neon branch inherits its parent's roles **with their passwords**: until this runs, the parent's credential opens
 * the branch. For every login role of the branch: a new random password (set in the statement that installs it,
 * never printed), written to a protected file (`~/expenses-backups/phase13/<name>-<role>.env`, 600 in a 700
 * directory); then checks that the new credential opens the branch and that every inherited one is refused.
 *
 *   node scripts/cutover/isolate.mjs --endpoint <ep-id> --name <label> --from <file>:<VAR> [--inherited <file>:<VAR> …]
 *
 * `--from`: the parent's owner credential (its password is the branch owner's until now); `--inherited`: any other
 * parent credential to prove refused afterwards (e.g. the parent's runtime role). Refuses every environment's endpoint.
 */
import process from "node:process";
import { neon } from "@neondatabase/serverless";

import { can, eventually, newPassword, readUrl as readRef, ref, withPassword, writeEnv } from "../credentials/lib.mjs";
import { PHASE13, assertDisposable, arg, run, say, stop } from "./lib.mjs";

const SYSTEM = new Set(["cloud_admin", "neon_superuser", "neon_service", "neon_utils", "authenticator", "anonymous", "authenticated"]);

run(async () => {
  const endpoint = arg("--endpoint");
  const name = arg("--name");
  if (!endpoint || !/^[a-z0-9-]+$/.test(name ?? "")) stop("usage: --endpoint <ep-id> --name <label> --from <file>:<VAR>");
  const parent = readRef(ref(arg("--from")));
  const inherited = process.argv.flatMap((a, i) => (a === "--inherited" ? [readRef(ref(process.argv[i + 1]))] : []));
  const on = (url) => {
    const u = new URL(url);
    u.hostname = u.hostname.replace(/^ep-[a-z0-9-]+?(?=(-pooler)?\.)/, endpoint);
    return u.href;
  };
  const owner = on(parent);
  assertDisposable(owner, endpoint);
  const opened = await can(owner);
  say(opened, "inherited behaviour: the parent's owner credential opens the new branch (before isolation)");
  if (!opened) return 1;
  const sql = neon(owner);
  const me = (await sql.query("select current_user u"))[0].u;
  const roles = (await sql.query(`select rolname from pg_roles where rolcanlogin order by rolname`)).map((r) => r.rolname).filter((r) => !SYSTEM.has(r) && !r.startsWith("pg_"));
  console.log(`login roles on the branch: ${roles.join(", ")}`);
  const fresh = {};
  for (const role of roles) {
    const url = withPassword(owner, newPassword(), role);
    const file = { file: `${PHASE13}/${name}-${role}.env`, variable: "DATABASE_URL" };
    writeEnv({ file: `${file.file}.pending`, variable: file.variable }, url);
    await sql.query(`ALTER ROLE "${role}" PASSWORD '${new URL(url).password}'`);
    const { renameSync } = await import("node:fs");
    renameSync(`${file.file}.pending`, file.file);
    fresh[role] = url;
  }
  let ok = true;
  for (const [role, url] of Object.entries(fresh)) {
    const works = await eventually(() => can(url));
    say(works, `${role}: its own new credential opens the branch (stored in the protected folder)`);
    ok &&= works;
  }
  for (const [i, url] of [owner, ...inherited.map(on)].entries()) {
    const refused = !(await can(url));
    say(refused, `inherited credential ${i + 1} (${new URL(url).username}) is refused on the branch`);
    ok &&= refused;
  }
  // the text of ALTER ROLE … PASSWORD stays in the statement statistics until reset or restart
  const reset = await neon(fresh[me]).query("select pg_stat_statements_reset()").then(() => true, () => false);
  console.log(reset ? "statement statistics reset" : "statement statistics not resettable by this role: restart the endpoint");
  return ok ? 0 : 1;
});
