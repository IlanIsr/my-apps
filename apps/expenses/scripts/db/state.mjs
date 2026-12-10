/**
 * P13-1 — the rules of database migrations (pure). A database's journal (`drizzle.__drizzle_migrations`: hash and date
 * of each applied migration) is compared with the code's, entry by entry:
 * - `current`: exactly the code's migrations;
 * - `pending`: a strict prefix of them — the rest can be applied by the guarded command;
 * - `diverged`: an applied migration differs from the code's at the same rank (changed file, other branch);
 * - `ahead`: the database holds migrations the code does not know.
 * An application build never migrates: it only checks, and passes on `current` only.
 */

/**
 * @param {readonly { hash: string; folderMillis: number }[]} code   the code's migrations, in order
 * @param {readonly { hash: string; created_at: string | number }[]} db  the database's journal, in order of application
 */
export function migrationState(code, db) {
  const applied = [...db].sort((a, b) => Number(a.created_at) - Number(b.created_at));
  if (applied.length > code.length) {
    const known = applied.slice(0, code.length).every((x, i) => x.hash === code[i].hash && Number(x.created_at) === code[i].folderMillis);
    return { status: known ? "ahead" : "diverged", applied: applied.length, pending: [] };
  }
  for (const [i, x] of applied.entries()) {
    if (x.hash !== code[i].hash || Number(x.created_at) !== code[i].folderMillis) return { status: "diverged", applied: applied.length, pending: [] };
  }
  const pending = code.slice(applied.length).map((_, i) => applied.length + i + 1);
  return { status: pending.length ? "pending" : "current", applied: applied.length, pending };
}

/** What an application build does with a database: check only — never migrate. */
export function buildDecision(state) {
  if (state.status === "current") return { ok: true, migrate: false };
  const why = {
    pending: `the database lacks ${state.pending.length} migration(s): apply them first with the guarded command (scripts/db/migrate.mjs)`,
    diverged: "the database journal differs from the code's: refused",
    ahead: "the database holds migrations this code does not know: refused",
  }[state.status];
  return { ok: false, migrate: false, why };
}
