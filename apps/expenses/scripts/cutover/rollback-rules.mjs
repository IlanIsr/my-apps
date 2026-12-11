/**
 * Phase 13 (R3) — the state-aware rollback (pure). The facts are gathered by `cutover-state.mjs`; the state number
 * selects the branch of CUTOVER.md §5.
 *
 * facts: merge "none" | "local" | "pushed"; v1Build: the state of the Vercel production deployment of the merge commit
 * (null when none); servingIsV1: production's domain serves that deployment; servingMode: what production answers
 * ("closed" | "read-only" | "off"); candidateWritable / legacyWritable: the runtime roles' write privileges.
 */
export function cutoverState(f) {
  const unsafe = !f.servingIsV1 && f.servingMode === "off" && !f.legacyWritable ? "an open legacy application is serving on a write-frozen legacy database" : null;
  const inconsistent = (reason) => ({ state: "inconsistent", reason, unsafe });
  if (f.servingIsV1 && !(f.merge === "pushed" && f.v1Build === "READY")) return inconsistent("production serves V1 without a pushed, ready merge build");
  if (f.candidateWritable && !f.servingIsV1) return inconsistent("the candidate's writes are open while V1 does not serve production");
  if (f.candidateWritable) return { state: 6, unsafe };
  if (f.servingIsV1) return { state: 5, unsafe };
  if (f.merge === "none") return { state: 1, unsafe };
  if (f.merge === "local") return { state: 2, unsafe };
  if (f.v1Build !== "READY") return { state: 3, unsafe };
  return { state: 4, unsafe };
}

/** `vercel rollback <id>` only when its target — Hobby: the immediately previous production deployment — is the recorded legacy one. */
export function vercelRollbackAllowed({ recorded, previous }) {
  if (recorded && previous === recorded) return { ok: true };
  return { ok: false, reason: `the previous production deployment (${previous ?? "none"}) is not the recorded legacy one (${recorded ?? "none"}): take the revert path` };
}

/** The checks immediately before the cutover's merge: the exact accepted candidate, and main exactly as expected. */
export function mergePreflight(f) {
  const sha = /^[0-9a-f]{40}$/;
  const problems = [];
  if (!sha.test(f.expectedSha ?? "")) problems.push("the accepted candidate SHA must be a full 40-character hash");
  if (f.localTagSha !== f.expectedSha) problems.push(`local tag ${f.tag} does not point to the accepted SHA`);
  if (f.remoteTagSha !== f.expectedSha) problems.push(`GitHub's tag ${f.tag} does not point to the accepted SHA`);
  if (f.originMain !== f.expectedMain) problems.push("origin/main is not at the expected commit");
  if (f.localMain !== f.originMain) problems.push("local main differs from origin/main");
  if (!f.clean) problems.push("the working tree is not clean");
  return { ok: problems.length === 0, problems };
}
