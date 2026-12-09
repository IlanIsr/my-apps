/**
 * Fingerprints the application's data through a given credential, in one READ ONLY transaction (digests and
 * counts only, computed inside the database), and compares it: with a fingerprint saved earlier (nothing
 * changed during an operation) and, for information, with the backup's manifest.
 *
 *   node scripts/credentials/verify-data.mjs --env <name> --endpoint <ep-id> --url <file>:<VAR> [--save <file>] [--same-as <file>] [--production]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import process from "node:process";

import { neon } from "@neondatabase/serverless";

import { differences, invariantFailures, verificationSql } from "../legacy-migration/verify-sql.mjs";
import { args, assertTarget, endpointOf, readUrl, ref, run, say, stop } from "./lib.mjs";

run(async () => {
  const env = args("--env");
  const endpoint = args("--endpoint");
  if (!env || !endpoint || !args("--url")) stop("usage: --env <name> --endpoint <ep-id> --url <file>:<VAR> [--save <file>] [--same-as <file>]");
  const url = readUrl(ref(args("--url")));
  if (endpointOf(url) !== endpoint) stop("refused: the connection is not on the expected endpoint");
  assertTarget(env, endpoint, { production: process.argv.includes("--production") });
  const sql = neon(url);
  const [[fp], [who], journal] = await sql.transaction([sql.query(verificationSql()), sql.query("select current_user as u"), sql.query("select count(*)::int as n from drizzle.__drizzle_migrations")], { readOnly: true });
  const now = { fingerprint: fp.r, journal: journal[0].n };
  let ok = true;
  const check = (pass, text) => {
    ok &&= pass;
    say(pass, text);
  };
  console.log(`      read as role ${who.u === "neondb_owner" ? "owner" : who.u}; journal: ${now.journal} migration(s)`);
  check(invariantFailures(now.fingerprint).length === 0, "relationships hold (no orphan, one owner, receipt links)");
  const manifest = `${homedir()}/expenses-backups/phase12/manifest-expenses-prod-2026-12-01.json`;
  if (existsSync(manifest)) {
    const d = differences(JSON.parse(readFileSync(manifest, "utf8")).fingerprint, now.fingerprint);
    console.log(`      ${d.length === 0 ? "identical to" : "differs from"} the backup's manifest${d.length ? ` (${d.length} item(s) — expected if the application was used since)` : ""}`);
  }
  const same = args("--same-as");
  if (same) {
    const before = JSON.parse(readFileSync(same.replace(/^~/, homedir()), "utf8"));
    const d = differences(before.fingerprint, now.fingerprint);
    check(d.length === 0 && before.journal === now.journal, `data and journal identical to the fingerprint saved before the operation${d.length ? ` (${d.length} difference(s))` : ""}`);
  }
  const save = args("--save");
  if (save) writeFileSync(save.replace(/^~/, homedir()), `${JSON.stringify({ takenAt: new Date().toISOString(), ...now }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  return ok ? 0 : 1;
});
