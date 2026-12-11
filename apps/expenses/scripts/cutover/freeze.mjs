/**
 * Phase 13 — the database layer of maintenance. Neon does not apply role-level settings
 * (`ALTER ROLE … SET default_transaction_read_only`) to the sessions its proxy opens (found in the rehearsal), so
 * the freeze is made of privileges: the runtime role loses INSERT / UPDATE / DELETE / TRUNCATE on every table of
 * `public` and `fin`. A privilege is checked at each statement: sessions already open are frozen too. Its exact
 * previous privileges are saved first (protected file) and restored by `off`.
 *
 *   node scripts/cutover/freeze.mjs on|off|status --credential <owner file>:<VAR> --runtime <runtime file>:<VAR> --state <protected json> [--wait 30] [--expect frozen|open] [--production]
 *
 * `status` proves it: a write with the runtime credential is refused (42501) when frozen, accepted (rolled back)
 * otherwise; `--expect` states which one is required; with `--wait`, the draining check: no session of the runtime role inside a statement or a transaction,
 * write counters unchanged over the pause. Any failed check exits 1 (`freeze-rules.mjs`). Production needs `--production`.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import process from "node:process";

import { Pool, neon } from "@neondatabase/serverless";

import { readUrl, ref } from "../credentials/lib.mjs";
import { statusChecks } from "./freeze-rules.mjs";
import { KNOWN, arg, endpointOf, flag, run, say, stop } from "./lib.mjs";

const WRITES = `select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::bigint w from pg_stat_user_tables`;
const PRIVS = `select n.nspname || '.' || c.relname t, p.privilege_type p from pg_class c join pg_namespace n on n.oid = c.relnamespace,
  aclexplode(c.relacl) p where c.relkind = 'r' and n.nspname in ('public', 'fin') and p.grantee = (select oid from pg_roles where rolname = $1)
  and p.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE') order by 1, 2`;

run(async () => {
  const [command] = process.argv.slice(2);
  const owner = readUrl(ref(arg("--credential") ?? stop("usage: on|off|status --credential … --runtime … --state …")));
  const runtime = readUrl(ref(arg("--runtime") ?? stop("--runtime is required")));
  if (endpointOf(owner) !== endpointOf(runtime)) stop("refused: the two credentials are not on the same endpoint");
  const kind = KNOWN[endpointOf(owner)];
  if (kind === "prod" && !flag("--production")) stop("refused: production needs --production");
  if (kind && kind !== "prod") stop(`refused: ${kind}`);
  const role = new URL(runtime).username;
  const sql = neon(owner);
  const state = arg("--state");
  const quote = (t) => t.split(".").map((x) => `"${x}"`).join(".");
  if (command === "on") {
    if (!state) stop("--state <protected json> is required");
    if (existsSync(state)) stop("refused: a saved state already exists (already frozen?)");
    const privileges = await sql.query(PRIVS, [role]);
    writeFileSync(state, JSON.stringify({ endpoint: endpointOf(owner), role, at: new Date().toISOString(), privileges }, null, 1), { mode: 0o600, flag: "wx" });
    await sql.transaction([...new Set(privileges.map((x) => x.t))].map((t) => sql.query(`REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ${quote(t)} FROM "${role}"`)));
    console.log(`${role}: write privileges withdrawn on ${new Set(privileges.map((x) => x.t)).size} tables (${privileges.length} privileges saved)`);
    return 0;
  }
  if (command === "off") {
    if (!state || !existsSync(state)) stop("--state <saved json> is required");
    const saved = JSON.parse(readFileSync(state, "utf8"));
    if (saved.endpoint !== endpointOf(owner) || saved.role !== role) stop("refused: the saved state is not this endpoint's role");
    await sql.transaction(saved.privileges.map((x) => sql.query(`GRANT ${x.p} ON ${quote(x.t)} TO "${role}"`)));
    const now = await sql.query(PRIVS, [role]);
    const same = JSON.stringify(now) === JSON.stringify(saved.privileges);
    say(same, `${role}: the exact previous write privileges are restored (${now.length})`);
    if (same) renameSync(state, `${state}.restored-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    return same ? 0 : 1;
  }
  if (command !== "status") stop("usage: on|off|status …");
  const writable = (await sql.query(PRIVS, [role])).length;
  console.log(`${role}: ${writable} write privilege(s) on application tables`);
  const pool = new Pool({ connectionString: runtime });
  const c = await pool.connect();
  let outcome;
  try {
    await c.query("begin");
    const table = (await c.query(`select n.nspname || '.' || c.relname t from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'r' and n.nspname in ('fin', 'public') and c.relname <> 'ai_calls' order by n.nspname = 'fin' desc, 1 limit 1`)).rows[0].t;
    outcome = await c.query(`update ${table} set owner_id = owner_id where false`).then(() => "accepted", (e) => (e.code === "42501" ? "refused" : `error ${e.code}`));
  } finally {
    await c.query("rollback").catch(() => {});
    c.release();
    await pool.end();
  }
  const wait = Number(arg("--wait") ?? 0);
  let busy = 0;
  let before;
  let after;
  if (wait > 0) {
    busy = (await sql.query(`select count(*)::int n from pg_stat_activity where usename = $1 and state <> 'idle' and pid <> pg_backend_pid()`, [role]))[0].n;
    before = (await sql.query(WRITES))[0].w;
    await new Promise((r) => setTimeout(r, wait * 1000));
    after = (await sql.query(WRITES))[0].w;
  }
  const expect = arg("--expect");
  if (expect && !["frozen", "open"].includes(expect)) stop("--expect frozen|open");
  const verdict = statusChecks({ writable, outcome, expect, wait, busy, before, after });
  for (const c of verdict.checks) say(c.ok, c.text);
  return verdict.ok ? 0 : 1;
});
