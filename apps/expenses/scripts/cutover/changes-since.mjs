/**
 * Phase 13 (R4) — preserving the writes made in V1 after the cutover, before any switch back. Three commands, each in
 * one READ ONLY transaction; the files go to the protected folder; the terminal gets counts only.
 *
 *   node scripts/cutover/changes-since.mjs digests --credential <file>:<VAR> --out <protected json> [--production]
 *       every table's row count and content digest (computed in the database) — taken before reopening (step 15)
 *   node scripts/cutover/changes-since.mjs export --credential <file>:<VAR> --since <ISO time> --baseline <digests json> --out <protected json> [--production]
 *       the recovery export: the audit entries since the reopening, the operations created since, the digests before /
 *       now, and every row of each table whose digest moved (updates, deletions and links included, whatever the audit
 *       says) — `changes-rules.mjs`
 *   node scripts/cutover/changes-since.mjs compare <export a> <export b> [--out <protected json>]
 *       the two exports' business content compared (volatile metadata excluded, deterministic order) and the
 *       completeness verdict; exit 1 on any difference or incompleteness
 *
 * Run `export` only on a frozen, drained database (`freeze.mjs status --expect frozen --wait 30`). The frozen
 * candidate database itself stays the authoritative recovery source.
 */
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

import { Pool } from "@neondatabase/serverless";

import { readUrl, ref } from "../credentials/lib.mjs";
import { buildExport, compareExports, exportVerdict } from "./changes-rules.mjs";
import { KNOWN, arg, endpointOf, flag, run, say, stop } from "./lib.mjs";

const TABLES = `select n.nspname || '.' || c.relname t from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and n.nspname in ('fin', 'public', 'drizzle') order by 1`;
const quote = (t) => t.split(".").map((x) => `"${x}"`).join(".");
const protectedOut = (f) => (f?.includes("/expenses-backups/") ? f : stop("--out must be a file in the protected folder"));

async function readOnly(url, fn) {
  const pool = new Pool({ connectionString: url });
  const c = await pool.connect();
  try {
    await c.query("begin transaction read only");
    const r = await fn(c);
    await c.query("rollback");
    return r;
  } finally {
    c.release();
    await pool.end();
  }
}

async function digests(c) {
  const out = {};
  for (const { t } of (await c.query(TABLES)).rows) {
    const r = (await c.query(`select count(*)::int n, md5(coalesce(string_agg(x::text, E'\\n' order by x::text), '')) d from ${quote(t)} x`)).rows[0];
    out[t] = { count: r.n, digest: r.d };
  }
  return out;
}

function connection() {
  const url = readUrl(ref(arg("--credential") ?? stop("--credential <file>:<VAR> is required")));
  const kind = KNOWN[endpointOf(url)];
  if (kind && !(kind === "prod" && flag("--production"))) stop(`refused: ${kind}`);
  return url;
}

run(async () => {
  const [command, a, b] = process.argv.slice(2);
  if (command === "digests") {
    const url = connection();
    const out = protectedOut(arg("--out"));
    const d = await readOnly(url, digests);
    writeFileSync(out, JSON.stringify({ endpoint: endpointOf(url), at: new Date().toISOString(), digests: d }, null, 1), { mode: 0o600, flag: "wx" });
    console.log(`digests of ${Object.keys(d).length} tables written to the protected folder`);
    return 0;
  }
  if (command === "export") {
    const url = connection();
    const since = arg("--since");
    if (!since || Number.isNaN(Date.parse(since))) stop("--since <ISO time> is required");
    const baseline = JSON.parse(readFileSync(arg("--baseline") ?? stop("--baseline <digests json> is required"), "utf8"));
    if (baseline.endpoint !== endpointOf(url)) stop("refused: the baseline digests are not this database's");
    const out = protectedOut(arg("--out"));
    const e = await readOnly(url, async (c) => {
      const now = await digests(c);
      const changed = Object.keys(now).filter((t) => baseline.digests[t]?.count !== now[t].count || baseline.digests[t]?.digest !== now[t].digest);
      const rows = {};
      for (const t of changed) rows[t] = (await c.query(`select row_to_json(x) r from ${quote(t)} x order by x::text`)).rows.map((r) => r.r);
      const audit = (await c.query(`select * from fin.audit_log where at > $1 order by id`, [since])).rows;
      const transactions = (await c.query(`select * from fin.transactions where created_at > $1 order by id`, [since])).rows;
      return buildExport({ endpoint: endpointOf(url), since, exportedAt: new Date().toISOString(), baseline: baseline.digests, digests: now, audit, transactions, rows });
    });
    writeFileSync(out, JSON.stringify(e, null, 1), { mode: 0o600, flag: "wx" });
    const v = exportVerdict(e);
    console.log(`since ${since}: ${e.audit.length} audit entries (${Object.entries(v.counts).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}), ${e.transactions.length} operation(s) created, ${Object.keys(e.changedTables).length} changed table(s) exported in full`);
    for (const p of v.problems) say(false, p);
    return v.ok ? 0 : 1;
  }
  if (command === "compare") {
    if (!a || !b) stop("usage: compare <export a> <export b> [--out <protected json>]");
    const [x, y] = [a, b].map((f) => JSON.parse(readFileSync(f, "utf8")));
    const r = compareExports(x, y);
    const v = exportVerdict(x);
    say(r.same, `the two exports carry the same business content (${r.differences.length} difference(s)${r.differences.length ? `: ${r.differences.slice(0, 10).map((d) => `${d.section} ${d.kind} ${d.key}`).join("; ")}` : ""})`);
    say(v.ok, `complete: every changed table exported in full, data changes backed by audit entries${v.problems.length ? ` — ${v.problems.join("; ")}` : ""}`);
    const out = arg("--out");
    if (out) writeFileSync(protectedOut(out), JSON.stringify({ at: new Date().toISOString(), exports: [a, b], same: r.same, differences: r.differences, complete: v.ok, problems: v.problems, counts: v.counts }, null, 1), { mode: 0o600, flag: "wx" });
    return r.same && v.ok ? 0 : 1;
  }
  stop("usage: digests | export | compare …");
});
