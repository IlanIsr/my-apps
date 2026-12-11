/**
 * R1 — restores the encrypted dump into an in-memory PGlite and verifies it.
 * No network, no database connection, nothing written but the result file in
 * the protected folder. Run twice in the same process to prove repeatability.
 *
 *   node scripts/legacy-migration/rehearse-r1.mjs [--reference <production schema signature.json>]
 */
import process from "node:process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

import { manifestPath } from "./manifest.mjs";
import { DEFAULT_DUMP, PROTECTED_DIR, TABLES, readSource, sha256 } from "./source.mjs";
import { differences, expectedFingerprint, invariantFailures, schemaSql, verificationSql } from "./verify-sql.mjs";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const journal = JSON.parse(readFileSync(`${migrationsFolder}/meta/_journal.json`, "utf8")).entries;
const LEGACY_MIGRATIONS = 12; // 0000 … 0011: the legacy model, as in production

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

async function restoreOnce(src, expected, label) {
  const pg = new PGlite();
  try {
    // 1. the legacy schema, from the same migration files production was built with
    const dumpJournal = src.tables.__drizzle_migrations.slice().sort((a, b) => a.id - b.id);
    let filesMatch = dumpJournal.length === LEGACY_MIGRATIONS;
    for (const [i, e] of journal.slice(0, LEGACY_MIGRATIONS).entries()) {
      const text = readFileSync(`${migrationsFolder}/${e.tag}.sql`, "utf8");
      if (sha256(text) !== dumpJournal[i]?.hash || String(e.when) !== String(dumpJournal[i]?.created_at)) filesMatch = false;
      for (const stmt of text.split("--> statement-breakpoint")) if (stmt.trim()) await pg.exec(stmt);
    }
    check(`${label}: the 12 legacy migration files are the ones recorded in the dump's journal`, filesMatch);
    await pg.exec(`CREATE SCHEMA IF NOT EXISTS drizzle; CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint);`);

    // 2. the data, parents first, in one transaction, foreign keys enforced
    await pg.transaction(async (tx) => {
      for (const m of dumpJournal) await tx.query(`insert into drizzle.__drizzle_migrations (id, hash, created_at) values ($1, $2, $3)`, [m.id, m.hash, m.created_at]);
      await tx.query(`select setval(pg_get_serial_sequence('drizzle.__drizzle_migrations', 'id'), (select max(id) from drizzle.__drizzle_migrations))`);
      for (const t of TABLES) {
        for (const row of src.tables[t]) {
          const cols = Object.keys(row);
          const values = cols.map((c) => (c === "items" && row[c] != null ? JSON.stringify(row[c]) : row[c]));
          await tx.query(`insert into ${t} (${cols.map((c) => `"${c}"`).join(", ")}) values (${cols.map((c, i) => (c === "items" ? `$${i + 1}::jsonb` : `$${i + 1}`)).join(", ")})`, values);
        }
      }
    });
    const actual = (await pg.query(verificationSql())).rows[0].r;
    const diff = differences(expected, actual);
    check(`${label}: restored copy equals the source (counts, identities, contents, aggregates, receipt links, external receipts)`, diff.length === 0, diff.length ? `${diff.length} path(s): ${diff.join(", ")}` : "");
    const inv = invariantFailures(actual);
    check(`${label}: relationships hold (no orphan, one owner, one transaction per personal receipt, none on an external receipt)`, inv.length === 0, inv.join(", "));
    const schema = (await pg.query(schemaSql())).rows[0].r;

    // 3. the approved V1 migrations on top of the restored legacy data (local rehearsal of the destination)
    await migrate(drizzle(pg), { migrationsFolder });
    const after = (await pg.query(verificationSql())).rows[0].r;
    const moved = differences(actual, after).filter((p) => p !== "counts.migrations" && p !== "content.migrations");
    check(`${label}: the V1 migrations leave every legacy row untouched`, moved.length === 0, moved.join(", "));
    check(`${label}: the journal holds every migration after the V1 migrations`, after.counts.migrations === journal.length, `${after.counts.migrations} / ${journal.length}`);
    const schemaAfter = (await pg.query(schemaSql())).rows[0].r;
    check(`${label}: the V1 migrations leave the legacy schema untouched`, differences(schema, schemaAfter).length === 0);
    const fin = (await pg.query(`select table_name from information_schema.tables where table_schema = 'fin' and table_type = 'BASE TABLE' order by 1`)).rows.map((r) => r.table_name);
    let finRows = 0;
    for (const t of fin) finRows += (await pg.query(`select count(*)::int n from fin."${t}"`)).rows[0].n;
    check(`${label}: the V1 schema exists and is empty`, fin.length > 0 && finRows === 0, `${fin.length} tables, ${finRows} rows`);
    return { fingerprint: actual, schema, finTables: fin };
  } finally {
    await pg.close();
  }
}

const dump = DEFAULT_DUMP;
const referenceFile = process.argv.includes("--reference") ? process.argv[process.argv.indexOf("--reference") + 1] : null;
const manifest = JSON.parse(readFileSync(manifestPath(dump), "utf8"));
const before = statSync(dump);
const src = readSource(dump);
check("the encrypted dump is the one of the manifest (SHA-256)", src.file.sha256 === manifest.source.sha256);
check("it decrypts to the plaintext of the manifest (SHA-256)", src.plaintext.sha256 === manifest.source.plaintext.sha256);
const expected = expectedFingerprint(src.tables);
check("its content has the fingerprint of the manifest", differences(manifest.fingerprint, expected).length === 0);

const first = await restoreOnce(src, expected, "run 1");
const second = await restoreOnce(src, expected, "run 2");
check("both runs give the same result (repeatable)", JSON.stringify(first) === JSON.stringify(second));

const after = statSync(dump);
check("the encrypted dump is unchanged (size, modification time, SHA-256)", after.size === before.size && after.mtimeMs === before.mtimeMs && sha256(readFileSync(dump)) === manifest.source.sha256);

const failed = checks.filter((c) => !c.ok).length;
const reference = referenceFile ? JSON.parse(readFileSync(referenceFile, "utf8")) : null;
if (reference) check("the restored legacy schema has the signature of production's (columns, types, defaults, keys, indexes)", differences(reference, first.schema).length === 0, differences(reference, first.schema).join(", "));

const out = `${PROTECTED_DIR}/phase12/r1-result-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
writeFileSync(out, `${JSON.stringify({ ranAt: new Date().toISOString(), dump: manifest.source.file, checks, legacySchema: first.schema, finTables: first.finTables.length }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
console.log(`\nR1: ${checks.length - failed} / ${checks.length} checks passed — result kept in the protected folder`);
process.exit(failed ? 1 : 0);
