/**
 * Phase 13 (QA minor safeguard) — `freeze.mjs status`: every printed check decides the exit code. A failed freeze or
 * draining check must fail the command, never print FAIL and exit 0.
 */
import { describe, expect, it } from "vitest";

import { statusChecks } from "@/scripts/cutover/freeze-rules.mjs";

const frozen = { writable: 0, outcome: "refused" };
const open = { writable: 171, outcome: "accepted" };

describe("freeze status — the verdict", () => {
  it("frozen, expected frozen, drained: passes", () => {
    const r = statusChecks({ ...frozen, expect: "frozen", wait: 30, busy: 0, before: "10", after: "10" });
    expect(r.ok).toBe(true);
    expect(r.checks.every((c) => c.ok)).toBe(true);
  });
  it("expected frozen but writes are still granted: fails", () => {
    expect(statusChecks({ ...open, expect: "frozen" }).ok).toBe(false);
  });
  it("expected open but frozen: fails", () => {
    expect(statusChecks({ ...frozen, expect: "open" }).ok).toBe(false);
  });
  it("no privilege left but a write is still accepted (or another error): fails", () => {
    expect(statusChecks({ writable: 0, outcome: "accepted" }).ok).toBe(false);
    expect(statusChecks({ writable: 0, outcome: "error 08006" }).ok).toBe(false);
  });
  it("an in-flight write that has not drained: a session still inside a statement or transaction fails", () => {
    const r = statusChecks({ ...frozen, expect: "frozen", wait: 30, busy: 1, before: "10", after: "10" });
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => !c.ok)?.text).toMatch(/draining/);
  });
  it("rows written during the pause (a commit that landed): fails", () => {
    expect(statusChecks({ ...frozen, expect: "frozen", wait: 30, busy: 0, before: "10", after: "11" }).ok).toBe(false);
  });
  it("without --wait the draining checks are not claimed", () => {
    const r = statusChecks({ ...frozen, expect: "frozen" });
    expect(r.ok).toBe(true);
    expect(r.checks.some((c) => /draining/.test(c.text))).toBe(false);
  });
});
