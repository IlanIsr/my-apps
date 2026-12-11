/**
 * P13-1 — the database step of an application build (Vercel Preview and Production alike): it only **checks**, in one
 * READ ONLY transaction, that the database already holds exactly the code's migrations, and fails the build otherwise.
 * It never changes the schema — migrations run only through `scripts/db/migrate.mjs`. Without a database URL (a local
 * build for a check) it says so and passes; on Vercel a missing URL fails the build.
 */
import process from "node:process";
import { fileURLToPath } from "node:url";

import { neon } from "@neondatabase/serverless";
import { readMigrationFiles } from "drizzle-orm/migrator";

import { buildDecision, migrationState } from "./state.mjs";

const url = process.env.DATABASE_URL;
if (!url) {
  if (process.env.VERCEL) {
    console.error("build check: no DATABASE_URL on Vercel — refused");
    process.exit(1);
  }
  console.log("build check: no DATABASE_URL — skipped (local build)");
  process.exit(0);
}
const code = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
const sql = neon(url);
try {
  const [rows] = await sql.transaction([sql.query(`select hash, created_at from drizzle.__drizzle_migrations order by created_at`)], { readOnly: true });
  const state = migrationState(code, rows);
  const d = buildDecision(state);
  console.log(`build check: database ${state.status} (${state.applied} / ${code.length} migrations) — the build migrates nothing`);
  if (!d.ok) {
    console.error(`build check: ${d.why}`);
    process.exit(1);
  }
} catch (e) {
  console.error(`build check: the database journal cannot be read (${e.code ?? e.name}) — refused`);
  process.exit(1);
}
