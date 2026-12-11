/**
 * A synthetic closing snapshot — fictional names and figures, no real data —
 * for the report rendering tests and the preview-only PDF diagnostic
 * (`/api/reports/diagnostic`). Pure and client-safe.
 */
import { type ClosingSnapshot, SNAPSHOT_SCHEMA } from "@/domain/closing-snapshot";

export function sampleSnapshot(over: Partial<ClosingSnapshot> = {}): ClosingSnapshot {
  return {
    schema: SNAPSHOT_SCHEMA,
    month: "2026-10",
    period: { from: "2026-10-01", to: "2026-10-31" },
    currency: "ILS",
    historyStart: "2026-08-09",
    indicators: { coverage: { ratio: 0.97, missing: 0, unknown: 1 }, reconciliation: { unresolvedLines: 0, unreconciled: 2, unreconciledAmount: 4500, billResiduals: 0 }, validation: "limited" },
    figures: { income: 1_850_000, gross: 1_234_567, refunds: 12_000, reimbursements: 0, net: 1_222_567, thirdParty: 8_000, purchases: 41, principal: 150_000, interest: 31_000, fees: 1_000, netFlow: 477_433, potentialSavings: 627_433, budgetBalance: -21_400 },
    previous: { month: "2026-09", net: 1_100_000, income: 1_850_000 },
    income: [{ key: "salary", name: null, amount: 1_850_000 }],
    categories: [
      { id: "c1", key: "groceries", name: null, amount: 412_300, previous: 398_000, children: [{ id: "c1a", key: null, name: "Marché", amount: 52_300, previous: 41_000 }] },
      { id: "c2", key: null, name: "Restaurants & cafés", amount: 101_400, previous: 80_000, children: [] },
      { id: "c3", key: "home", name: null, amount: 708_867, previous: 622_000, children: [] },
    ],
    merchants: [
      { name: "Shufersal", amount: 300_000 },
      { name: "שופרסל דיל", amount: 112_300 },
      { name: null, amount: 810_267 },
    ],
    payments: [
      { kind: "card", name: "Visa ·4821", amount: 600_000 },
      { kind: "bank", name: null, amount: 600_000 },
      { kind: "cash", name: null, amount: 22_567 },
    ],
    nature: { fixed: 708_867, variable: 513_700, recurring: 700_000, oneOff: 522_567, personal: 1_222_567, thirdParty: 8_000 },
    budgets: [
      { categoryId: "c1", key: "groceries", name: null, child: false, budgeted: 400_000, spent: 412_300, remaining: -12_300, previousRatio: 0.92, over: true },
      { categoryId: "c2", key: null, name: "Restaurants & cafés", child: false, budgeted: 92_300, spent: 101_400, remaining: -9_100, previousRatio: 0.87, over: true },
    ],
    envelopes: [{ name: "Courses", allocation: 400_000, carriedIn: 10_000, spent: 412_300, rest: -2_300, toSavings: 0, carryOut: -2_300, released: 0, overspent: 2_300, deducted: 0, toReturn: 0 }],
    savings: { potential: 627_433, allocated: 250_000, actual: 1_500_000, transfers: 200_000, declared: { amount: 1_500_000, date: "2026-10-31", estimated: false } },
    accounts: [
      { name: "Leumi · courant", type: "bank", liquid: true, declared: { amount: 470_000, date: "2026-10-27" }, basis: "estimated", amount: 480_000, reliability: "partial", ageDays: 4 },
      { name: "Compte joint", type: "joint", liquid: true, declared: null, basis: "unknown", amount: null, reliability: "unknown", ageDays: null },
      { name: "Épargne", type: "savings", liquid: false, declared: { amount: 1_500_000, date: "2026-10-31" }, basis: "declared", amount: 1_500_000, reliability: "exact", ageDays: 0 },
    ],
    position: { liquidity: 480_000, cash: null, savings: 1_500_000, receivables: 50_000, debt: 3_900_000, net: -1_870_000, undeclared: 1, estimated: 1 },
    loans: [{ name: "Prêt auto", rate: 40_000, outstanding: 3_850_000, outstandingDate: "2026-10-31", freshness: "recent", principal: 150_000, interest: 31_000, fees: 1_000, monthly: 182_000, end: "2028-02-12" }],
    debts: [{ name: "Avi", direction: "owed", outstanding: 50_000, asOf: "2026-08-02", freshness: "old", monthly: null, end: null }],
    installments: [{ name: "Réfrigérateur", total: 450_000, remaining: 300_000, end: "2027-04-10" }],
    projection: {
      asOf: "2026-11-03",
      scenario: "realistic",
      start: 480_000,
      startComplete: false,
      income: 1_850_000,
      variable: 520_000,
      loans: 182_000,
      horizons: [
        { months: 3, end: 900_000, low: -120_000, lowMonth: "2026-12", negative: ["2026-12"] },
        { months: 6, end: 1_500_000, low: -120_000, lowMonth: "2026-12", negative: ["2026-12"] },
        { months: 12, end: 3_200_000, low: -120_000, lowMonth: "2026-12", negative: ["2026-12"] },
      ],
      missing: 1,
      endings: [{ name: "Réfrigérateur", date: "2027-04-10" }],
      reliability: "reduced",
    },
    limitations: [
      { key: "balances:missing-balance", step: "balances", kind: "missing-balance", names: ["Compte joint"], count: 1, amount: null, percent: null, fingerprint: "missing-balance|Compte joint|1||", at: "2026-11-03T08:00:00.000Z" },
      { key: "coverage:coverage-below", step: "coverage", kind: "coverage-below", names: [], count: 1, amount: null, percent: 97, fingerprint: "coverage-below||1||97", at: "2026-11-03T08:01:00.000Z" },
    ],
    adjustments: [{ at: "2026-10-20T10:00:00.000Z", entity: "transaction", action: "update", before: 12_000, after: 10_500, reason: "ticket corrigé" }],
    notes: "Relevé du compte joint demandé.\n<b>pas du HTML</b> — שורה בעברית",
    reason: null,
    ...over,
  };
}
