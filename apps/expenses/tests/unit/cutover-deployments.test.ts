/**
 * Phase 13 (R5) — the production deployments of the seven applications around the cutover's merge: what each one
 * became, judged against the record taken before the merge. Synthetic identifiers.
 */
import { describe, expect, it } from "vitest";

import { deploymentOutcome } from "@/scripts/cutover/deployment-rules.mjs";

const before = { id: "dpl_before", sha: "aaa", url: "a.vercel.app" };

describe("R5 — a project's production deployment after the merge", () => {
  it("unchanged: production still serves the recorded deployment and nothing was built for the merge (skipped, unaffected)", () => {
    expect(deploymentOutcome({ before, current: before, built: null })).toEqual({ status: "unchanged", ok: true });
  });
  it("skipped: Vercel cancels an unaffected project's build of the merge — production still serves the recorded deployment", () => {
    expect(deploymentOutcome({ before, current: before, built: { id: "dpl_new", state: "CANCELED", skipped: true } })).toEqual({ status: "unchanged", ok: true });
  });
  it("a cancelled build that was not a skip is a failure", () => {
    expect(deploymentOutcome({ before, current: before, built: { id: "dpl_new", state: "CANCELED", skipped: false } })).toEqual({ status: "failed", ok: false });
  });
  it("updated: production serves a ready build of the merge commit", () => {
    expect(deploymentOutcome({ before, current: { id: "dpl_new", sha: "bbb", url: "n" }, built: { id: "dpl_new", state: "READY" } })).toEqual({ status: "updated", ok: true });
  });
  it("building: a build of the merge commit is still running — not yet a result", () => {
    expect(deploymentOutcome({ before, current: before, built: { id: "dpl_new", state: "BUILDING" } })).toEqual({ status: "building", ok: false });
  });
  it("failed: the merge's build failed — production still serves the recorded deployment, which is the rollback target", () => {
    expect(deploymentOutcome({ before, current: before, built: { id: "dpl_new", state: "ERROR" } })).toEqual({ status: "failed", ok: false });
  });
  it("ready but not serving: the build succeeded and production did not move to it (automatic assignment off after a rollback)", () => {
    expect(deploymentOutcome({ before, current: before, built: { id: "dpl_new", state: "READY" } })).toEqual({ status: "not-assigned", ok: false });
  });
  it("unexpected: production serves a deployment that is neither the recorded one nor the merge's", () => {
    expect(deploymentOutcome({ before, current: { id: "dpl_other", sha: "ccc", url: "o" }, built: null })).toEqual({ status: "unexpected", ok: false });
  });
});
