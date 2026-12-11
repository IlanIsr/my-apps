/**
 * Phase 10 — closing steps (pure): 18 steps, blocking vs acknowledgeable
 * warnings, acknowledgements tied to the exact content, progress, the five
 * month states, limited vs fully reconciled.
 */
import { describe, expect, it } from "vitest";

import { CLOSING_STEPS, type ClosingFacts, closedAs, closingKind, closingProgress, closingQuality, closingSteps, closingWarnings, confirmability, statementScope } from "@/domain/closing";
import { qualityItem } from "@/domain/quality";

const base = (over: Partial<ClosingFacts> = {}): ClosingFacts => ({
  month: "2026-10",
  closable: { ok: true },
  status: "in_progress",
  sources: [
    { key: "acc:a", name: "Leumi", kind: "bank", deferred: false, missing: 0, unknown: 0, required: true },
    { key: "card:v", name: "Visa", kind: "card", deferred: true, missing: 0, unknown: 0, required: true },
  ],
  coverage: { ratio: 1, missing: 0, unknown: 0 },
  unresolvedLines: 0,
  unreconciled: { count: 0, amount: 0 },
  billResiduals: { count: 0, amount: 0 },
  awaiting: { names: [], count: 0, amount: 0 },
  missingBalances: [],
  estimatedBalances: [],
  unconfirmedLoans: [],
  unallocatedRepayments: { names: [], count: 0, amount: 0 },
  staleDebts: [],
  review: { critical: [], warnings: [] },
  envelopes: { count: 0, needsResolution: [], carryPending: false, savingsPending: false },
  budgets: { count: 0 },
  reviewed: { savings: "x", summary: "x" },
  acks: [],
  notes: null,
  report: null,
  email: { auto: false, state: "none" },
  ...over,
});
const state = (f: ClosingFacts, k: string) => closingSteps(f).find((s) => s.key === k)!.state;

