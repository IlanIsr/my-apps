/**
 * A restricted runtime role: it reads and writes the application's data and cannot change the structure.
 *
 *   node scripts/credentials/runtime-role.mjs create --env <name> --endpoint <ep-id> --owner <file>:<VAR> --to <protected file>:<VAR> [--role expenses_app] [--journal]
 *   node scripts/credentials/runtime-role.mjs check  --env <name> --endpoint <ep-id> --url <file>:<VAR>
 *   node scripts/credentials/runtime-role.mjs drop   --env <name> --endpoint <ep-id> --owner <file>:<VAR> [--role expenses_app]
 *
 * The environment and its endpoint are named explicitly and checked against the connection; production is
 * refused without `--production` (only with the user's approval of that phase).
 *
 * `--legacy-frozen` (V1 in production, Phase 13): the previous application's tables in `public` become read-only for
 * the role — V1 never writes them — except `public.ai_calls`, the receipt-photo guard rail V1 still uses.
 *
 * `--journal` adds what today's build needs: its migration command re-declares the migration journal
 * (CREATE … IF NOT EXISTS) even when nothing is pending, which Postgres only allows to a role that may
 * create in that schema and in the database.
 */
import { renameSync } from "node:fs";
import process from "node:process";

import { Pool, neon } from "@neondatabase/serverless";

import { args, assertTarget, can, endpointOf, eventually, newPassword, readUrl, ref, run, say, stop, withPassword, writeEnv } from "./lib.mjs";

