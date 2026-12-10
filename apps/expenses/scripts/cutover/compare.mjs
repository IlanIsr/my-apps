/**
 * Phase 13 (D-1 option B) — proves that a candidate branch holds exactly the accepted data of its source (the
 * real-data branch), except the owner identity: both read in READ ONLY transactions.
 * - schema: columns, constraints, indexes, application triggers (definition + state), functions, views, sequences
 *   (with their current values) — identical;
 * - data: for every table of `public`, `fin` and `drizzle`, the row count and a digest of every row — the source's
 *   rows with the development identity replaced by the production one must equal the candidate's rows.
 * Prints table names, counts and pass / fail only.
 *
 *   node scripts/cutover/compare.mjs --source <file>:<VAR> --candidate <file>:<VAR> --endpoint <candidate ep-id> [--same-identity]
 *
 * `--same-identity`: compare without mapping (the candidate before its rewrite).
 */
import { Pool } from "@neondatabase/serverless";

import { readUrl, ref } from "../credentials/lib.mjs";
import { KNOWN, arg, assertDisposable, endpointOf, flag, owners, run, say, stop } from "./lib.mjs";

const SCHEMA = {
  columns: `select table_schema || '.' || table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') x
    from information_schema.columns where table_schema in ('public', 'fin', 'drizzle')`,
  constraints: `select conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) x from pg_constraint where connamespace in ('public'::regnamespace, 'fin'::regnamespace, 'drizzle'::regnamespace)`,
  indexes: `select schemaname || ' ' || indexdef x from pg_indexes where schemaname in ('public', 'fin', 'drizzle')`,
  triggers: `select c.oid::regclass::text || ' ' || t.tgname || ' ' || t.tgenabled::text || ' ' || pg_get_triggerdef(t.oid) x
    from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relnamespace in ('public'::regnamespace, 'fin'::regnamespace) and not t.tgisinternal`,
  functions: `select p.oid::regprocedure::text || ' ' || md5(p.prosrc) x from pg_proc p where p.pronamespace in ('public'::regnamespace, 'fin'::regnamespace)`,
  views: `select schemaname || '.' || viewname || ' ' || md5(definition) x from pg_views where schemaname in ('public', 'fin')`,
  sequences: `select schemaname || '.' || sequencename || ' ' || coalesce(last_value::text, 'unused') x from pg_sequences where schemaname in ('public', 'fin', 'drizzle')`,
};

async function read(url, map) {
  const pool = new Pool({ connectionString: url });
  const c = await pool.connect();
  try {
    await c.query("begin transaction read only");
    const schema = {};
    for (const [k, q] of Object.entries(SCHEMA)) schema[k] = (await c.query(q)).rows.map((r) => r.x).sort();
    const tables = (await c.query(`select table_schema s, table_name t from information_schema.tables where table_schema in ('public', 'fin', 'drizzle') and table_type = 'BASE TABLE' order by 1, 2`)).rows;
    const data = {};
    for (const { s, t } of tables) {
      const row = map ? `replace(z::text, $1::text, $2::text)` : `z::text`;
      const r = (await c.query(`select count(*)::int n, coalesce(md5(string_agg(h, '' order by h)), '') d from (select md5(${row}) h from "${s}"."${t}" z) y`, map ?? [])).rows[0];
      data[`${s}.${t}`] = r;
    }
    await c.query("rollback");
    return { schema, data };
  } finally {
    c.release();
    await pool.end();
  }
}

run(async () => {
  const source = readUrl(ref(arg("--source") ?? stop("usage: --source … --candidate … --endpoint …")));
  const candidate = readUrl(ref(arg("--candidate") ?? stop("--candidate is required")));
  if (KNOWN[endpointOf(source)] !== "real") stop("refused: the source must be the real-data branch");
  assertDisposable(candidate, arg("--endpoint") ?? stop("--endpoint is required"));
  const { development, production } = owners();
  const [a, b] = await Promise.all([read(source, flag("--same-identity") ? null : [development, production]), read(candidate, null)]);
  let ok = true;
  for (const k of Object.keys(SCHEMA)) {
    const same = a.schema[k].join("\n") === b.schema[k].join("\n");
    say(same, `schema — ${k}: ${b.schema[k].length} identical`);
    ok &&= same;
  }
  const names = [...new Set([...Object.keys(a.data), ...Object.keys(b.data)])].sort();
  const differing = names.filter((n) => a.data[n]?.n !== b.data[n]?.n || a.data[n]?.d !== b.data[n]?.d);
  const rows = names.reduce((s, n) => s + (b.data[n]?.n ?? 0), 0);
  say(differing.length === 0, `data — ${names.length} tables, ${rows} rows: every row identical to the source${flag("--same-identity") ? "" : " with the owner identity mapped"}`);
  if (differing.length) console.log(`differing tables: ${differing.join(", ")}`);
  return ok && differing.length === 0 ? 0 : 1;
});
