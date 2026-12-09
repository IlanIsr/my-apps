/**
 * REAL-027 — review alerts of one group read in a stable, useful order, and each says which period and source it is
 * about without being opened. The source label is display context: it never changes what an acknowledgement covers.
 */
import { describe, expect, it } from "vitest";

import { qualityItem, residualParts, sortItems } from "@/domain/quality";

describe("review alerts: context and order", () => {
  it("the source label is shown, and is not part of the content an acknowledgement covers", () => {
    const plain = qualityItem({ key: "bill:1", kind: "card-bill-residual", amount: 12_300, date: "2031-03-10", months: ["2031-03"], href: "/x" });
    const withSource = qualityItem({ key: "bill:1", kind: "card-bill-residual", amount: 12_300, date: "2031-03-10", months: ["2031-03"], href: "/x", context: "Carte ••0000" });
    expect(withSource.context).toBe("Carte ••0000");
    expect(plain.context).toBeNull();
    expect(withSource.fingerprint).toBe(plain.fingerprint);
  });

  it("inside a group: the latest period first, then the source, always the same order", () => {
    const item = (key: string, month: string, subject: string) => qualityItem({ key, kind: "undetermined-statements", subject, count: 30, months: [month], href: "/x" });
    const sorted = sortItems([item("b", "2031-01", "Compte"), item("d", "2031-03", "Carte"), item("a", "2031-03", "Compte"), item("c", "2031-02", "Carte")]);
    expect(sorted.map((i) => [i.months[0], i.subject])).toEqual([
      ["2031-03", "Carte"],
      ["2031-03", "Compte"],
      ["2031-02", "Carte"],
      ["2031-01", "Compte"],
    ]);
    // severity, then the category, still come first
    const critical = qualityItem({ key: "z", kind: "unresolved-lines", count: 2, months: ["2030-01"], href: "/x" });
    expect(sortItems([...sorted, critical])[0]!.key).toBe("z");
  });
});

/**
 * REAL-028 — the part of a card debit that its linked operations do not explain is described from the card's own
 * statement: what is still waiting there on that debit day, and what that statement does not list at all. Nothing is
 * created to make it disappear.
 */
describe("an unexplained part of a card debit, read against the card's statement", () => {
  it("entirely made of statement lines still waiting: nothing is absent from the statement", () => {
    expect(residualParts(60_000, { count: 1, net: 60_000 })).toEqual({ pending: { count: 1, amount: 60_000 }, unlisted: 0 });
  });

  it("partly waiting, partly not on the statement at all (an earlier instalment plan, another card)", () => {
    expect(residualParts(47_500, { count: 2, net: 30_000 })).toEqual({ pending: { count: 2, amount: 30_000 }, unlisted: 17_500 });
  });

  it("a pending refund lowers what waits, so more of the debit is absent from the statement", () => {
    expect(residualParts(10_000, { count: 1, net: -5_000 })).toEqual({ pending: { count: 1, amount: -5_000 }, unlisted: 15_000 });
  });

  it("no pending line: the whole part is absent from the statement; the detail never changes what an acknowledgement covers", () => {
    expect(residualParts(17_500, { count: 0, net: 0 })).toEqual({ pending: null, unlisted: 17_500 });
    const plain = qualityItem({ key: "bill:1", kind: "card-bill-residual", amount: 17_500, date: "2031-03-10", months: ["2031-03"], href: "/x" });
    const detailed = qualityItem({ key: "bill:1", kind: "card-bill-residual", amount: 17_500, date: "2031-03-10", months: ["2031-03"], href: "/y", parts: residualParts(17_500, { count: 0, net: 0 }) });
    expect(plain.parts).toBeNull();
    expect(detailed.parts).toEqual({ pending: null, unlisted: 17_500 });
    expect(detailed.fingerprint).toBe(plain.fingerprint);
  });
});
