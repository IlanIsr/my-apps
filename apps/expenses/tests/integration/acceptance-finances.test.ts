/**
 * Phase 12.7 acceptance corrections — the financial position on real services (PGlite, real migrations).
 * REAL-006 (outstanding debt), REAL-008 (reference dates), REAL-009 / REAL-014 (repayments whose split is unknown).
 * Invented data only, dated outside any real period.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { DEFAULT_DASHBOARD } from "@/domain/stats/dashboard";
import type { StatsQuery } from "@/domain/stats/query";
import { createAccount } from "@/server/accounts";
import { declareBalance } from "@/server/balances";
import { ensureDefaultCategories } from "@/server/categories";
import { createLoan, getCommitment } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { applyImport, createDraft, draftView, previewImport, updateDraft } from "@/server/imports";
import { financesView, overview } from "@/server/stats";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2031-06-20";
const BANK_HEAD = "תאריך,תאריך ערך,תיאור,אסמכתא,חובה,זכות";
const month = (m: string): StatsQuery => ({ period: { key: "pick", month: m, from: null, to: null }, compare: "none", perspective: "purchase" });
const current: StatsQuery = { period: { key: "month", month: null, from: null, to: null }, compare: "none", perspective: "purchase" };

/** A loan the bank declared on 8 June, with two earlier repayments recorded and nothing known before them. */
async function lateDeclaredLoan() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const bank = await createAccount(db, ctx, { name: "Compte", type: "bank" }, today);
  await declareBalance(db, ctx, { accountId: bank.id, date: "2031-05-31", amount: 900_000 }, today);
  await declareBalance(db, ctx, { accountId: bank.id, date: "2031-06-15", amount: 1_100_000 }, today);
  const loan = await createLoan(
    db,
    ctx,
    { name: "Prêt travaux", lender: "Banque", initialPrincipal: 6_000_000, monthlyPayment: 130_000, startDate: "2030-01-10", expectedEndDate: "2034-01-10", accountId: bank.id, rate: { kind: "fixed", fixedRate: 45_000 }, outstanding: { date: "2031-06-08", amount: 4_100_000, source: "Relevé" } },
    today,
  );
  const repay = (date: string, principal: string, interest: string) =>
    createEntry(db, ctx, { draft: { ...emptyDraft("loan_pay", date, "cash"), accountId: bank.id, commitmentId: loan.id, amount: "1300", components: { principal, interest, fees: "0" } } as EntryDraft, merchantName: null }, today);
  await repay("2031-03-10", "1100", "200");
  await repay("2031-04-10", "1105", "195");
  return { ctx, bank, loan };
}

describe("REAL-006 — the outstanding debt is one figure, on every screen and at every date", () => {
  it("a past month before the first declaration: the debt is unknown — never the negative sum of the repayments recorded", async () => {
    const s = await lateDeclaredLoan();
    const fin = await financesView(db, s.ctx, month("2031-05"), today);
    expect(fin.debt).toEqual({ outstanding: null, unknown: 1 });
    expect(fin.netPosition).toBeNull();
    expect(fin.commitments[0]).toMatchObject({ outstanding: null, basis: "unknown", incomplete: { firstDeclared: "2031-06-08" }, declared: null });
    const ov = await overview(db, s.ctx, month("2031-05"), today, DEFAULT_DASHBOARD);
    expect(ov.widgets.debt).toMatchObject({ outstanding: null });
    expect(ov.widgets.debt!.items[0]).toMatchObject({ outstanding: null });
  });

  it("today: the bank's declaration, on the statistics exactly as on the loan's own page", async () => {
    const s = await lateDeclaredLoan();
    const own = (await getCommitment(db, s.ctx, s.loan.id, today)).commitment.outstanding;
    expect(own).toMatchObject({ amount: 4_100_000, basis: "declared", after: 0 });
    const fin = await financesView(db, s.ctx, current, today);
    expect(fin.debt).toEqual({ outstanding: 4_100_000, unknown: 0 });
    expect(fin.commitments[0]).toMatchObject({ outstanding: 4_100_000, basis: "declared", declared: { date: "2031-06-08", amount: 4_100_000 }, after: 0 });
    const ov = await overview(db, s.ctx, current, today, DEFAULT_DASHBOARD);
    expect(ov.widgets.debt!.outstanding).toBe(4_100_000);
    // a repayment recorded after the declaration lowers the estimate by its principal only, once
    await createEntry(db, s.ctx, { draft: { ...emptyDraft("loan_pay", "2031-06-10", "cash"), accountId: s.bank.id, commitmentId: s.loan.id, amount: "1300", components: { principal: "1110", interest: "190", fees: "0" } } as EntryDraft, merchantName: null }, today);
    expect((await financesView(db, s.ctx, current, today)).debt.outstanding).toBe(4_100_000 - 111_000);
    expect((await getCommitment(db, s.ctx, s.loan.id, today)).commitment.outstanding.amount).toBe(4_100_000 - 111_000);
  });
});

describe("REAL-008 — every balance says which day it describes", () => {
  it("a past month shows its last day, the current period shows today; a later declaration never reaches back", async () => {
    const s = await lateDeclaredLoan();
    const past = await financesView(db, s.ctx, month("2031-05"), today);
    expect(past.asOf).toEqual({ date: "2031-05-31", today: false });
    // the balance declared on 15 June is not May's
    expect(past.liquidity.declared).toBe(900_000);
    const now = await financesView(db, s.ctx, current, today);
    expect(now.asOf).toEqual({ date: today, today: true });
    expect(now.liquidity.declared).toBe(1_100_000);
  });
});

describe("REAL-009 / REAL-014 — a repayment whose split is unknown is not « nothing repaid »", () => {
  it("bank debits of the loan's account still waiting for a decision make the period's principal and interest partial", async () => {
    const s = await lateDeclaredLoan();
    const before = await financesView(db, s.ctx, month("2031-05"), today);
    expect(before.repayments).toEqual({ principal: 0, interest: 0, recorded: 0, pendingDebits: 0, unallocated: { count: 0, amount: 0 } });
    // May's statement: one debit left « later » (its split is not known yet)
    const id = await createDraft(db, s.ctx, { source: { kind: "bank", accountId: s.bank.id }, fileName: "mai.csv", bytes: new TextEncoder().encode(`${BANK_HEAD}\n10/05/2031,10/05/2031,הלוואה,880011,1300.00,\n`) }, today);
    const v = await draftView(db, s.ctx, id);
    const b = await updateDraft(db, s.ctx, id, v.batch.revision, { period: { from: "2031-05-01", to: "2031-05-31" } });
    const p = await previewImport(db, s.ctx, id, today);
    await applyImport(db, s.ctx, id, { token: p.token, expectedRevision: b.revision, decisions: [{ row: p.lines[0]!.line.row, decision: { action: "later" } }] }, today);
    const after = await financesView(db, s.ctx, month("2031-05"), today);
    expect(after.repayments).toEqual({ principal: 0, interest: 0, recorded: 0, pendingDebits: 1, unallocated: { count: 0, amount: 0 } });
    // March has a recorded repayment and nothing pending
    expect((await financesView(db, s.ctx, month("2031-03"), today)).repayments).toEqual({ principal: 110_000, interest: 20_000, recorded: 1, pendingDebits: 0, unallocated: { count: 0, amount: 0 } });
    // and the loan itself says its history is partial, with the way to those rows
    const loan = (await getCommitment(db, s.ctx, s.loan.id, today)).commitment;
    expect(loan.pendingDebits).toEqual({ count: 1, accountId: s.bank.id, from: "2031-05-10", to: "2031-05-10" });
  });
});
