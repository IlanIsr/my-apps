/**
 * Phase 13 — a logical copy of a database (every table of `public`, `fin` and `drizzle`, as JSON rows) in one READ
 * ONLY transaction, written to a protected file (600), with the time and WAL position of the read: the restore point
 * for Neon's point-in-time recovery of that branch. For the synthetic environments (no pg_dump on this machine).
 *
 *   node scripts/cutover/dump-json.mjs --credential <file>:<VAR> --out <protected json>
 */
import { writeFileSync } from "node:fs";

import { Pool } from "@neondatabase/serverless";

import { readUrl, ref } from "../credentials/lib.mjs";
import { KNOWN, arg, endpointOf, run, stop } from "./lib.mjs";

run(async () => {
  const url = readUrl(ref(arg("--credential") ?? stop("usage: --credential … --out …")));
  const out = arg("--out");
  if (!out?.includes("/expenses-backups/")) stop("--out must be in the protected folder");
  const kind = KNOWN[endpointOf(url)];
  if (kind === "prod" || kind === "real") stop("refused: synthetic environments only");
  const pool = new Pool({ connectionString: url });
  const c = await pool.connect();
  try {
    await c.query("begin transaction isolation level repeatable read read only");
    const at = (await c.query("select now() t, pg_current_wal_lsn()::text lsn")).rows[0];
    const tables = (await c.query(`select table_schema s, table_name t from information_schema.tables where table_schema in ('public', 'fin', 'drizzle') and table_type = 'BASE TABLE' order by 1, 2`)).rows;
    const data = {};
    let rows = 0;
    for (const { s, t } of tables) {
      data[`${s}.${t}`] = (await c.query(`select * from "${s}"."${t}"`)).rows;
      rows += data[`${s}.${t}`].length;
    }
    await c.query("rollback");
    writeFileSync(out, JSON.stringify({ endpoint: endpointOf(url), environment: kind ?? "disposable", at, data }), { mode: 0o600, flag: "wx" });
    console.log(`${tables.length} tables, ${rows} rows copied at ${new Date(at.t).toISOString()} (restore point recorded)`);
    return 0;
  } finally {
    c.release();
    await pool.end();
  }
});
