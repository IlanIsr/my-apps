/**
 * Phase 13 (R4) — the recovery export of post-cutover writes (pure): its format, its comparison on business content,
 * its completeness verdict. The authoritative recovery source stays the frozen candidate database itself; the export
 * is its readable extract.
 */
export const FORMAT = "expenses-recovery-export/1";
/** Export metadata that changes on every run and carries no business content. */
const VOLATILE = new Set(["exportedAt"]);

/** Tables whose row count or content digest moved since the digests taken before reopening (sorted). */
export function changedTables(before, now) {
  const names = new Set([...Object.keys(before), ...Object.keys(now)]);
  return [...names].filter((t) => before[t]?.count !== now[t]?.count || before[t]?.digest !== now[t]?.digest).sort();
}

/** The export as the script writes it. */
export function buildExport({ endpoint, since, exportedAt, baseline, digests, audit, transactions, rows }) {
  const changed = changedTables(baseline, digests);
  return {
    format: FORMAT,
    endpoint,
    since,
    exportedAt,
    digests: { before: baseline, now: digests },
    audit,
    transactions,
    changedTables: Object.fromEntries(changed.map((t) => [t, rows[t]])),
  };
}

const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}` : JSON.stringify(v ?? null));
const keyOf = (r) => (r && r.id !== undefined && r.id !== null ? String(r.id) : stable(r));
/** A record list as key → canonical text, in deterministic order. */
const index = (list) => new Map((list ?? []).map((r) => [keyOf(r), stable(r)]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

function diff(section, a, b, out) {
  const x = index(a);
  const y = index(b);
  for (const [k, v] of x) if (!y.has(k)) out.push({ section, kind: "missing", key: k });
  else if (y.get(k) !== v) out.push({ section, kind: "changed", key: k });
  for (const k of y.keys()) if (!x.has(k)) out.push({ section, kind: "added", key: k });
}

/** Two exports compared on business content: volatile metadata excluded, records keyed and ordered deterministically. */
export function compareExports(a, b) {
  const differences = [];
  const meta = (e) => stable(Object.fromEntries(Object.entries(e).filter(([k]) => !VOLATILE.has(k) && !["audit", "transactions", "changedTables"].includes(k))));
  if (meta(a) !== meta(b)) differences.push({ section: "metadata", kind: "changed", key: "endpoint / since / digests / format" });
  diff("audit", a.audit, b.audit, differences);
  diff("transactions", a.transactions, b.transactions, differences);
  const tables = new Set([...Object.keys(a.changedTables ?? {}), ...Object.keys(b.changedTables ?? {})]);
  for (const t of [...tables].sort()) diff(`rows:${t}`, a.changedTables?.[t], b.changedTables?.[t], differences);
  return { same: differences.length === 0, differences };
}

/**
 * Completeness: every table whose digest moved is exported in full; a data change is backed by audit entries (every
 * service write is audited — a change with none means a write outside the application, reported); counts by action.
 */
export function exportVerdict(e) {
  const problems = [];
  for (const [t, r] of Object.entries(e.changedTables)) if (!Array.isArray(r)) problems.push(`${t}: changed but its rows are not exported`);
  const data = Object.keys(e.changedTables).filter((t) => t !== "fin.audit_log");
  if (data.length && !(e.audit?.length > 0)) problems.push(`data changed (${data.join(", ")}) with no audit entry`);
  const counts = {};
  for (const a of e.audit ?? []) counts[a.action] = (counts[a.action] ?? 0) + 1;
  return { ok: problems.length === 0, problems, counts };
}
