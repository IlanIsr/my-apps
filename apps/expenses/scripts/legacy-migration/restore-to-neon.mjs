/**
 * R2b — an actual restoration of the encrypted dump into Neon (Postgres 17),
 * on a DISPOSABLE branch only: its `public` and `drizzle` schemas are dropped
 * and rebuilt from the legacy migration files and the dump, in one
 * transaction. Verify afterwards with check-copy.mjs.
 *
 *   node scripts/legacy-migration/restore-to-neon.mjs <target name> <expected endpoint id> --disposable
 */
import process from "node:process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Pool } from "@neondatabase/serverless";

import { manifestPath } from "./manifest.mjs";
import { DEFAULT_DUMP, TABLES, readSource } from "./source.mjs";
import { targetUrl } from "./target.mjs";

const [name, expectedEndpoint, flag] = process.argv.slice(2);
if (!expectedEndpoint || flag !== "--disposable") {
  console.error("usage: restore-to-neon.mjs <target name> <expected endpoint id> --disposable");
  process.exit(2);
}
const { url } = targetUrl(name, expectedEndpoint);
const src = readSource(DEFAULT_DUMP);
const manifest = JSON.parse(readFileSync(manifestPath(DEFAULT_DUMP), "utf8"));
if (src.file.sha256 !== manifest.source.sha256 || src.plaintext.sha256 !== manifest.source.plaintext.sha256) throw new Error("the dump is not the one of the manifest");

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journal = JSON.parse(readFileSync(`${migrationsFolder}/meta/_journal.json`, "utf8")).entries.slice(0, 12);
const pool = new Pool({ connectionString: url });
const db = await pool.connect();
try {
  await db.query("begin");
  await db.query("drop schema if exists fin cascade");
  await db.query("drop schema if exists drizzle cascade");
  await db.query("drop schema public cascade");
  await db.query("create schema public");
  for (const e of journal) for (const stmt of readFileSync(`${migrationsFolder}/${e.tag}.sql`, "utf8").split("--> statement-breakpoint")) if (stmt.trim()) await db.query(stmt);
  await db.query("create schema drizzle");
  await db.query("create table drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)");
  await db.query("insert into drizzle.__drizzle_migrations (id, hash, created_at) select id, hash, created_at from jsonb_to_recordset($1::jsonb) as x(id int, hash text, created_at bigint)", [JSON.stringify(src.tables.__drizzle_migrations)]);
  await db.query("select setval(pg_get_serial_sequence('drizzle.__drizzle_migrations', 'id'), (select max(id) from drizzle.__drizzle_migrations))");
  let rows = 0;
  for (const t of TABLES) {
    if (!src.tables[t].length) continue;
    const r = await db.query(`insert into public."${t}" select * from jsonb_populate_recordset(null::public."${t}", $1::jsonb)`, [JSON.stringify(src.tables[t])]);
    if (r.rowCount !== src.tables[t].length) throw new Error(`table ${t}: not every row was inserted`);
    rows += r.rowCount;
  }
  await db.query("commit");
  console.log(`restored from the encrypted dump: ${TABLES.length} tables, every row inserted, foreign keys enforced (${rows > 0 ? "non-empty" : "empty"})`);
} catch (e) {
  await db.query("rollback").catch(() => {});
  console.error(`failed, rolled back: ${e.code ?? e.name}`);
  process.exitCode = 1;
} finally {
  db.release();
  await pool.end();
}
