import { describe, expect, it } from "vitest";

import { statementReconcilable } from "@/domain/imports/plan";

/** QA-FINAL-02 — « Rapprocher avec un relevé » is offered only where a personal movement a statement can show exists. */
describe("statement reconciliation eligibility", () => {
  const bank = "acc-bank";
  const wallet = "acc-wallet";
  const statementAccounts = new Set([bank]);
  const base = { kind: "expense", funding: "personal" as const, reconciled: false };

  it("a purchase paid by card or from the bank, not reconciled yet: offered", () => {
    expect(statementReconcilable({ ...base, settlements: [{ accountId: bank, viaCardBill: false }] }, statementAccounts)).toBe(true);
    expect(statementReconcilable({ ...base, settlements: [{ accountId: null, viaCardBill: true }] }, statementAccounts)).toBe(true);
  });

  it("paid by another person — no personal movement at all: never offered", () => {
    expect(statementReconcilable({ ...base, funding: "third_party", settlements: [] }, statementAccounts)).toBe(false);
  });

  it("paid in cash only: no statement shows it", () => {
    expect(statementReconcilable({ ...base, settlements: [{ accountId: wallet, viaCardBill: false }] }, statementAccounts)).toBe(false);
  });

  it("a mixed payment: its card part can still be reconciled; once reconciled, not offered again", () => {
    const mixed = [
      { accountId: wallet, viaCardBill: false },
      { accountId: bank, viaCardBill: false },
    ];
    expect(statementReconcilable({ ...base, settlements: mixed }, statementAccounts)).toBe(true);
    expect(statementReconcilable({ ...base, settlements: mixed, reconciled: true }, statementAccounts)).toBe(false);
  });

  it("a card bill is reconciled through the bank's debit line, not offered as a purchase", () => {
    expect(statementReconcilable({ ...base, kind: "card_settlement", settlements: [{ accountId: bank, viaCardBill: false }] }, statementAccounts)).toBe(false);
  });
});
