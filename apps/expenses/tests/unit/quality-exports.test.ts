/** Phase 10 — À vérifier points (pure) and export cells. */
import { describe, expect, it } from "vitest";

import { safeText, shekels, toCsv } from "@/domain/exports";
import { countBySeverity, headerCount, qualityItem, sortItems, splitAcknowledged } from "@/domain/quality";

describe("À vérifier points", () => {
  it("severity and category from the kind; critical accounting points cannot be acknowledged", () => {
    const a = qualityItem({ key: "bill:1", kind: "card-bill-residual", href: "/", amount: 1200, months: ["2026-10"] });
    expect(a).toMatchObject({ severity: "warning", category: "accounting", ackable: true });
    expect(qualityItem({ key: "r", kind: "receipt-mismatch", href: "/" }).ackable).toBe(false);
    expect(qualityItem({ key: "n", kind: "negative-projection", href: "/" })).toMatchObject({ severity: "critical", category: "finance", ackable: true });
  });

  it("an acknowledgement covers its exact content; the header counts open criticals and warnings only", () => {
    const i1 = qualityItem({ key: "bal:a", kind: "balance-old", href: "/", subject: "Leumi", count: 40 });
    const i2 = qualityItem({ key: "drafts", kind: "receipt-draft", href: "/", count: 2 });
    const ack = { itemKey: "bal:a", fingerprint: i1.fingerprint, note: null, ackedAt: "t" };
    expect(splitAcknowledged([i1, i2], [ack]).open.map((i) => i.key)).toEqual(["drafts"]);
    const older = qualityItem({ key: "bal:a", kind: "balance-old", href: "/", subject: "Leumi", count: 41 });
    expect(splitAcknowledged([older], [ack]).open).toHaveLength(1);
    expect(headerCount([i1, i2])).toBe(1);
    expect(countBySeverity([i1, i2])).toEqual({ critical: 0, warning: 1, info: 1 });
    expect(sortItems([i2, i1]).map((i) => i.key)).toEqual(["bal:a", "drafts"]);
  });
});

describe("export cells", () => {
  it("formula-like texts are neutralised; amounts stay exact", () => {
    expect(["=SUM(A1)", "+972", "-x", "@cmd", "\tx", "−y", "Café"].map(safeText)).toEqual(["'=SUM(A1)", "'+972", "'-x", "'@cmd", "'\tx", "'−y", "Café"]);
    expect([0, 5, -5, 1234567, -100].map(shekels)).toEqual(["0.00", "0.05", "-0.05", "12345.67", "-1.00"]);
    expect(toCsv(["a", "b"], [['x,"y"', 1], ["שלום\nעולם", null]])).toBe('﻿a,b\r\n"x,""y""",1\r\n"שלום\nעולם",\r\n');
  });
});
