/**
 * Verifies a Neon copy of the legacy data against the manifest, read-only
 * (one READ ONLY transaction): counts, identities, contents, aggregates,
 * receipt links, external receipts, relationships, and the legacy schema
 * signature against a reference. Result kept in the protected folder.
 *
 *   node scripts/legacy-migration/check-copy.mjs <target name> <expected endpoint id> [--migrated] [--reference <schema signature.json>]
 */
import process from "node:process";
import { readFileSync, writeFileSync } from "node:fs";

import { neon } from "@neondatabase/serverless";

import { manifestPath } from "./manifest.mjs";
import { DEFAULT_DUMP, PROTECTED_DIR } from "./source.mjs";
import { targetUrl } from "./target.mjs";
import { differences, invariantFailures, schemaSql, verificationSql } from "./verify-sql.mjs";

const [name, expectedEndpoint] = process.argv.slice(2);
const { url, endpoint } = targetUrl(name, expectedEndpoint);
const manifest = JSON.parse(readFileSync(manifestPath(DEFAULT_DUMP), "utf8"));
const migrated = process.argv.includes("--migrated");
const referenceFile = process.argv.includes("--reference") ? process.argv[process.argv.indexOf("--reference") + 1] : null;
const sql = neon(url);
const [[fp], [sc], finTables, finRows, journal] = await sql.transaction(
  [
    sql.query(verificationSql()),
    sql.query(schemaSql()),
    sql.query(`select table_name from information_schema.tables where table_schema = 'fin' and table_type = 'BASE TABLE' order by 1`),
    sql.query(`select coalesce(sum((xpath('/row/c/text()', query_to_xml(format('select count(*) as c from fin.%I', table_name), false, true, '')))[1]::text::bigint), 0)::int as n from information_schema.tables where table_schema = 'fin' and table_type = 'BASE TABLE'`),
    sql.query(`select count(*)::int as n from drizzle.__drizzle_migrations`),
  ],
  { readOnly: true },
);
const checks = [];
const check = (label, ok, detail = "") => {
  checks.push({ name: label, ok: Boolean(ok), detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
};
const ignore = migrated ? ["counts.migrations", "content.migrations"] : [];
const diff = differences(manifest.fingerprint, fp.r).filter((p) => !ignore.includes(p));
check("legacy data equals the manifest (counts, identities, contents, aggregates, receipt links, external receipts)", diff.length === 0, diff.join(", "));
const inv = invariantFailures(fp.r);
check("relationships hold (no orphan, one owner, one transaction per personal receipt, none on an external receipt)", inv.length === 0, inv.join(", "));
if (referenceFile) {
  const sd = differences(JSON.parse(readFileSync(referenceFile, "utf8")), sc.r);
  check("legacy schema has the signature of production's", sd.length === 0, sd.join(", "));
}
if (migrated) {
  const expected = JSON.parse(readFileSync(new URL("../../drizzle/meta/_journal.json", import.meta.url), "utf8")).entries.length;
  check("the journal holds every migration", journal[0].n === expected, `${journal[0].n} / ${expected}`);
  check("the V1 schema exists and holds no row", finTables.length > 0 && finRows[0].n === 0, `${finTables.length} tables, ${finRows[0].n} rows`);
} else {
  check("no V1 schema yet, 12 legacy migrations in the journal", finTables.length === 0 && journal[0].n === 12, `${finTables.length} fin tables, ${journal[0].n} migrations`);
}
const failed = checks.filter((c) => !c.ok).length;
writeFileSync(`${PROTECTED_DIR}/phase12/check-${name}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`, `${JSON.stringify({ ranAt: new Date().toISOString(), target: name, endpoint, migrated, checks }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
console.log(`\n${name}: ${checks.length - failed} / ${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