run(async () => {
  const [command] = process.argv.slice(2);
  const role = args("--role") ?? "expenses_app";
  if (!/^[a-z_][a-z0-9_]*$/.test(role)) stop("invalid role name");
  const SCHEMAS = `(select nspname from pg_namespace where nspname in ('public', 'fin'))`;
  const env = args("--env");
  const endpoint = args("--endpoint");
  const given = args("--owner") ?? args("--url");
  if (!env || !endpoint || !given) stop("usage: runtime-role.mjs create|check|drop --env <name> --endpoint <ep-id> …");
  if (endpointOf(readUrl(ref(given))) !== endpoint) stop("refused: the connection is not on the expected endpoint");
  assertTarget(env, endpoint, { production: process.argv.includes("--production"), disposable: env === "disposable" });

  if (command === "create") {
    const owner = readUrl(ref(args("--owner")));
    const to = ref(args("--to"));
    const sql = neon(owner);
    const url = withPassword(owner, newPassword(), role);
    writeEnv({ file: `${to.file}.pending`, variable: to.variable }, url);
    const database = (await sql.query("select current_database() as d"))[0].d;
    const ownerRole = (await sql.query("select current_user as u"))[0].u;
    await sql.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${new URL(url).password}'`);
    const schemas = (await sql.query(SCHEMAS)).map((r) => r.nspname);
    for (const s of schemas) {
      await sql.query(`GRANT USAGE ON SCHEMA "${s}" TO "${role}"`);
      await sql.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${s}" TO "${role}"`);
      await sql.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "${s}" TO "${role}"`);
      await sql.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA "${s}" TO "${role}"`);
      await sql.query(`ALTER DEFAULT PRIVILEGES FOR ROLE "${ownerRole}" IN SCHEMA "${s}" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${role}"`);
      await sql.query(`ALTER DEFAULT PRIVILEGES FOR ROLE "${ownerRole}" IN SCHEMA "${s}" GRANT USAGE, SELECT ON SEQUENCES TO "${role}"`);
    }
    await sql.query(`GRANT USAGE ON SCHEMA drizzle TO "${role}"`);
    await sql.query(`GRANT SELECT ON ALL TABLES IN SCHEMA drizzle TO "${role}"`);
    if (process.argv.includes("--legacy-frozen")) {
      for (const t of (await sql.query(`select tablename t from pg_tables where schemaname = 'public' and tablename <> 'ai_calls'`)).map((r) => r.t)) {
        await sql.query(`REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "public"."${t}" FROM "${role}"`);
      }
    }
    if (process.argv.includes("--journal")) {
      await sql.query(`GRANT CREATE ON DATABASE "${database}" TO "${role}"`);
      await sql.query(`GRANT CREATE ON SCHEMA drizzle TO "${role}"`);
      await sql.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA drizzle TO "${role}"`);
    }
    const ok = await eventually(() => can(url));
    if (ok) renameSync(`${to.file}.pending`, to.file);
    say(ok, `role ${role} created; its credential opens the database and is stored in the protected folder`);
    return ok ? 0 : 1;
  } else if (command === "check") {
    const url = readUrl(ref(args("--url")));
    const pool = new Pool({ connectionString: url });
    const db = await pool.connect();
    const refused = async (statement) => {
      await db.query("begin");
      try {
        await db.query(statement);
        return false;
      } catch (e) {
        return e.code === "42501";
      } finally {
        await db.query("rollback");
      }
    };
    try {
      // the probes below attempt structure changes (each in a transaction that is rolled back): they are only for a role
      // that must be refused — never run with a role that owns tables or administers roles
      const self = (await db.query(`select (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'fin') and c.relowner = r.oid) owned, rolcreaterole, rolsuper, (select count(*)::int from pg_auth_members m where m.member = r.oid) memberships from pg_roles r where rolname = current_user`)).rows[0];
      if (self.owned > 0 || self.rolcreaterole || self.rolsuper || self.memberships > 0) stop("refused: this credential is not a restricted runtime role (the permission probes are not run with an owner)");
      const tables = (await db.query(`select table_schema s, table_name t from information_schema.tables where table_schema in ('public', 'fin') and table_type = 'BASE TABLE' order by 1, 2`)).rows;
      let readable = 0;
      for (const x of tables) readable += (await db.query(`select 1 from "${x.s}"."${x.t}" limit 1`).then(() => 1, () => 0));
      say(readable === tables.length && tables.length > 0, `reads every application table (${readable} / ${tables.length})`);
      const privileges = (await db.query(`select count(*) filter (where has_table_privilege(current_user, c.oid, 'INSERT') and has_table_privilege(current_user, c.oid, 'UPDATE') and has_table_privilege(current_user, c.oid, 'DELETE'))::int w, count(*)::int n from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname in ('public', 'fin') and c.relkind = 'r'`)).rows[0];
      if (process.argv.includes("--legacy-frozen")) {
        const split = (await db.query(`select count(*) filter (where s.nspname = 'fin' or c.relname = 'ai_calls')::int v1, count(*) filter (where (s.nspname = 'fin' or c.relname = 'ai_calls') and has_table_privilege(current_user, c.oid, 'INSERT') and has_table_privilege(current_user, c.oid, 'UPDATE') and has_table_privilege(current_user, c.oid, 'DELETE'))::int v1w, count(*) filter (where s.nspname = 'public' and c.relname <> 'ai_calls')::int legacy, count(*) filter (where s.nspname = 'public' and c.relname <> 'ai_calls' and (has_table_privilege(current_user, c.oid, 'INSERT') or has_table_privilege(current_user, c.oid, 'UPDATE') or has_table_privilege(current_user, c.oid, 'DELETE')))::int legacyw from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname in ('public', 'fin') and c.relkind = 'r'`)).rows[0];
        say(split.v1w === split.v1 && split.v1 > 0, `may insert, update and delete in every V1 table (${split.v1w} / ${split.v1})`);
        say(split.legacyw === 0 && split.legacy > 0, `reads but cannot write the previous application's tables (${split.legacy} read-only)`);
        const legacyWrite = (await db.query(`select tablename t from pg_tables where schemaname = 'public' and tablename <> 'ai_calls' order by 1 limit 1`)).rows[0].t;
        say(await refused(`update "public"."${legacyWrite}" set owner_id = owner_id where false`), "a write to a table of the previous application is refused");
      } else say(privileges.w === privileges.n, `may insert, update and delete in every application table (${privileges.w} / ${privileges.n})`);
      await db.query("begin");
      const written = await db.query(`update ${process.argv.includes("--legacy-frozen") ? "fin" : "public"}.categories set position = position where false`).then(() => true, () => false);
      await db.query("rollback");
      say(written, "a write statement is accepted (transaction rolled back, nothing changed)");
      const first = tables.find((x) => x.s === "public");
      say(await refused(`create table public.__credential_probe (id int)`), "cannot create a table in the application schema");
      say(await refused(`alter table "${first.s}"."${first.t}" add column __credential_probe int`), "cannot alter an application table");
      say(await refused(`drop table "${first.s}"."${first.t}"`), "cannot drop an application table");
      say(await refused(`truncate "${first.s}"."${first.t}"`), "cannot truncate an application table");
      say(await refused(`create role __credential_probe`), "cannot create a role");
      const attrs = (await db.query(`select rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, (select count(*)::int from pg_auth_members m where m.member = r.oid) memberships from pg_roles r where rolname = current_user`)).rows[0];
      say(!attrs.rolsuper && !attrs.rolcreaterole && !attrs.rolcreatedb && !attrs.rolbypassrls && attrs.memberships === 0, "no administrative attribute, member of no other role");
    } finally {
      db.release();
      await pool.end();
    }
  } else if (command === "drop") {
    const owner = readUrl(ref(args("--owner")));
    const sql = neon(owner);
    const database = (await sql.query("select current_database() as d"))[0].d;
    const ownerRole = (await sql.query("select current_user as u"))[0].u;
    for (const s of (await sql.query(SCHEMAS)).map((r) => r.nspname)) {
      await sql.query(`ALTER DEFAULT PRIVILEGES FOR ROLE "${ownerRole}" IN SCHEMA "${s}" REVOKE ALL ON TABLES FROM "${role}"`);
      await sql.query(`ALTER DEFAULT PRIVILEGES FOR ROLE "${ownerRole}" IN SCHEMA "${s}" REVOKE ALL ON SEQUENCES FROM "${role}"`);
    }
    // explicit revocations (DROP OWNED would need membership in the role, which the owner deliberately does not have)
    for (const sc of [...(await sql.query(SCHEMAS)).map((r) => r.nspname), "drizzle"]) {
      await sql.query(`REVOKE ALL ON ALL TABLES IN SCHEMA "${sc}" FROM "${role}"`);
      await sql.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA "${sc}" FROM "${role}"`);
      await sql.query(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "${sc}" FROM "${role}"`);
      await sql.query(`REVOKE ALL ON SCHEMA "${sc}" FROM "${role}"`);
    }
    await sql.query(`REVOKE ALL ON DATABASE "${database}" FROM "${role}"`);
    await sql.query(`DROP ROLE "${role}"`);
    const gone = (await sql.query(`select count(*)::int n from pg_roles where rolname = '${role}'`))[0].n === 0;
    say(gone, `role ${role} removed with every privilege it held`);
    return gone ? 0 : 1;
  } else stop("usage: runtime-role.mjs create|check|drop …");
  return 0;
});