describe("closing steps", () => {
  it("18 steps; a clean month is confirmable and fully reconciled", () => {
    const steps = closingSteps(base());
    expect(steps.map((s) => s.key)).toEqual([...CLOSING_STEPS]);
    expect(confirmability(steps, { ok: true })).toEqual({ ok: true, blocking: [], pending: [] });
    expect(closingQuality(steps)).toBe("reconciled");
    expect(closingProgress(steps)).toEqual({ done: 15, total: 15 });
    expect(state(base(), "email")).toBe("off");
    expect(state(base(), "report")).toBe("after");
  });

  it("blocking: missing statement days, unresolved lines, critical points, deficits, an unclosed previous month, a month not closable", () => {
    const missing = base({ sources: [{ key: "card:v", name: "Visa", kind: "card", deferred: true, missing: 3, unknown: 0, required: true }] });
    expect(closingSteps(missing).find((s) => s.key === "cards")).toMatchObject({ state: "block", blocks: ["missing-statement"] });
    // an immediate-debit card's statement is not required by step 1
    expect(state(base({ sources: [{ key: "card:i", name: "Débit", kind: "card", deferred: false, missing: 3, unknown: 0, required: true }] }), "cards")).toBe("auto");
    expect(state(base({ unresolvedLines: 2 }), "recon")).toBe("block");
    const crit = qualityItem({ key: "x", kind: "receipt-mismatch", href: "/", months: ["2026-10"] });
    expect(state(base({ review: { critical: [crit], warnings: [] } }), "critical")).toBe("block");
    expect(state(base({ envelopes: { count: 1, needsResolution: ["e1"], carryPending: false, savingsPending: false } }), "allocations")).toBe("block");
    expect(state(base({ envelopes: { count: 1, needsResolution: [], carryPending: true, savingsPending: false } }), "envelopes")).toBe("block");
    // a deduction from savings while an earlier month is open blocks too (D-025)
    expect(state(base({ envelopes: { count: 1, needsResolution: [], carryPending: false, savingsPending: true } }), "envelopes")).toBe("block");
    expect(state(base({ envelopes: { count: 1, needsResolution: [], carryPending: false, savingsPending: false } }), "envelopes")).toBe("todo");
    const c = confirmability(closingSteps(missing), { ok: true });
    expect(c).toMatchObject({ ok: false, blocking: ["cards"] });
    expect(closingSteps(base({ closable: { ok: false, reason: "not-over" } })).find((s) => s.key === "confirm")).toMatchObject({ state: "block", blocks: ["not-closable"] });
  });

  it("warnings need an acknowledgement of their exact content; acknowledged ones make the closing limited", () => {
    const f = base({ missingBalances: ["Joint"], coverage: { ratio: 0.955, missing: 0, unknown: 2 } });
    const steps = closingSteps(f);
    const ws = closingWarnings(steps);
    expect(ws.map((w) => [w.key, w.percent])).toEqual([
      ["coverage:coverage-below", 95],
      ["balances:missing-balance", null],
    ]);
    expect(state(f, "warnings")).toBe("warn");
    expect(confirmability(steps, { ok: true }).pending).toEqual(["coverage", "balances", "warnings"]);
    const acked = base({ ...f, acks: ws.map((w) => ({ key: w.key, fingerprint: w.fingerprint, at: "t" })) });
    expect(state(acked, "balances")).toBe("ack");
    expect(confirmability(closingSteps(acked), { ok: true }).ok).toBe(true);
    expect(closingQuality(closingSteps(acked))).toBe("limited");
    // another account goes missing: the old acknowledgement no longer covers it
    const changed = base({ ...acked, missingBalances: ["Joint", "Cash"] });
    expect(state(changed, "balances")).toBe("warn");
  });

  it("month-end balances (D-025): exact or complete estimates are fine; partial / unreliable estimates need an acknowledgement of their reliability", () => {
    expect(state(base({}), "balances")).toBe("done");
    const est = base({ estimatedBalances: [{ name: "Joint", reliability: "partial" }] });
    const [w] = closingWarnings(closingSteps(est)).filter((x) => x.step === "balances");
    expect(w).toMatchObject({ key: "balances:balance-estimated", names: ["Joint"] });
    expect(state(est, "balances")).toBe("warn");
    const acked = base({ ...est, acks: [{ key: w!.key, fingerprint: w!.fingerprint, at: "t" }] });
    expect(state(acked, "balances")).toBe("ack");
    // the same account becomes unreliable: what was acknowledged changed
    expect(state(base({ ...acked, estimatedBalances: [{ name: "Joint", reliability: "unreliable" }] }), "balances")).toBe("warn");
  });

  it("review steps are « à revoir » until marked; notes are optional", () => {
    const f = base({ reviewed: {}, budgets: { count: 2 } });
    expect(["budgets", "savings", "summary"].map((k) => state(f, k))).toEqual(["todo", "todo", "todo"]);
    expect(state(f, "envelopes")).toBe("auto");
    expect(state(f, "notes")).toBe("opt");
    expect(state(base({ notes: "x" }), "notes")).toBe("done");
  });

  it("five month states", () => {
    expect(closingKind("open", null)).toBe("open");
    expect(closingKind("in_progress", "reconciled")).toBe("progress");
    expect(closingKind("closed", "reconciled")).toBe("closed");
    expect(closingKind("closed", "limited")).toBe("closed_lim");
    expect(closingKind("revalidate", "reconciled")).toBe("revalidate");
  });
});

