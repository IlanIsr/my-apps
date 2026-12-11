/**
 * Applies the pending V1 migrations to the dedicated real-data branch — the
 * rehearsal of the production migration step of the cutover: the legacy data
 * is in place, the journal holds the 12 legacy migrations, and the migrator
 * applies the rest in one transaction (all or nothing).
 *
 * Guards: the URL comes from the protected credential file only; its
 * endpoint must be the `real` target of scripts/cli-targets.json and can
 * never be an endpoint of production, preprod, e2e or test.
 *
 *   node scripts/legacy-migration/migrate-real.mjs [--from <journal count expected>] [--apply]
 */
import process from "node:process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";

import { targetUrl } from "./target.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const real = JSON.parse(readFileSync(`${root}/scripts/cli-targets.json`, "utf8")).real;
const { url, endpoint } = targetUrl("v1-real", real.endpointId);
const migrationsFolder = `${root}/drizzle`;
const total = JSON.parse(readFileSync(`${migrationsFolder}/meta/_journal.json`, "utf8")).entries.length;
const apply = process.argv.includes("--apply");

const pool = new Pool({ connectionString: url });
try {
  const state = async () => ({
    journal: (await pool.query("select count(*)::int n from drizzle.__drizzle_migrations")).rows[0].n,
    fin: (await pool.query("select count(*)::int n from information_schema.tables where table_schema = 'fin'")).rows[0].n,
  });
  const before = await state();
  console.log(`target: endpoint ${endpoint} (real) — journal ${before.journal} / ${total}, fin tables ${before.fin}`);
  // the legacy model alone (12), the complete V1 model, or the V1 model waiting for its newest migrations (an additive
  // change approved during the acceptance: `--from <count>` names the journal state it expects, nothing else is accepted)
  const from = process.argv.includes("--from") ? Number(process.argv[process.argv.indexOf("--from") + 1]) : null;
  if (before.journal !== 12 && before.journal !== total && before.journal !== from) throw new Error("unexpected journal state: neither the legacy model, the complete V1 model, nor the state named by --from");
  if (before.journal === 12 && before.fin !== 0) throw new Error("unexpected state: a fin schema without its migrations");
  if (before.journal === total) console.log("nothing to do: every migration is applied");
  else if (!apply) console.log(`dry run: ${total - before.journal} migration(s) would be applied; add --apply`);
  else {
    await migrate(drizzle(pool), { migrationsFolder });
    const after = await state();
    console.log(`applied ${after.journal - before.journal} migration(s): journal ${after.journal} / ${total}, fin tables and views ${after.fin}`);
    if (after.journal !== total) process.exitCode = 1;
  }
} catch (e) {
  console.error(`failed: ${e.message?.startsWith("unexpected") || e.message?.startsWith("refused") ? e.message : (e.code ?? e.name)}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
