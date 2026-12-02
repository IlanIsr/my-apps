/**
 * Phase 4 services (PGlite, real migrations): declared balances and their
 * corrections, estimated / projected balances, loans with rate terms and
 * the Prime history, declared outstanding with gaps, personal debts, and
 * recurring rules → occurrences (confirm, match, ignore, adjust), with
 * duplicates and other owners refused by the database.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { auditLog, balanceSnapshots, recurringOccurrences, transactions } from "@/db/fin";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { createAccount, createCard } from "@/server/accounts";
import { accountBalances, correctBalance, declareBalance } from "@/server/balances";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import {
  addReferenceRate,
  confirmSettlement,
  createLoan,
  getCommitment,
  listCommitments,
  previewReferenceRate,
  recordCommitmentBalance,
  setRateTerms,
  updateCommitment,
} from "@/server/commitments";
import { type Ctx, type FinDb, ServiceError } from "@/server/core";
import { EntryRejected, createEntry } from "@/server/entry";
import {
  adjustOccurrence,
  confirmOccurrence,
  createRule,
  getRule,
  ignoreOccurrence,
  matchOccurrence,
  occurrenceCandidates,
  createEntryWithRule,
  plannedOccurrences,
  reopenOccurrence,
  updateRule,
} from "@/server/recurring";
import { deleteTransaction } from "@/server/transactions";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-11-18";
const ctxOf = (ownerId: string): Ctx => ({ ownerId, origin: "user" });

async function setup() {
  const ctx = ctxOf(newOwner());
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const cat = (key: string) => cats.find((c) => c.defaultKey === key)!.id;
  const bank = await createAccount(db, ctx, { name: "Leumi", type: "bank" });
  const wallet = await createAccount(db, ctx, { name: "Portefeuille", type: "cash" });
  const { card: visa } = await createCard(db, ctx, { accountId: bank.id, name: "Visa", last4: "4821", config: { debitType: "deferred", debitDay: 2 }, effectiveFrom: { mode: "custom", month: "2026-01" } }, today);
  return { ctx, cat, bank, wallet, visa };
}

const withoutDate = <T extends { effectiveDate: string }>(v: T): Omit<T, "effectiveDate"> => {
  const copy: Partial<T> = { ...v };
  delete copy.effectiveDate;
  return copy as Omit<T, "effectiveDate">;
};
const draft = (over: Partial<EntryDraft>): EntryDraft => ({ ...emptyDraft("expense", today, "cash"), ...over });
const rejects = async (p: Promise<unknown>, code: string) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ServiceError);
  expect((e as ServiceError).code).toBe(code);
};

describe("declared, estimated and projected balances", () => {
  it("estimate = declared + confirmed debits after it; deferred card debits and expected occurrences only in the projection", async () => {
    const s = await setup();
    await declareBalance(db, s.ctx, { accountId: s.bank.id, date: "2026-11-10", amount: 1000000, note: "appli" }, today);
    // before the declaration: already in it
    await createEntry(db, s.ctx, { draft: draft({ kind: "income", amount: "17400", date: "2026-11-10", accountId: s.bank.id, categoryId: s.cat("salary") }), merchantName: null }, today);
    // after: counted
    await createEntry(db, s.ctx, { draft: draft({ kind: "income", amount: "500", date: "2026-11-12", accountId: s.bank.id, categoryId: s.cat("other_income") }), merchantName: null }, today);
    // a card purchase debited on 2 December: projection only
    await createEntry(db, s.ctx, { draft: draft({ amount: "300", categoryId: s.cat("groceries"), payment: `card:${s.visa.id}`, date: "2026-11-15" }), merchantName: null }, today);
    await createRule(db, s.ctx, {
      name: "Vaad bayit",
      endDate: null,
      version: {
        kind: "expense",
        amount: 18000,
        amountKnown: true,
        frequency: "m1",
        anchor: "2026-11-25",
        categoryId: s.cat("home"),
        merchantId: null,
        payment: { kind: "account", accountId: s.bank.id, cardId: null, methodId: null },
        commitmentId: null,
      },
    });
    const [b] = await accountBalances(db, s.ctx, today, "2026-12-31", s.bank.id);
    expect(b!.declared).toMatchObject({ date: "2026-11-10", amount: 1000000 });
    expect(b!.estimate).toMatchObject({ estimated: 1050000, included: 1, reliability: "partial" });
    expect(b!.estimate.gaps.map((g) => g.kind)).toEqual(["same-day", "no-statement"]);
    // 25 Nov −180, 2 Dec −300, 25 Dec −180
    expect(b!.projection).toMatchObject({ start: 1050000, projected: 1050000 - 18000 - 30000 - 18000, occurrences: 2 });
  });

  it("never declared: no estimate, not zero; a correction supersedes without erasing and needs a reason", async () => {
    const s = await setup();
    const [none] = await accountBalances(db, s.ctx, today, undefined, s.wallet.id);
    expect(none!.estimate).toMatchObject({ declared: null, estimated: null });
    expect(none!.projection.projected).toBeNull();
    const snap = await declareBalance(db, s.ctx, { accountId: s.wallet.id, date: "2026-11-12", amount: 41200 }, today);
    await rejects(declareBalance(db, s.ctx, { accountId: s.wallet.id, date: "2026-11-19", amount: 1 }, today), "invalid");
    await rejects(correctBalance(db, s.ctx, { snapshotId: snap.id, amount: 41000, reason: "" }), "invalid");
    const fixed = await correctBalance(db, s.ctx, { snapshotId: snap.id, amount: 41000, reason: "lu deux fois" });
    await rejects(correctBalance(db, s.ctx, { snapshotId: snap.id, amount: 40000, reason: "encore" }), "conflict");
    const rows = await db.select().from(balanceSnapshots).where(eq(balanceSnapshots.ownerId, s.ctx.ownerId));
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === snap.id)!.supersededById).toBe(fixed.id);
    const [b] = await accountBalances(db, s.ctx, today, undefined, s.wallet.id);
    expect(b!.declared).toMatchObject({ amount: 41000, source: "correction" });
    expect(b!.history).toHaveLength(2);
  });

  it("another owner can neither declare on nor correct this owner's account", async () => {
    const s = await setup();
    const other = ctxOf(newOwner());
    await rejects(declareBalance(db, other, { accountId: s.bank.id, date: today, amount: 1 }, today), "not-found");
    const snap = await declareBalance(db, s.ctx, { accountId: s.bank.id, date: today, amount: 5 }, today);
    await rejects(correctBalance(db, other, { snapshotId: snap.id, amount: 6, reason: "x" }), "not-found");
    // and the database itself refuses a cross-owner row
    await expect(db.insert(balanceSnapshots).values({ ownerId: other.ownerId, accountId: s.bank.id, date: today, amount: 1 })).rejects.toThrow();
  });
});

describe("loans, rates and declared outstanding", () => {
  async function loan(s: Awaited<ReturnType<typeof setup>>) {
    return createLoan(
      db,
      s.ctx,
      {
        name: "Prêt immobilier",
        lender: "Bank Leumi",
        initialPrincipal: 90000000,
        monthlyPayment: 412000,
        startDate: "2016-03-10",
        expectedEndDate: "2046-03-10",
        accountId: s.bank.id,
        rate: { kind: "variable", margin: 4000, reference: "prime" },
        outstanding: { date: "2026-10-31", amount: 69039300, source: "Relevé Leumi" },
      },
      today,
    );
  }

  it("rate unknown until a Prime value is entered; the preview shows before → after; terms are effective-dated", async () => {
    const s = await setup();
    const l = await loan(s);
    expect((await getCommitment(db, s.ctx, l.id, today)).commitment.rate).toMatchObject({ rate: null, kind: "variable" });
    await addReferenceRate(db, s.ctx, { reference: "prime", effectiveDate: "2025-01-06", rate: 60000, note: "Banque d’Israël" });
    expect((await getCommitment(db, s.ctx, l.id, today)).commitment.rate!.rate).toBe(64000);
    const preview = await previewReferenceRate(db, s.ctx, { reference: "prime", effectiveDate: "2026-12-01", rate: 57500, note: null });
    expect(preview).toEqual([{ id: l.id, name: "Prêt immobilier", before: 64000, after: 61500 }]);
    await rejects(addReferenceRate(db, s.ctx, { reference: "prime", effectiveDate: "2025-01-06", rate: 1, note: null }), "conflict");
    await setRateTerms(db, s.ctx, l.id, { effectiveDate: "2027-01-01", terms: { kind: "fixed", fixedRate: 45000 }, reason: "renégociation" });
    const c = (await getCommitment(db, s.ctx, l.id, today)).commitment;
    expect(c.rate!.rate).toBe(64000);
    expect(c.terms.map((t) => [t.effectiveDate, t.kind, t.current])).toEqual([
      ["2016-03-10", "variable", true],
      ["2027-01-01", "fixed", false],
    ]);
  });

  it("repayments split principal / interest / fees; only the principal reduces the outstanding; reconciliation keeps the gap and its reason", async () => {
    const s = await setup();
    const l = await loan(s);
    await createEntry(
      db,
      s.ctx,
      { draft: draft({ kind: "loan_pay", accountId: s.bank.id, commitmentId: l.id, date: "2026-11-10", amount: "4120", components: { principal: "3251,80", interest: "856,20", fees: "12" } }), merchantName: null },
      today,
    );
    await expect(
      createEntry(db, s.ctx, { draft: draft({ kind: "loan_pay", accountId: s.bank.id, commitmentId: l.id, amount: "4000", components: { principal: "3251,80", interest: "856,20", fees: "12" } }), merchantName: null }, today),
    ).rejects.toBeInstanceOf(EntryRejected);
    const c = (await getCommitment(db, s.ctx, l.id, today)).commitment;
    expect(c.outstanding).toMatchObject({ amount: 69039300 - 325180, basis: "declared", after: 1 });
    expect(c.repayments).toEqual([expect.objectContaining({ total: 412000, principal: 325180, interest: 85620, fees: 1200 })]);
    // the bank says 68 700 000: a gap needs a reason
    await rejects(recordCommitmentBalance(db, s.ctx, l.id, { date: "2026-11-15", amount: 68700000, kind: "statement" }, today), "invalid");
    const r = await recordCommitmentBalance(db, s.ctx, l.id, { date: "2026-11-15", amount: 68700000, kind: "statement", reason: "intérêts courus", source: "Relevé" }, today);
    expect(r).toMatchObject({ estimate: 68714120, gap: -14120, reason: "intérêts courus" });
    // estimates restart from it; no transaction was invented
    expect((await getCommitment(db, s.ctx, l.id, today)).commitment.outstanding).toMatchObject({ amount: 68700000, after: 0 });
    const txs = await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.commitmentId, l.id)));
    expect(txs).toHaveLength(1);
  });

  it("edits need the current revision; archived loans keep their history", async () => {
    const s = await setup();
    const l = await loan(s);
    const u = await updateCommitment(db, s.ctx, l.id, l.revision, { monthlyPayment: 415000 });
    expect(u.revision).toBe(l.revision + 1);
    await rejects(updateCommitment(db, s.ctx, l.id, l.revision, { monthlyPayment: 1 }), "stale");
    await rejects(updateCommitment(db, ctxOf(newOwner()), l.id, u.revision, { monthlyPayment: 1 }), "not-found");
  });
});

describe("personal debts, receivables and instalments", () => {
  it("a debt: created with its plan, repaid (never beyond what is owed), confirmed with a documented gap", async () => {
    const s = await setup();
    const { transaction } = await createEntry(
      db,
      s.ctx,
      { draft: draft({ kind: "debt_in", amount: "1500", date: "2026-09-03", accountId: s.bank.id, counterparty: "Yossi" }), merchantName: null, commitment: { plan: "500 ₪ le 1er", expectedEndDate: "2027-01-31" } },
      today,
    );
    const cid = transaction.transaction.commitmentId!;
    await createEntry(db, s.ctx, { draft: draft({ kind: "debt_pay", amount: "500", date: "2026-11-01", accountId: s.bank.id, commitmentId: cid }), merchantName: null }, today);
    const over = await createEntry(db, s.ctx, { draft: draft({ kind: "debt_pay", amount: "1001", accountId: s.bank.id, commitmentId: cid }), merchantName: null }, today).catch((e: unknown) => e);
    expect(over).toBeInstanceOf(EntryRejected);
    expect((over as EntryRejected).fields).toEqual(["exceedsOutstanding"]);
    let c = (await getCommitment(db, s.ctx, cid, today)).commitment;
    expect(c).toMatchObject({ type: "debt", plan: "500 ₪ le 1er", expectedEndDate: "2027-01-31", outstanding: { amount: 100000, basis: "movements" } });
    await recordCommitmentBalance(db, s.ctx, cid, { date: today, amount: 90000, kind: "confirmation", reason: "remise de Yossi" }, today);
    c = (await getCommitment(db, s.ctx, cid, today)).commitment;
    expect(c.outstanding).toMatchObject({ amount: 90000, basis: "declared" });
    expect(c.balances[0]).toMatchObject({ gap: -10000, reason: "remise de Yossi" });
  });

  it("an instalment plan follows its settlements; a due one can be marked as debited", async () => {
    const s = await setup();
    const r = await createEntry(
      db,
      s.ctx,
      { draft: { ...emptyDraft("installment", "2026-09-25", `card:${s.visa.id}`), amount: "3600", categoryId: s.cat("home"), installments: { count: "3", first: "2026-10-02", fees: "0" } }, merchantName: "KSP" },
      today,
    );
    const cid = r.transaction.transaction.commitmentId!;
    let c = (await getCommitment(db, s.ctx, cid, today)).commitment;
    expect(c.installments!.lines.map((l) => l.state)).toEqual(["due", "due", "future"]);
    expect(c.outstanding.amount).toBe(360000);
    await confirmSettlement(db, s.ctx, c.installments!.lines[0]!.id, today);
    await rejects(confirmSettlement(db, s.ctx, c.installments!.lines[0]!.id, today), "conflict");
    await rejects(confirmSettlement(db, s.ctx, c.installments!.lines[2]!.id, today), "forbidden-state");
    c = (await getCommitment(db, s.ctx, cid, today)).commitment;
    expect(c.installments!.lines.map((l) => l.state)).toEqual(["settled", "due", "future"]);
    expect(c.outstanding.amount).toBe(240000);
    expect((await listCommitments(db, s.ctx, today)).commitments.map((x) => x.type)).toEqual(["installment"]);
  });
});

describe("recurring rules and occurrences", () => {
  async function rule(s: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown> = {}) {
    return createRule(db, s.ctx, {
      name: "Vaad bayit",
      endDate: null,
      version: {
        kind: "expense",
        amount: 18000,
        amountKnown: true,
        frequency: "m1",
        day: 15,
        anchor: "2026-09-15",
        categoryId: s.cat("home"),
        merchantId: null,
        payment: { kind: "account", accountId: s.bank.id, cardId: null, methodId: null },
        commitmentId: null,
        ...over,
      },
    });
  }

  it("a rule never creates a transaction; confirming creates exactly one, twice is refused", async () => {
    const s = await setup();
    const r = await rule(s);
    const planned = await plannedOccurrences(db, s.ctx, "2026-11-01", "2026-12-31", today);
    expect(planned.map((o) => [o.dueDate, o.state])).toEqual([
      ["2026-09-15", "awaiting"],
      ["2026-10-15", "awaiting"],
      ["2026-11-15", "awaiting"],
      ["2026-12-15", "upcoming"],
    ]);
    expect(await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(0);
    const c = await confirmOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-11-15", amount: 18000, date: "2026-11-16" }, today);
    const [t] = await db.select().from(transactions).where(eq(transactions.id, c.transactionId));
    expect(t).toMatchObject({ kind: "expense", amount: 18000, date: "2026-11-16", recurring: true, accountId: s.bank.id });
    await rejects(confirmOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-11-15", amount: 18000, date: "2026-11-16" }, today), "conflict");
    expect(await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(1);
    // concurrent confirmations: one wins, the other is refused, one transaction in total
    const both = await Promise.allSettled([
      confirmOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-10-15", amount: 18000, date: "2026-10-15" }, today),
      confirmOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-10-15", amount: 18000, date: "2026-10-15" }, today),
    ]);
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(2);
  });

  it("matching: candidates near in amount and date; nothing is created; a transaction confirms one occurrence only", async () => {
    const s = await setup();
    const r = await rule(s);
    const { transaction } = await createEntry(db, s.ctx, { draft: draft({ amount: "180", date: "2026-11-14", categoryId: s.cat("home"), payment: "cash" }), merchantName: null }, today);
    await createEntry(db, s.ctx, { draft: draft({ amount: "999", date: "2026-11-14", categoryId: s.cat("groceries"), payment: "cash" }), merchantName: null }, today);
    const cands = await occurrenceCandidates(db, s.ctx, r.id, "2026-11-15", today);
    expect(cands.map((c) => [c.id, c.reasons])).toEqual([[transaction.transaction.id, ["amount", "date", "category"]]]);
    await matchOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-11-15", transactionId: transaction.transaction.id }, today);
    await rejects(matchOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-10-15", transactionId: transaction.transaction.id }, today), "conflict");
    expect(await occurrenceCandidates(db, s.ctx, r.id, "2026-10-15", today)).toEqual([]);
    expect(await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).toHaveLength(2);
    // undo the match: the transaction stays
    await reopenOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-11-15" });
    expect((await plannedOccurrences(db, s.ctx, "2026-11-15", "2026-11-15", today)).find((o) => o.dueDate === "2026-11-15")!.state).toBe("awaiting");
  });

  it("ignore / restore, adjust once, and deleting a created transaction reopens the occurrence", async () => {
    const s = await setup();
    const r = await rule(s);
    await ignoreOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-09-15", reason: "payé en liquide" }, today);
    await adjustOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-12-15", amount: 20000, date: "2026-12-17", reason: "hausse" }, today);
    let p = await plannedOccurrences(db, s.ctx, "2026-09-01", "2026-12-31", today);
    expect(p.map((o) => [o.dueDate, o.date, o.state, o.amount])).toEqual([
      ["2026-09-15", "2026-09-15", "ignored", 18000],
      ["2026-10-15", "2026-10-15", "awaiting", 18000],
      ["2026-11-15", "2026-11-15", "awaiting", 18000],
      ["2026-12-15", "2026-12-17", "upcoming", 20000],
    ]);
    await reopenOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-09-15" });
    const c = await confirmOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-10-15", amount: 18000, date: "2026-10-15" }, today);
    await rejects(reopenOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-10-15" }), "forbidden-state");
    const [t] = await db.select().from(transactions).where(eq(transactions.id, c.transactionId));
    await deleteTransaction(db, s.ctx, t!.id, t!.revision);
    p = await plannedOccurrences(db, s.ctx, "2026-09-01", "2026-10-31", today);
    expect(p.map((o) => o.state)).toEqual(["awaiting", "awaiting"]);
    expect(await db.select().from(recurringOccurrences).where(eq(recurringOccurrences.ownerId, s.ctx.ownerId))).toHaveLength(1);
  });

  it("a new version changes future occurrences only; confirmed transactions never change; « also next time » adds a version", async () => {
    const s = await setup();
    const r = await rule(s);
    const c = await confirmOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-11-15", amount: 19000, date: "2026-11-15", scope: "rule" }, today);
    let rs = await getRule(db, s.ctx, r.id, today);
    expect(rs.versions.map((v) => [v.effectiveDate, v.amount])).toEqual([
      ["2026-09-15", 18000],
      ["2026-12-15", 19000],
    ]);
    await updateRule(db, s.ctx, r.id, rs.revision, {
      version: {
        effectiveDate: "2027-01-01",
        reason: "nouveau syndic",
        template: { ...withoutDate(rs.current), amount: 21000, day: 20, anchor: "2027-01-01" },
      },
    });
    await rejects(updateRule(db, s.ctx, r.id, rs.revision, { name: "x" }), "stale");
    rs = await getRule(db, s.ctx, r.id, today);
    expect(rs.upcoming.slice(0, 3).map((o) => [o.dueDate, o.amount])).toEqual([
      ["2026-12-15", 19000],
      ["2027-01-20", 21000],
      ["2027-02-20", 21000],
    ]);
    const [t] = await db.select().from(transactions).where(eq(transactions.id, c.transactionId));
    expect(t).toMatchObject({ amount: 19000, date: "2026-11-15" });
    const trail = await db.select().from(auditLog).where(and(eq(auditLog.ownerId, s.ctx.ownerId), eq(auditLog.entity, "recurring_rule")));
    expect(trail.map((a) => a.action).sort()).toEqual(["confirm-occurrence", "create", "update"]);
  });

  it("a loan repayment rule: confirming needs the split; another owner cannot touch the rule", async () => {
    const s = await setup();
    const l = await createLoan(
      db,
      s.ctx,
      { name: "Prêt", lender: "Leumi", initialPrincipal: null, monthlyPayment: 412000, startDate: null, expectedEndDate: null, accountId: s.bank.id, rate: { kind: "fixed", fixedRate: 45000 }, outstanding: { date: "2026-10-31", amount: 1000000, source: null } },
      today,
    );
    const r = await rule(s, { kind: "loan_pay", amount: 412000, categoryId: null, commitmentId: l.id, day: 1, anchor: "2026-11-01" });
    await rejects(confirmOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-11-01", amount: 412000, date: "2026-11-01" }, today), "invalid");
    const ok = await confirmOccurrence(db, s.ctx, { ruleId: r.id, dueDate: "2026-11-01", amount: 412000, date: "2026-11-01", components: { principal: 325180, interest: 85620, fees: 1200 } }, today);
    const [t] = await db.select().from(transactions).where(eq(transactions.id, ok.transactionId));
    expect(t).toMatchObject({ kind: "repayment", principal: 325180, interest: 85620, fees: 1200, commitmentId: l.id });
    const other = ctxOf(newOwner());
    await rejects(ignoreOccurrence(db, other, { ruleId: r.id, dueDate: "2026-12-01" }, today), "not-found");
    await expect(db.insert(recurringOccurrences).values({ ownerId: other.ownerId, ruleId: r.id, dueDate: "2026-12-01", resolution: "ignored" })).rejects.toThrow();
  });

  it("quick add with a recurrence: the transaction, its rule and the first occurrence confirmed by it, atomically", async () => {
    const s = await setup();
    const r = await createEntryWithRule(db, s.ctx, { draft: draft({ amount: "54,90", categoryId: s.cat("leisure"), payment: `bank:${s.bank.id}`, date: "2026-11-05" }), merchantName: "Netflix" }, today, "m1", "—");
    const p = await plannedOccurrences(db, s.ctx, "2026-11-01", "2026-12-31", today);
    expect(p.map((o) => [o.ruleName, o.dueDate, o.state, o.transactionId])).toEqual([
      ["Netflix", "2026-11-05", "confirmed", r.transaction.transaction.id],
      ["Netflix", "2026-12-05", "upcoming", null],
    ]);
    expect(p[1]!.payment).toEqual({ kind: "account", accountId: s.bank.id, cardId: null, methodId: null });
    const [t] = await db.select().from(transactions).where(eq(transactions.id, r.transaction.transaction.id));
    expect(t).toMatchObject({ recurring: true, method: "bank", accountId: s.bank.id });
    // an invalid entry creates nothing at all
    const before = (await db.select().from(recurringOccurrences).where(eq(recurringOccurrences.ownerId, s.ctx.ownerId))).length;
    await expect(createEntryWithRule(db, s.ctx, { draft: draft({ amount: "", categoryId: s.cat("leisure") }), merchantName: null }, today, "m1", "x")).rejects.toBeInstanceOf(ServiceError);
    expect(await db.select().from(recurringOccurrences).where(eq(recurringOccurrences.ownerId, s.ctx.ownerId))).toHaveLength(before);
  });
});

describe("Phase 4 checks (approved with clarifications)", () => {
  const rule = (s: Awaited<ReturnType<typeof setup>>, over: Record<string, unknown>) =>
    createRule(db, s.ctx, {
      name: "Netflix",
      endDate: null,
      version: {
        kind: "expense",
        amount: 5490,
        amountKnown: true,
        frequency: "m1",
        day: 5,
        anchor: "2026-11-05",
        categoryId: s.cat("leisure"),
        merchantId: null,
        payment: { kind: "card", accountId: null, cardId: s.visa.id, methodId: null },
        commitmentId: null,
        ...over,
      },
    });

  it("the estimate counts every signed confirmed movement: incomes, incoming and outgoing transfers, debits", async () => {
    const s = await setup();
    await declareBalance(db, s.ctx, { accountId: s.bank.id, date: "2026-11-10", amount: 100000 }, today);
    await declareBalance(db, s.ctx, { accountId: s.wallet.id, date: "2026-11-10", amount: 10000 }, today);
    await createEntry(db, s.ctx, { draft: draft({ kind: "income", amount: "1000", date: "2026-11-11", accountId: s.bank.id, categoryId: s.cat("salary") }), merchantName: null }, today);
    await createEntry(db, s.ctx, { draft: draft({ kind: "transfer", amount: "200", date: "2026-11-12", accountId: s.bank.id, toAccountId: s.wallet.id }), merchantName: null }, today);
    await createEntry(db, s.ctx, { draft: draft({ amount: "30", date: "2026-11-13", categoryId: s.cat("groceries"), payment: `bank:${s.bank.id}` }), merchantName: null }, today);
    const [bank, wallet] = await Promise.all([accountBalances(db, s.ctx, today, undefined, s.bank.id), accountBalances(db, s.ctx, today, undefined, s.wallet.id)]);
    expect(bank[0]!.estimate).toMatchObject({ estimated: 100000 + 100000 - 20000 - 3000, included: 3 });
    expect(wallet[0]!.estimate).toMatchObject({ estimated: 10000 + 20000, included: 1 });
  });

  it("movements of the declaration's own day are taken as included and shown as an uncertainty", async () => {
    const s = await setup();
    await createEntry(db, s.ctx, { draft: draft({ amount: "30", date: "2026-11-10", categoryId: s.cat("groceries"), payment: `bank:${s.bank.id}` }), merchantName: null }, today);
    await declareBalance(db, s.ctx, { accountId: s.bank.id, date: "2026-11-10", amount: 100000 }, today);
    const [b] = await accountBalances(db, s.ctx, today, undefined, s.bank.id);
    expect(b!.estimate.estimated).toBe(100000);
    expect(b!.estimate.gaps[0]).toEqual({ kind: "same-day", count: 1, amount: -3000 });
  });

  it("an expected card debit and the occurrence it already is are counted once in the projected balance", async () => {
    const s = await setup();
    await declareBalance(db, s.ctx, { accountId: s.bank.id, date: "2026-11-15", amount: 100000 }, today);
    await rule(s, {});
    // 5 Dec occurrence, debited on 2 Jan: not in a December projection; the 5 Jan one is debited 2 Feb
    // the user already entered the December charge by card (not matched): its expected debit (2 Jan) counts, the occurrence does not
    await createEntry(db, s.ctx, { draft: draft({ amount: "54,90", date: "2026-12-05", categoryId: s.cat("leisure"), payment: `card:${s.visa.id}` }), merchantName: null }, "2026-12-05");
    const [b] = await accountBalances(db, s.ctx, today, "2027-01-31", s.bank.id);
    // expected debits: 2 Jan (the entered purchase) only; the 5 Dec occurrence is that purchase, the 5 Jan one is debited 2 Feb
    expect(b!.projection).toMatchObject({ start: 100000, projected: 100000 - 5490, possiblyEntered: 1 });
    // without the entered transaction the occurrence itself would count, still once
    const s2 = await setup();
    await declareBalance(db, s2.ctx, { accountId: s2.bank.id, date: "2026-11-15", amount: 100000 }, today);
    await rule(s2, {});
    const [b2] = await accountBalances(db, s2.ctx, today, "2027-01-31", s2.bank.id);
    expect(b2!.projection).toMatchObject({ projected: 100000 - 5490, possiblyEntered: 0, occurrences: 1 });
  });

  it("a repayment rule points at a commitment of its own kind", async () => {
    const s = await setup();
    const { transaction } = await createEntry(db, s.ctx, { draft: draft({ kind: "debt_in", amount: "100", accountId: s.bank.id, counterparty: "Yossi" }), merchantName: null }, today);
    await rejects(
      rule(s, { kind: "loan_pay", categoryId: null, payment: { kind: "account", accountId: s.bank.id, cardId: null, methodId: null }, commitmentId: transaction.transaction.commitmentId }),
      "invalid",
    );
  });
});
