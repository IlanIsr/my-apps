/**
 * Phase 13 (D-1 option B) — rewrites the owner identity of the V1 data on a candidate branch, from the development
 * identity of the real-data branch to the production identity of the private owner map, in ONE transaction:
 *
 * 1. the foreign keys that carry the owner (composite keys) are recorded, dropped, and re-created afterwards with
 *    their exact definitions — each re-creation re-validates every row;
 * 2. the application's triggers are disabled for the transaction (they would touch timestamps, revisions,
 *    closings and refuse the append-only audit), then re-enabled exactly as they were;
 * 3. every `owner_id` column of the V1 schema, the audit entries that name the owner (`entity_id`) and the audit
 *    contents that embed it (`before` / `after`) are rewritten — nothing else;
 * 4. before committing: no development identity left anywhere, the same constraint definitions and trigger states
 *    as before; otherwise everything is rolled back.
 *
 * Refuses: an environment's endpoint (the real-data branch, production, preprod, e2e, test), a database where the
 * development identity no longer appears (a second run), any third identity. Dry run unless `--apply`.
 *
 *   node scripts/cutover/owner-rewrite.mjs --endpoint <ep-id> --credential <file>:<VAR> [--owner-map <protected json>] [--apply]
 */
import { Pool } from "@neondatabase/serverless";

import { readUrl, ref } from "../credentials/lib.mjs";
import { assertDisposable, arg, flag, owners, run, say, stop } from "./lib.mjs";

const FKS = `select c.conname, c.conrelid::regclass::text tbl, pg_get_constraintdef(c.oid) def from pg_constraint c
  where c.contype = 'f' and c.connamespace = 'fin'::regnamespace
    and exists (select 1 from unnest(c.conkey) k join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k where a.attname = 'owner_id')
  order by 2, 1`;
const TRIGGERS = `select c.oid::regclass::text tbl, t.tgname, t.tgenabled::text state from pg_trigger t join pg_class c on c.oid = t.tgrelid
  where c.relnamespace = 'fin'::regnamespace and not t.tgisinternal order by 1, 2`;
const OWNER_TABLES = `select c.oid::regclass::text tbl from pg_class c join pg_attribute a on a.attrelid = c.oid
  where c.relnamespace = 'fin'::regnamespace and c.relkind = 'r' and a.attname = 'owner_id' and not a.attisdropped order by 1`;
const ALL_CONSTRAINTS = `select md5(string_agg(conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid), E'\\n' order by conrelid::regclass::text, conname)) d
  from pg_constraint where connamespace in ('fin'::regnamespace, 'public'::regnamespace)`;
const TRIGGER_LIST = `select c.oid::regclass::text || ' ' || t.tgname || ' ' || t.tgenabled::text || ' ' || pg_get_triggerdef(t.oid) x
  from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relnamespace in ('fin'::regnamespace, 'public'::regnamespace) and not t.tgisinternal`;

/** Every application trigger with its definition and state, sorted (internal foreign-key triggers are renamed by a re-creation). */
const triggerList = async (c) => (await c.query(TRIGGER_LIST)).rows.map((r) => r.x).sort().join("\n");

/** Rows of the schema that still hold the given identity (exactly or embedded), in every text / json column. */
async function holding(c, id) {
  const cols = (
    await c.query(`select table_schema s, table_name t, column_name col from information_schema.columns
      where table_schema in ('public', 'fin') and data_type in ('text', 'character varying', 'jsonb', 'json')
      and (table_schema, table_name) in (select table_schema, table_name from information_schema.tables where table_type = 'BASE TABLE')`)
  ).rows;
  let n = 0;
  for (const x of cols) n += (await c.query(`select count(*)::int n from "${x.s}"."${x.t}" where strpos("${x.col}"::text, $1::text) > 0`, [id])).rows[0].n;
  return n;
}

run(async () => {
  const endpoint = arg("--endpoint");
  const url = readUrl(ref(arg("--credential") ?? stop("usage: --endpoint <ep-id> --credential <file>:<VAR> [--apply]")));
  assertDisposable(url, endpoint ?? stop("--endpoint is required"));
  const { development, production } = owners();
  const apply = flag("--apply");
  const pool = new Pool({ connectionString: url });
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local lock_timeout = '10s'");
    const tables = (await c.query(OWNER_TABLES)).rows.map((r) => r.tbl);
    const third = (await c.query(`select count(*)::int n from (${tables.map((t) => `select owner_id from ${t} where owner_id not in ($1::text, $2::text)`).join(" union all ")}) z`, [development, production])).rows[0].n;
    if (third) stop("refused: a third identity owns V1 data");
    const before = { dev: await holding(c, development), constraints: (await c.query(ALL_CONSTRAINTS)).rows[0].d, triggers: await triggerList(c) };
    if (before.dev === 0) stop("refused: the development identity does not appear — already rewritten (a second run is refused)");
    const fks = (await c.query(FKS)).rows;
    const triggers = (await c.query(TRIGGERS)).rows;
    if (triggers.some((t) => t.state !== "O")) stop("refused: a trigger is not in its ordinary state");
    const triggerTables = [...new Set(triggers.map((t) => t.tbl))];
    console.log(`V1 tables with an owner: ${tables.length}; owner foreign keys: ${fks.length}; tables with application triggers: ${triggerTables.length}; rows holding the development identity: ${before.dev}`);

    for (const t of triggerTables) await c.query(`alter table ${t} disable trigger user`);
    for (const f of fks) await c.query(`alter table ${f.tbl} drop constraint "${f.conname}"`);
    let updated = 0;
    for (const t of tables) updated += (await c.query(`update ${t} set owner_id = $2::text where owner_id = $1`, [development, production])).rowCount;
    const audit = (await c.query(`update fin.audit_log set entity_id = case when entity_id = $1::text then $2::text else entity_id end,
        "before" = case when strpos("before"::text, $1::text) > 0 then replace("before"::text, $1::text, $2::text)::jsonb else "before" end,
        "after" = case when strpos("after"::text, $1::text) > 0 then replace("after"::text, $1::text, $2::text)::jsonb else "after" end
      where entity_id = $1::text or strpos(coalesce("before"::text, ''), $1::text) > 0 or strpos(coalesce("after"::text, ''), $1::text) > 0`, [development, production])).rowCount;
    for (const f of fks) await c.query(`alter table ${f.tbl} add constraint "${f.conname}" ${f.def}`);
    for (const t of triggerTables) await c.query(`alter table ${t} enable trigger user`);

    const after = { dev: await holding(c, development), constraints: (await c.query(ALL_CONSTRAINTS)).rows[0].d, triggers: await triggerList(c) };
    const checks = [
      [after.dev === 0, "no row of the database holds the development identity any more"],
      [after.constraints === before.constraints, `every constraint has its exact previous definition (${fks.length} owner foreign keys re-created and re-validated)`],
      [after.triggers === before.triggers, "every trigger has its exact previous definition and state"],
    ];
    for (const [ok, text] of checks) say(ok, text);

    console.log(`owner columns rewritten: ${updated} rows in ${tables.length} tables; audit entries rewritten: ${audit}`);
    if (!checks.every(([ok]) => ok)) {
      await c.query("rollback");
      console.log("rolled back: nothing changed");
      return 1;
    }
    if (!apply) {
      await c.query("rollback");
      console.log("dry run: rolled back — add --apply to commit");
      return 0;
    }
    await c.query("commit");
    console.log("committed");
    return 0;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
    await pool.end();
  }
});
