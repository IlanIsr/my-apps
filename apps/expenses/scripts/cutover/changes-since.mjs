/**
 * Phase 13 — rollback after real use: every change V1 recorded since a moment (the audit log is append-only and
 * every service write is audited), exported to a protected file before any switch back, so that nothing written in
 * V1 is lost silently; also the operations created since then. One READ ONLY transaction. Prints counts only.
 *
 *   node scripts/cutover/changes-since.mjs --credential <file>:<VAR> --since <ISO time> --out <protected json> [--production]
 */
import { writeFileSync } from "node:fs";

import { Pool } from "@neondatabase/serverless";

import { readUrl, ref } from "../credentials/lib.mjs";
import { KNOWN, arg, endpointOf, flag, run, stop } from "./lib.mjs";

run(async () => {
  const url = readUrl(ref(arg("--credential") ?? stop("usage: --credential … --since … --out …")));
  const since = arg("--since");
  const out = arg("--out");
  if (!since || Number.isNaN(Date.parse(since)) || !out?.includes("/expenses-backups/")) stop("--since <ISO time> and --out <file in the protected folder> are required");
  const kind = KNOWN[endpointOf(url)];
  if (kind && !(kind === "prod" && flag("--production"))) stop(`refused: ${kind}`);
  const pool = new Pool({ connectionString: url });
  const c = await pool.connect();
  try {
    await c.query("begin transaction read only");
    const audit = (await c.query(`select * from fin.audit_log where at > $1 order by id`, [since])).rows;
    const created = (await c.query(`select * from fin.transactions where created_at > $1 order by created_at`, [since])).rows;
    await c.query("rollback");
    writeFileSync(out, JSON.stringify({ endpoint: endpointOf(url), since, exportedAt: new Date().toISOString(), audit, transactions: created }, null, 1), { mode: 0o600, flag: "wx" });
    const by = {};
    for (const a of audit) by[`${a.entity}:${a.action}`] = (by[`${a.entity}:${a.action}`] ?? 0) + 1;
    console.log(`since ${since}: ${audit.length} audit entries (${Object.entries(by).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}), ${created.length} operation(s) created — exported to the protected folder`);
    return 0;
  } finally {
    c.release();
    await pool.end();
  }
});
