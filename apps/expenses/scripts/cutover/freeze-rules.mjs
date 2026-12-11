/**
 * Phase 13 — the verdict of `freeze.mjs status` (pure). Every check it prints decides the exit code.
 * `expect`: "frozen" | "open" | undefined (then the observed state only has to be consistent).
 * `wait` > 0 adds the draining checks: no session of the role inside a statement or a transaction (`busy`), and the
 * write counters unchanged over the pause (`before` / `after`).
 *
 * @param {{ writable: number; outcome: string; expect?: string; wait?: number; busy?: number; before?: unknown; after?: unknown }} f
 */
export function statusChecks({ writable, outcome, expect, wait = 0, busy = 0, before, after }) {
  const frozen = writable === 0;
  const checks = [];
  if (expect) checks.push({ ok: (expect === "frozen") === frozen, text: `expected ${expect}: the role is ${frozen ? "frozen" : "open"} (${writable} write privilege(s))` });
  checks.push(frozen ? { ok: outcome === "refused", text: `a write with the runtime credential is refused (${outcome})` } : { ok: outcome === "accepted", text: `a write with the runtime credential is accepted, rolled back (${outcome})` });
  if (wait > 0) {
    checks.push({ ok: busy === 0, text: `draining: no session of the role is running a statement or a transaction (${busy})` });
    checks.push({ ok: String(before) === String(after), text: `draining: no row written in ${wait} s (write counters unchanged)` });
  }
  return { ok: checks.every((c) => c.ok), checks };
}
