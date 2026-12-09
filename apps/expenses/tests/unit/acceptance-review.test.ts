/**
 * REAL-027 — review alerts of one group read in a stable, useful order, and each says which period and source it is
 * about without being opened. The source label is display context: it never changes what an acknowledgement covers.
 */
import { describe, expect, it } from "vitest";

import { qualityItem, sortItems } from "@/domain/quality";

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
