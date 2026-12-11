/**
 * Phase 13 (R3) — the state-aware rollback: the cutover's actual state decides the rollback branch of CUTOVER.md §5;
 * a Vercel rollback is used only when its target is the recorded legacy deployment; the merge is made only from the
 * exact accepted candidate. Synthetic facts.
 */
import { describe, expect, it } from "vitest";

import { cutoverState, mergePreflight, vercelRollbackAllowed } from "@/scripts/cutover/rollback-rules.mjs";

const base = { merge: "none", v1Build: null, servingIsV1: false, servingMode: "closed", candidateWritable: false, legacyWritable: false };

describe("R3 — which state the cutover is in", () => {
  it("1. before the merge", () => expect(cutoverState(base).state).toBe(1));
  it("2. merged locally, not pushed", () => expect(cutoverState({ ...base, merge: "local" }).state).toBe(2));
  it("3. pushed, the V1 production build not ready (queued, building, failed or cancelled)", () => {
    for (const b of [null, "QUEUED", "BUILDING", "ERROR", "CANCELED"]) expect(cutoverState({ ...base, merge: "pushed", v1Build: b }).state).toBe(3);
  });
  it("4. the V1 build is ready but production does not serve it", () => expect(cutoverState({ ...base, merge: "pushed", v1Build: "READY" }).state).toBe(4));
  it("5. V1 serves the domain, the candidate still frozen", () => expect(cutoverState({ ...base, merge: "pushed", v1Build: "READY", servingIsV1: true, servingMode: "read-only" }).state).toBe(5));
  it("6. the candidate's writes are open (V1 writes possible)", () =>
    expect(cutoverState({ ...base, merge: "pushed", v1Build: "READY", servingIsV1: true, servingMode: "off", candidateWritable: true }).state).toBe(6));
  it("inconsistent facts stop the rollback for a human decision", () => {
    expect(cutoverState({ ...base, servingIsV1: true }).state).toBe("inconsistent");
    expect(cutoverState({ ...base, candidateWritable: true }).state).toBe("inconsistent");
  });
  it("an open legacy application on a write-frozen legacy database is flagged as unsafe in any state", () => {
    expect(cutoverState({ ...base, servingMode: "off", legacyWritable: false }).unsafe).toMatch(/frozen/);
    expect(cutoverState({ ...base, servingMode: "off", legacyWritable: true }).unsafe).toBeNull();
    expect(cutoverState({ ...base, servingMode: "closed", legacyWritable: false }).unsafe).toBeNull();
  });
});

describe("R3 — a Vercel rollback only to the recorded legacy deployment (Hobby: the immediately previous one)", () => {
  it("allowed when the previous production deployment is the recorded maintenance-closed legacy one", () => {
    expect(vercelRollbackAllowed({ recorded: "dpl_legacy", previous: "dpl_legacy" })).toEqual({ ok: true });
  });
  it("refused otherwise — the revert path is taken instead", () => {
    expect(vercelRollbackAllowed({ recorded: "dpl_legacy", previous: "dpl_v1_redeploy" }).ok).toBe(false);
    expect(vercelRollbackAllowed({ recorded: "dpl_legacy", previous: null }).ok).toBe(false);
  });
});

describe("immutable candidate — checks immediately before the merge", () => {
  const ok = { tag: "expenses-v1-phase13-candidate-3", expectedSha: "a".repeat(40), localTagSha: "a".repeat(40), remoteTagSha: "a".repeat(40), originMain: "c".repeat(40), expectedMain: "c".repeat(40), localMain: "c".repeat(40), clean: true };
  it("passes when the tag points to the accepted SHA locally and on GitHub, and main is exactly as expected", () => {
    expect(mergePreflight(ok)).toEqual({ ok: true, problems: [] });
  });
  it("stops on a moved tag, a differing remote tag, a moved main, a local main ahead or a dirty tree", () => {
    expect(mergePreflight({ ...ok, localTagSha: "b".repeat(40) }).ok).toBe(false);
    expect(mergePreflight({ ...ok, remoteTagSha: null }).ok).toBe(false);
    expect(mergePreflight({ ...ok, originMain: "d".repeat(40) }).ok).toBe(false);
    expect(mergePreflight({ ...ok, localMain: "e".repeat(40) }).ok).toBe(false);
    expect(mergePreflight({ ...ok, clean: false }).ok).toBe(false);
    expect(mergePreflight({ ...ok, expectedSha: "abc" }).ok).toBe(false);
  });
});
