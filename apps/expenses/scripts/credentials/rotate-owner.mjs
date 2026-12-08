/**
 * Gives one environment's owner role a new, independent password.
 *
 *   node scripts/credentials/rotate-owner.mjs --env <preprod|e2e|test|real|disposable> --endpoint <ep-id>
 *        --from <file>:<VAR> --to <protected file>:<VAR> [--host <endpoint host>] [--link <repository env file>]
 *
 * `--host` is for a branch created from another one (its roles are inherited): the current password is read
 * from `--from` and tried on that host. `--link` replaces the repository's env file by a link to the protected file.
 */
import { existsSync, lstatSync, renameSync, rmSync, symlinkSync } from "node:fs";
import process from "node:process";

import { neon } from "@neondatabase/serverless";

import { args, assertTarget, can, endpointOf, eventually, mode, newPassword, readUrl, ref, run, say, stop, withPassword, writeEnv } from "./lib.mjs";

run(async () => {
  const env = args("--env");
  const endpoint = args("--endpoint");
  const from = ref(args("--from"));
  const to = ref(args("--to"));
  const host = args("--host");
  const link = args("--link");
  if (!env || !endpoint) stop("usage: --env <name> --endpoint <ep-id> --from <file>:<VAR> --to <file>:<VAR>");

  let current = readUrl(from);
  if (host) {
    const u = new URL(current);
    u.hostname = host;
    u.search = "?sslmode=require";
    current = u.href;
  }
  if (endpointOf(current) !== endpoint) stop("refused: the connection is not on the expected endpoint");
  assertTarget(env, endpoint, { production: process.argv.includes("--production"), disposable: env === "disposable" });

  if (!(await can(current))) stop("failed: the current credential does not open this database");
  const role = decodeURIComponent(new URL(current).username);
  const next = withPassword(current, newPassword());
  // the new connection is stored (pending) before the password changes: a failure never leaves a password nobody has
  const pending = { file: `${to.file}.pending`, variable: to.variable };
  writeEnv(pending, next);
  const changed = await neon(current).query(`ALTER ROLE "${role}" PASSWORD '${new URL(next).password}'`).then(() => null, (e) => e?.code ?? e?.name ?? "error");
  if (changed !== null) {
    rmSync(pending.file, { force: true });
    stop(`failed: the password was not changed (${changed})`);
  }
  const fresh = await eventually(() => can(next));
  const stale = !(await eventually(async () => !(await can(current)), 20));
  if (!fresh) stop("failed: the new credential does not open the database — the pending file is kept for recovery");
  renameSync(pending.file, to.file);
  say(fresh, `${env}: the new credential opens the database`);
  say(!stale, `${env}: the previous credential is refused`);
  say(mode(to.file) === "600", `${env}: protected file written (mode ${mode(to.file)})`);
  if (link) {
    if (existsSync(link) || lstatSync(link, { throwIfNoEntry: false })) rmSync(link, { force: true });
    symlinkSync(to.file, link);
    say(readUrl({ file: link, variable: to.variable }) === next, `${env}: the repository's env file is now a link to the protected file`);
  }
  return fresh && !stale ? 0 : 1;
});
