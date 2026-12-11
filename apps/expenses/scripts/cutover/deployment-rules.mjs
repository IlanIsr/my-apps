/**
 * Phase 13 (R5) — what a project's production deployment became after the cutover's merge (pure).
 * `before`: the deployment recorded before the merge; `current`: the one production serves now; `built`: the
 * project's deployment of the merge commit, or null when none was made; `built.skipped`: Vercel cancelled it because the
 * commit did not affect the project (the monorepo's "skip unaffected projects") — the same as no build.
 */
export function deploymentOutcome({ before, current, built: made }) {
  const built = made?.skipped ? null : made;
  if (built && (built.state === "ERROR" || built.state === "CANCELED")) return { status: "failed", ok: false };
  if (built && built.state !== "READY") return { status: "building", ok: false };
  if (built && current.id === built.id) return { status: "updated", ok: true };
  if (current.id === before.id) return built ? { status: "not-assigned", ok: false } : { status: "unchanged", ok: true };
  return { status: "unexpected", ok: false };
}
