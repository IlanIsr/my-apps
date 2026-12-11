/**
 * Phase 13 — D-6: does a legacy database still hold exactly the data of the 2026-12-01 backup? One READ ONLY
 * transaction running the verification statement of the migration (digests and counts computed in the database),
 * compared with the backup's manifest. Prints the names of the differing digests only, never a value.
 *
 *   node scripts/cutover/legacy-check.mjs --credential <file>:<VAR> [--production] [--lsn]
 *
 * `--production` is needed to read the production endpoint (read-only, during the cutover window). `--lsn` also prints
 * the database's write-ahead-log position read in the same transaction: the bracket that proves a recovery branch taken
 * between two passing checks holds exactly the checked data (CUTOVER.md, the final recovery point).
 */
import { readFileSync } from "node:fs";

import { Pool } from "@neondatabase/serverless";

import { readUrl, ref } from "../credentials/lib.mjs";
import { manifestPath } from "../legacy-migration/manifest.mjs";
import { DEFAULT_DUMP } from "../legacy-migration/source.mjs";
import { differences, invariantFailures, verificationSql } from "../legacy-migration/verify-sql.mjs";
import { KNOWN, arg, endpointOf, flag, run, say, stop } from "./lib.mjs";

run(async () => {
  const url = readUrl(ref(arg("--credential") ?? stop("usage: --credential <file>:<VAR> [--production]")));
  const kind = KNOWN[endpointOf(url)];
  if (kind === "prod" && !flag("--production")) stop("refused: reading production needs --production");
  if (kind && kind !== "prod") stop(`refused: ${kind} is not a legacy database`);
  const manifest = JSON.parse(readFileSync(manifestPath(DEFAULT_DUMP), "utf8"));
  const pool = new Pool({ connectionString: url });
  const c = await pool.connect();
  try {
    await c.query("begin transaction read only");
    const fp = (await c.query(verificationSql())).rows[0].r;
    const lsn = flag("--lsn") ? (await c.query("select pg_current_wal_lsn()::text l")).rows[0].l : null;
    await c.query("rollback");
    if (lsn) console.log(`lsn  ${lsn} at ${new Date().toISOString()}`);
    const diff = differences(manifest.fingerprint, fp);
    const inv = invariantFailures(fp);
    say(diff.length === 0, `legacy data (${kind ?? "disposable copy"}) = the 2026-12-01 manifest: ${diff.length} differing digest(s)${diff.length ? ` — ${diff.join(", ")}` : ""}`);
    say(inv.length === 0, `legacy invariants: ${inv.length} failure(s)`);
    return diff.length === 0 && inv.length === 0 ? 0 : 1;
  } finally {
    c.release();
    await pool.end();
  }
});