describe("D-027 — statement applicability, reconciliation and validation apart (FIN-001)", () => {
  const ack = (f: ClosingFacts) => ({ ...f, acks: closingWarnings(closingSteps(f)).map((w) => ({ key: w.key, fingerprint: w.fingerprint, at: "2026-11-02T10:00:00Z" })) });
  const outcome = (f: ClosingFacts) => {
    const steps = closingSteps(f);
    return { confirm: confirmability(steps, f.closable).ok, as: closedAs(closingQuality(steps), statementScope(f.coverage)) };
  };

  it("no required statement (cash-only month, no account): confirmable, closed « no statements », never « reconciled »", () => {
    const f = base({ sources: [], coverage: { ratio: null, missing: 0, unknown: 0 } });
    expect(statementScope(f.coverage)).toBe("none");
    expect(state(f, "cards")).toBe("auto");
    expect(state(f, "banks")).toBe("auto");
    expect(outcome(f)).toEqual({ confirm: true, as: "no-statements" });
  });

  it("required statements missing: blocked (no closing at all)", () => {
    const f = base({ sources: [{ key: "acc:a", name: "Leumi", kind: "bank", deferred: false, missing: 4, unknown: 0, required: true }], coverage: { ratio: 0.87, missing: 4, unknown: 0 } });
    expect(outcome(f).confirm).toBe(false);
    expect(state(f, "banks")).toBe("block");
  });

  it("required statements fully imported and reconciled: closed « reconciled »", () => {
    expect(outcome(base())).toEqual({ confirm: true, as: "reconciled" });
  });

  it("unknown applicability (requirement undetermined): a warning to acknowledge, then closed with limitations", () => {
    const f = base({ sources: [{ key: "acc:a", name: "Leumi", kind: "bank", deferred: false, missing: 0, unknown: 31, required: true }], coverage: { ratio: null, missing: 0, unknown: 31 } });
    expect(statementScope(f.coverage)).toBe("unknown");
    expect(outcome(f).confirm).toBe(false);
    expect(outcome(ack(f))).toEqual({ confirm: true, as: "limited" });
    // (never « reconciled » nor « no statements » while undetermined)
    expect(closedAs("reconciled", "unknown")).toBe("unverified");
  });

  it("missing declared balance: unknown, to acknowledge; the closing then carries the limitation", () => {
    const f = base({ missingBalances: ["Leumi"] });
    expect(outcome(f).confirm).toBe(false);
    expect(outcome(ack(f))).toEqual({ confirm: true, as: "limited" });
  });

  it("acknowledged limitations with no statement required: still « limited » (the limitation wins)", () => {
    const f = base({ sources: [], coverage: { ratio: null, missing: 0, unknown: 0 }, awaiting: { names: ["Loyer"], count: 1, amount: 100 } });
    expect(outcome(ack(f))).toEqual({ confirm: true, as: "limited" });
  });

  it("the five month states are unchanged", () => {
    expect(closingKind("closed", "reconciled")).toBe("closed");
    expect(closingKind("closed", "limited")).toBe("closed_lim");
  });
});


describe("QA11-07 closing impact of a change (same rule as fin.closing_touch)", () => {
  it("a touched closed month is direct, later closed months dependent, earlier ones untouched; the structural touch makes every closed month dependent", async () => {
    const { closingTouchImpact, STRUCTURAL_TOUCH } = await import("@/domain/closing");
    const closed = ["2026-08", "2026-09", "2026-10", "2026-11"];
    expect(closingTouchImpact([], closed)).toEqual({ direct: [], dependent: [] });
    expect(closingTouchImpact(["2026-09"], closed)).toEqual({ direct: ["2026-09"], dependent: ["2026-10", "2026-11"] });
    expect(closingTouchImpact(["2026-11", "2026-09"], closed)).toEqual({ direct: ["2026-09", "2026-11"], dependent: ["2026-10"] });
    expect(closingTouchImpact(["2026-12"], closed)).toEqual({ direct: [], dependent: [] });
    expect(closingTouchImpact([STRUCTURAL_TOUCH], closed)).toEqual({ direct: [], dependent: closed });
    expect(closingTouchImpact([STRUCTURAL_TOUCH, "2026-10"], closed)).toEqual({ direct: ["2026-10"], dependent: ["2026-08", "2026-09", "2026-11"] });
  });
});

describe("REAL-047 — the coverage step agrees with the statement steps", () => {
  // nothing is known to be required (no ratio), but on some days nobody knows whether a statement was required
  const undetermined = base({
    sources: [
      { key: "acc:a", name: "Leumi", kind: "bank", deferred: false, missing: 0, unknown: 30, required: true },
      { key: "card:v", name: "Visa", kind: "card", deferred: true, missing: 0, unknown: 30, required: true },
    ],
    coverage: { ratio: null, missing: 0, unknown: 60 },
  });

  it("unknown coverage is never « nothing to do »: the step waits like the statement steps, without a second warning to acknowledge", () => {
    expect(state(undetermined, "banks")).toBe("warn");
    expect(state(undetermined, "coverage")).toBe("warn");
    expect(closingSteps(undetermined).find((x) => x.key === "coverage")!.warnings).toEqual([]);
    // acknowledging the statement steps' warnings settles it too — nothing is acknowledged automatically
    const acks = closingWarnings(closingSteps(undetermined)).map((w) => ({ key: w.key, fingerprint: w.fingerprint, at: "2031-01-01T00:00:00.000Z" }));
    expect(state({ ...undetermined, acks }, "coverage")).toBe("ack");
  });

  it("a month where no statement is required at all stays « nothing to do »", () => {
    expect(state(base({ sources: [], coverage: { ratio: null, missing: 0, unknown: 0 } }), "coverage")).toBe("auto");
  });
});
