/**
 * Phase 13 — read-only inspection of a database for the owner rewrite (one READ ONLY transaction):
 * every column that can hold an owner identity (owner columns, text, json) and how many rows hold the development
 * or the production identity of the owner map, or another one. Prints table and column names and counts only.
 *
 *   node scripts/cutover/inspect.mjs --credential <file>:<VARIABLE> [--allow-real]
 */
import { Pool } from "@neondatabase/serverless";

import { KNOWN, arg, endpointOf, flag, owners, readUrl, run, stop } from "./lib.mjs";

run(async () => {
  const url = readUrl(arg("--credential") ?? stop("usage: --credential <file>:<VARIABLE>"));
  const ep = endpointOf(url);
  if (KNOWN[ep] && !(KNOWN[ep] === "real" && flag("--allow-real"))) stop(`refused: ${KNOWN[ep]} (read-only inspection of the real-data branch needs --allow-real)`);
  const { development, production } = owners();
  const pool = new Pool({ connectionString: url });
  const c = await pool.connect();
  try {
    await c.query("begin transaction read only");
    const cols = (
      await c.query(`select table_schema s, table_name t, column_name col, data_type type from information_schema.columns
        where table_schema in ('public', 'fin') and data_type in ('text', 'character varying', 'jsonb', 'json')
        and (table_schema, table_name) in (select table_schema, table_name from information_schema.tables where table_type = 'BASE TABLE')
        order by 1, 2, 3`)
    ).rows;
    const rows = [];
    for (const x of cols) {
      const q = `select count(*) filter (where v = $1)::int dev_eq, count(*) filter (where v = $2)::int prod_eq,
          count(*) filter (where v <> $1 and strpos(v, $1) > 0)::int dev_in, count(*) filter (where v <> $2 and strpos(v, $2) > 0)::int prod_in,
          count(*) filter (where v ~ '^user_[A-Za-z0-9]{20,}$' and v <> $1 and v <> $2)::int other_eq,
          count(*) filter (where v ~ 'user_[A-Za-z0-9]{20,}' and strpos(v, $1) = 0 and strpos(v, $2) = 0 and v !~ '^user_[A-Za-z0-9]{20,}$')::int other_in
        from (select "${x.col}"::text v from "${x.s}"."${x.t}") z`;
      const r = (await c.query(q, [development, production])).rows[0];
      if (Object.values(r).some((n) => n > 0)) rows.push({ table: `${x.s}.${x.t}`, column: x.col, ...r });
    }
    const total = (await c.query(`select count(*)::int n from information_schema.tables where table_schema in ('public', 'fin') and table_type = 'BASE TABLE'`)).rows[0].n;
    await c.query("rollback");
    console.log(`endpoint kind: ${KNOWN[ep] ?? "disposable"} — ${total} tables, ${cols.length} text / json columns scanned`);
    console.table(rows);
    const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
    console.log(JSON.stringify({ development: { exact: sum("dev_eq"), embedded: sum("dev_in") }, production: { exact: sum("prod_eq"), embedded: sum("prod_in") }, other: { exact: sum("other_eq"), embedded: sum("other_in") } }));
  } finally {
    c.release();
    await pool.end();
  }
  return 0;
});
