/**
 * Commitments (spec §12): bank loans with effective-dated rate terms and the
 * Prime history, personal debts and receivables, instalment purchases.
 *
 * Money movements (disbursements, repayments split into principal /
 * interest / fees, instalment settlements) are ordinary transactions
 * created through the quick-add service; this module reads them, keeps the
 * declared outstanding figures (lender statements, agreements with the
 * person) with the gap to the estimate and its reason, and the rate terms.
 * No amortisation schedule is computed (V1). Owner-scoped, audited.
 */
import "server-only";

import { and, asc, eq, inArray, isNotNull, isNull, lt, ne } from "drizzle-orm";
import { z } from "zod";

import { accounts, commitmentBalances, commitmentRateTerms, commitments, referenceRates, statementLines, transactionSettlements, transactions } from "@/db/fin";
import { postingsOf } from "@/domain/accounting";
import {
  type DeclaredOutstanding,
  type Outstanding,
  type PrincipalMovement,
  type RateTerms,
  type ReferenceRate,
  effectiveRate,
  installmentEvidence,
  installmentSchedule,
  monthlyInterestEstimate,
  outstandingAt,
  rateChangePreview,
  reconcile,
} from "@/domain/commitments";
import { type IsoDate, compareDates, isIsoDate, monthOf } from "@/domain/dates";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { type TransactionView, listTransactionViews, toOperation } from "./transactions";

export type CommitmentRow = typeof commitments.$inferSelect;

const date = z.string().refine(isIsoDate, "date");
const id = z.uuid();
const money = z.number().int().safe();

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}

async function owned(db: Executor, ctx: Ctx, cid: string): Promise<CommitmentRow> {
  const [c] = await db.select().from(commitments).where(and(eq(commitments.ownerId, ctx.ownerId), eq(commitments.id, cid)));
  if (!c) throw new ServiceError("not-found", "commitment");
  return c;
}

const notFuture = (d: IsoDate, today: IsoDate) => {
  if (compareDates(d, today) > 0) throw new ServiceError("invalid", "date");
};

// ───────────────────────────── reading ─────────────────────────────

/** Principal movements of each commitment, from its transactions' postings (debt, receivable, instalment debt). */
function movementsOf(views: readonly TransactionView[]): Map<string, PrincipalMovement[]> {
  const out = new Map<string, PrincipalMovement[]>();
  for (const v of views) {
    if (v.transaction.kind === "card_settlement") continue;
    for (const p of postingsOf(toOperation(v))) {
      if (!p.commitmentId || p.date === null) continue;
      if (p.measure !== "debt" && p.measure !== "receivable" && p.measure !== "installment_debt") continue;
      const list = out.get(p.commitmentId) ?? [];
      list.push({ date: p.date, amount: p.amount });
      out.set(p.commitmentId, list);
    }
  }
  return out;
}

export interface CommitmentData {
  commitment: CommitmentRow;
  terms: RateTerms[];
  balances: (typeof commitmentBalances.$inferSelect)[];
  transactions: TransactionView[];
  movements: PrincipalMovement[];
  /** Days of the bank debits of the loan's account still waiting for a decision (REAL-009): possibly its repayments. */
  pendingDebits: IsoDate[];
  /** Confirmed debits attached to the loan whose split is unknown (D-044), newest first. */
  unallocated: { lineId: string; date: IsoDate; amount: number }[];
  /** Instalment numbers (k of n) of the statement lines reconciled with an instalment purchase (REAL-012). */
  statementInstallments: { k: number | null; n: number | null }[];
}

/**
 * Statement debits of an account that are still « later » — a card bill apart, which is never a loan repayment.
 * A repayment whose principal / interest split is not known stays such a line (the model records no unsplit
 * repayment): the loan's recorded history is partial while one exists.
 */
export async function pendingAccountDebits(db: Executor, ctx: Ctx, accountIds: readonly string[]): Promise<{ accountId: string; date: IsoDate }[]> {
  if (!accountIds.length) return [];
  const rows = await db
    .select({ sourceKey: statementLines.sourceKey, date: statementLines.date })
    .from(statementLines)
    .where(
      and(
        eq(statementLines.ownerId, ctx.ownerId),
        eq(statementLines.state, "applied"),
        eq(statementLines.outcome, "later"),
        isNull(statementLines.commitmentId),
        lt(statementLines.amount, 0),
        ne(statementLines.kind, "card_bill"),
        inArray(
          statementLines.sourceKey,
          accountIds.map((a) => `acc:${a}`),
        ),
      ),
    );
  return rows.map((r) => ({ accountId: r.sourceKey.slice(4), date: r.date }));
}

async function loadAll(db: Executor, ctx: Ctx, only?: string): Promise<{ data: CommitmentData[]; refs: ReferenceRate[] }> {
  const where = only ? and(eq(commitments.ownerId, ctx.ownerId), eq(commitments.id, only)) : eq(commitments.ownerId, ctx.ownerId);
  const [rows, terms, bals, refs, txIds] = await Promise.all([
    db.select().from(commitments).where(where).orderBy(asc(commitments.createdAt)),
    db.select().from(commitmentRateTerms).where(eq(commitmentRateTerms.ownerId, ctx.ownerId)),
    db.select().from(commitmentBalances).where(eq(commitmentBalances.ownerId, ctx.ownerId)).orderBy(asc(commitmentBalances.date), asc(commitmentBalances.createdAt)),
    db.select().from(referenceRates).where(eq(referenceRates.ownerId, ctx.ownerId)),
    db
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(eq(transactions.ownerId, ctx.ownerId), only ? eq(transactions.commitmentId, only) : isNotNull(transactions.commitmentId))),
  ]);
  const views = await listTransactionViews(
    db,
    ctx,
    txIds.map((r) => r.id),
  );
  const moves = movementsOf(views);
  const debits = await pendingAccountDebits(db, ctx, [...new Set(rows.flatMap((c) => (c.type === "loan" && c.accountId ? [c.accountId] : [])))]);
  // D-044: confirmed debits attached to a loan, their split still unknown (pending statement lines)
  const attached = await db
    .select({ id: statementLines.id, commitmentId: statementLines.commitmentId, date: statementLines.date, amount: statementLines.amount })
    .from(statementLines)
    .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), eq(statementLines.outcome, "later"), isNotNull(statementLines.commitmentId)));
  const purchases = views.filter((v) => v.transaction.commitmentType === "installment" && v.transaction.kind === "expense").map((v) => v.transaction.id);
  const named = purchases.length
    ? await db
        .select({ transactionId: statementLines.transactionId, k: statementLines.installmentK, n: statementLines.installmentN })
        .from(statementLines)
        .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), inArray(statementLines.transactionId, purchases), isNotNull(statementLines.installmentN)))
    : [];
  return {
    refs: refs.map((r) => ({ reference: r.reference, effectiveDate: r.effectiveDate, rate: r.rate })),
    data: rows.map((c) => ({
      commitment: c,
      terms: terms
        .filter((t) => t.commitmentId === c.id)
        .map((t) => ({ effectiveDate: t.effectiveDate, kind: t.kind, fixedRate: t.fixedRate, margin: t.margin, reference: t.reference })),
      balances: bals.filter((b) => b.commitmentId === c.id),
      transactions: views.filter((v) => v.transaction.commitmentId === c.id).sort((a, b) => compareDates(b.transaction.date, a.transaction.date)),
      movements: moves.get(c.id) ?? [],
      pendingDebits:
        c.type === "loan" && c.accountId
          ? debits
              .filter((x) => x.accountId === c.accountId && (!c.startDate || compareDates(x.date, c.startDate) >= 0))
              .map((x) => x.date)
              .sort(compareDates)
          : [],
      unallocated: attached
        .filter((l) => l.commitmentId === c.id)
        .map((l) => ({ lineId: l.id, date: l.date, amount: -l.amount }))
        .sort((a, b) => compareDates(b.date, a.date) || a.lineId.localeCompare(b.lineId)),
      statementInstallments: named.filter((l) => views.some((v) => v.transaction.id === l.transactionId && v.transaction.commitmentId === c.id)).map((l) => ({ k: l.k, n: l.n })),
    })),
  };
}

const declaredOf = (d: CommitmentData): DeclaredOutstanding[] =>
  d.balances.map((b) => ({ id: b.id, date: b.date, amount: b.amount, supersededBy: b.supersededById }));

export function outstandingOf(d: CommitmentData, at: IsoDate): Outstanding {
  if (d.commitment.type === "installment") {
    // the purchase's settlements: what is not confirmed yet is still owed
    const purchase = d.transactions.find((v) => v.transaction.kind === "expense");
    if (!purchase) return { amount: null, basis: "unknown", from: null, after: 0 };
    const s = installmentSchedule(
      purchase.settlements.map((x) => ({ id: x.id, date: x.date, amount: x.amount, status: x.status })),
      at,
    );
    return { amount: Math.max(0, s.outstanding - (purchase.transaction.cancelledInstallments ?? 0)), basis: "movements", from: null, after: s.count };
  }
  return outstandingAt(declaredOf(d), d.movements, at, d.unallocated);
}

/** The outstanding of a debt / receivable at a date (quick add checks repayments against it). */
export async function commitmentOutstanding(db: Executor, ctx: Ctx, cid: string, at: IsoDate): Promise<number | null> {
  const { data } = await loadAll(db, ctx, cid);
  const d = data[0];
  if (!d) throw new ServiceError("not-found", "commitment");
  return outstandingOf(d, at).amount;
}

export interface Repayment {
  transactionId: string;
  date: IsoDate;
  total: number;
  principal: number;
  interest: number;
  fees: number;
}

export interface CommitmentSummary {
  id: string;
  type: CommitmentRow["type"];
  name: string;
  counterparty: string | null;
  startDate: IsoDate | null;
  expectedEndDate: IsoDate | null;
  initialPrincipal: number | null;
  monthlyPayment: number | null;
  paymentDay: number | null;
  accountId: string | null;
  plan: string | null;
  archived: boolean;
  /** When it was archived (ISO): it still counts in the months up to then (D-025). */
  archivedAt: string | null;
  closed: boolean;
  revision: number;
  outstanding: Outstanding;
  /** Latest active declaration (statement / confirmation), for freshness. */
  lastDeclared: { date: IsoDate; amount: number; kind: string; source: string | null } | null;
  rate: ReturnType<typeof effectiveRate> | null;
  terms: (RateTerms & { current: boolean })[];
  nextInterestEstimate: number | null;
  balances: { id: string; date: IsoDate; amount: number; kind: string; estimate: number | null; gap: number | null; reason: string | null; source: string | null; superseded: boolean; createdAt: string }[];
  repayments: Repayment[];
  /** Movements of a debt / receivable / instalment purchase (newest first). */
  movements: { transactionId: string; date: IsoDate; kind: string; amount: number; principal: number | null }[];
  installments: ReturnType<typeof installmentSchedule> | null;
  purchase: { transactionId: string; date: IsoDate; amount: number; categoryId: string | null; feesTransactionId: string | null } | null;
  /** An instalment purchase: the plan as the statements name it, when they do (REAL-012). */
  installmentPlan: ReturnType<typeof installmentEvidence>;
  /** A loan: bank debits of its account awaiting a decision — its repayment history is partial while there are some. */
  pendingDebits: { count: number; accountId: string; from: IsoDate; to: IsoDate } | null;
  /** A loan: confirmed debits attached to it whose split is unknown, newest first — each is completed on its own line (D-044). */
  unallocated: { lineId: string; date: IsoDate; amount: number }[];
}

function summarize(d: CommitmentData, refs: readonly ReferenceRate[], today: IsoDate): CommitmentSummary {
  const c = d.commitment;
  const out = outstandingOf(d, today);
  const active = d.balances.filter((b) => !b.supersededById);
  const last = active.length ? active[active.length - 1]! : null;
  const rate = c.type === "loan" ? effectiveRate(d.terms, refs, today) : null;
  const termsSorted = [...d.terms].sort((a, b) => compareDates(a.effectiveDate, b.effectiveDate));
  const currentFrom = rate?.termsFrom ?? null;
  const purchase = c.type === "installment" ? (d.transactions.find((v) => v.transaction.kind === "expense") ?? null) : null;
  return {
    id: c.id,
    type: c.type,
    name: c.name,
    counterparty: c.counterparty,
    startDate: c.startDate,
    expectedEndDate: c.expectedEndDate,
    initialPrincipal: c.initialPrincipal,
    monthlyPayment: c.monthlyPayment,
    paymentDay: c.paymentDay,
    accountId: c.accountId,
    plan: c.plan,
    archived: !!c.archivedAt,
    archivedAt: c.archivedAt?.toISOString() ?? null,
    closed: c.closed,
    revision: c.revision,
    outstanding: out,
    lastDeclared: last ? { date: last.date, amount: last.amount, kind: last.kind, source: last.source } : null,
    rate,
    terms: termsSorted.map((t) => ({ ...t, current: t.effectiveDate === currentFrom })),
    nextInterestEstimate: out.amount !== null && rate ? monthlyInterestEstimate(out.amount, rate.rate) : null,
    balances: [...d.balances]
      .reverse()
      .map((b) => ({
        id: b.id,
        date: b.date,
        amount: b.amount,
        kind: b.kind,
        estimate: b.estimate,
        gap: b.gap,
        reason: b.reason,
        source: b.source,
        superseded: !!b.supersededById,
        createdAt: b.createdAt.toISOString(),
      })),
    repayments: d.transactions
      .filter((v) => v.transaction.kind === "repayment")
      .map((v) => ({
        transactionId: v.transaction.id,
        date: v.transaction.date,
        total: v.transaction.amount,
        principal: v.transaction.principal ?? 0,
        interest: v.transaction.interest ?? 0,
        fees: v.transaction.fees ?? 0,
      })),
    movements: d.transactions.map((v) => ({
      transactionId: v.transaction.id,
      date: v.transaction.date,
      kind: v.transaction.kind,
      amount: v.transaction.amount,
      principal: v.transaction.principal,
    })),
    installments: purchase
      ? installmentSchedule(
          purchase.settlements.map((x) => ({ id: x.id, date: x.date, amount: x.amount, status: x.status })),
          today,
        )
      : null,
    purchase: purchase
      ? {
          transactionId: purchase.transaction.id,
          date: purchase.transaction.date,
          amount: purchase.transaction.amount,
          categoryId: purchase.allocations[0]?.categoryId ?? null,
          feesTransactionId: d.transactions.find((v) => v.transaction.id !== purchase.transaction.id && v.transaction.kind === "expense")?.transaction.id ?? null,
        }
      : null,
    installmentPlan: purchase ? installmentEvidence(d.statementInstallments, purchase.settlements.length) : null,
    pendingDebits: d.pendingDebits.length && c.accountId ? { count: d.pendingDebits.length, accountId: c.accountId, from: d.pendingDebits[0]!, to: d.pendingDebits.at(-1)! } : null,
    unallocated: d.unallocated,
  };
}

export async function listCommitments(db: Executor, ctx: Ctx, today: IsoDate): Promise<{ commitments: CommitmentSummary[]; references: ReferenceRate[] }> {
  const { data, refs } = await loadAll(db, ctx);
  return { commitments: data.map((d) => summarize(d, refs, today)), references: [...refs].sort((a, b) => compareDates(b.effectiveDate, a.effectiveDate)) };
}

export async function getCommitment(db: Executor, ctx: Ctx, cid: string, today: IsoDate): Promise<{ commitment: CommitmentSummary; references: ReferenceRate[] }> {
  const { data, refs } = await loadAll(db, ctx, cid);
  const d = data[0];
  if (!d) throw new ServiceError("not-found", "commitment");
  return { commitment: summarize(d, refs, today), references: [...refs].sort((a, b) => compareDates(b.effectiveDate, a.effectiveDate)) };
}

// ───────────────────────────── loans ─────────────────────────────

const rateTermsInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("fixed"), fixedRate: z.number().int().min(0).max(1_000_000) }).strict(),
  z.object({ kind: z.literal("variable"), margin: z.number().int().min(-1_000_000).max(1_000_000), reference: z.literal("prime") }).strict(),
]);

const loanFields = {
  name: z.string().trim().min(1).max(80),
  lender: z.string().trim().min(1).max(80),
  initialPrincipal: money.positive().nullable(),
  monthlyPayment: money.positive().nullable(),
  /** Day of the month the payment is debited (1–31, clamped to short months). */
  paymentDay: z.int().min(1).max(31).nullable().default(null),
  startDate: date.nullable(),
  expectedEndDate: date.nullable(),
  accountId: id.nullable(),
};

export const loanInput = z
  .object({
    ...loanFields,
    rate: rateTermsInput,
    /** The outstanding of reference when the loan is added (the lender's figure). */
    outstanding: z.object({ date, amount: money.nonnegative(), source: z.string().trim().max(120).nullable() }).strict(),
  })
  .strict();

async function checkAccount(db: Executor, ctx: Ctx, accountId: string | null) {
  if (!accountId) return;
  const [a] = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.ownerId, ctx.ownerId), eq(accounts.id, accountId)));
  if (!a) throw new ServiceError("invalid-reference", "account");
}

function termsValues(r: z.infer<typeof rateTermsInput>) {
  return r.kind === "fixed"
    ? { kind: "fixed" as const, fixedRate: r.fixedRate, margin: null, reference: null }
    : { kind: "variable" as const, fixedRate: null, margin: r.margin, reference: r.reference };
}

export async function createLoan(db: FinDb, ctx: Ctx, raw: z.input<typeof loanInput>, today: IsoDate): Promise<CommitmentRow> {
  const input = parse(loanInput, raw);
  notFuture(input.outstanding.date, today);
  if (input.startDate && input.expectedEndDate && compareDates(input.expectedEndDate, input.startDate) < 0) throw new ServiceError("invalid", "expectedEndDate");
  return inTransaction(db, async (tx) => {
    await checkAccount(tx, ctx, input.accountId);
    const [row] = await tx
      .insert(commitments)
      .values({
        ownerId: ctx.ownerId,
        type: "loan",
        name: input.name,
        counterparty: input.lender,
        initialPrincipal: input.initialPrincipal,
        monthlyPayment: input.monthlyPayment,
        paymentDay: input.paymentDay,
        startDate: input.startDate,
        expectedEndDate: input.expectedEndDate,
        accountId: input.accountId,
      })
      .returning();
    const effective = input.startDate ?? input.outstanding.date;
    await tx.insert(commitmentRateTerms).values({ ownerId: ctx.ownerId, commitmentId: row!.id, effectiveDate: effective, ...termsValues(input.rate) });
    await tx.insert(commitmentBalances).values({
      ownerId: ctx.ownerId,
      commitmentId: row!.id,
      date: input.outstanding.date,
      amount: input.outstanding.amount,
      kind: "declared",
      source: input.outstanding.source,
    });
    await audit(tx, ctx, { entity: "commitment", entityId: row!.id, action: "create", after: { ...row, rate: input.rate, outstanding: input.outstanding } });
    return row!;
  });
}

export const commitmentUpdate = z
  .object({
    name: loanFields.name.optional(),
    counterparty: z.string().trim().min(1).max(80).optional(),
    initialPrincipal: loanFields.initialPrincipal.optional(),
    monthlyPayment: loanFields.monthlyPayment.optional(),
    paymentDay: z.int().min(1).max(31).nullable().optional(),
    startDate: loanFields.startDate.optional(),
    expectedEndDate: loanFields.expectedEndDate.optional(),
    accountId: loanFields.accountId.optional(),
    plan: z.string().trim().max(200).nullable().optional(),
  })
  .strict();

/** Edits the commitment's description; recorded repayments never change. Stale revisions are refused. */
export async function updateCommitment(db: FinDb, ctx: Ctx, cid: string, expectedRevision: number, raw: z.input<typeof commitmentUpdate>): Promise<CommitmentRow> {
  const input = parse(commitmentUpdate, raw);
  return inTransaction(db, async (tx) => {
    const before = await owned(tx, ctx, cid);
    if (before.revision !== expectedRevision) throw new ServiceError("stale", "commitment");
    if (input.accountId !== undefined) await checkAccount(tx, ctx, input.accountId);
    const start = input.startDate !== undefined ? input.startDate : before.startDate;
    const end = input.expectedEndDate !== undefined ? input.expectedEndDate : before.expectedEndDate;
    if (start && end && compareDates(end, start) < 0) throw new ServiceError("invalid", "expectedEndDate");
    const [after] = await tx
      .update(commitments)
      .set({ ...input, plan: input.plan === "" ? null : input.plan })
      .where(and(eq(commitments.ownerId, ctx.ownerId), eq(commitments.id, cid)))
      .returning();
    await audit(tx, ctx, { entity: "commitment", entityId: cid, action: "update", before, after });
    return after!;
  });
}

export async function setCommitmentArchived(db: FinDb, ctx: Ctx, cid: string, archived: boolean): Promise<CommitmentRow> {
  return inTransaction(db, async (tx) => {
    const before = await owned(tx, ctx, cid);
    const [after] = await tx
      .update(commitments)
      .set({ archivedAt: archived ? new Date() : null })
      .where(and(eq(commitments.ownerId, ctx.ownerId), eq(commitments.id, cid)))
      .returning();
    await audit(tx, ctx, { entity: "commitment", entityId: cid, action: archived ? "archive" : "unarchive", before, after });
    return after!;
  });
}

export const rateTermsChange = z.object({ effectiveDate: date, terms: rateTermsInput, reason: z.string().trim().min(1).max(300).nullable() }).strict();

/** New rate terms from a date (a renegotiation, a switch fixed ↔ variable). Earlier repayments keep their recorded split. */
export async function setRateTerms(db: FinDb, ctx: Ctx, cid: string, raw: z.input<typeof rateTermsChange>) {
  const input = parse(rateTermsChange, raw);
  return inTransaction(db, async (tx) => {
    const c = await owned(tx, ctx, cid);
    if (c.type !== "loan") throw new ServiceError("forbidden-state", "rate terms are for loans");
    const [before] = await tx
      .select()
      .from(commitmentRateTerms)
      .where(and(eq(commitmentRateTerms.ownerId, ctx.ownerId), eq(commitmentRateTerms.commitmentId, cid), eq(commitmentRateTerms.effectiveDate, input.effectiveDate)));
    const values = { ...termsValues(input.terms), reason: input.reason };
    const [row] = before
      ? await tx.update(commitmentRateTerms).set(values).where(eq(commitmentRateTerms.id, before.id)).returning()
      : await tx.insert(commitmentRateTerms).values({ ownerId: ctx.ownerId, commitmentId: cid, effectiveDate: input.effectiveDate, ...values }).returning();
    await audit(tx, ctx, { entity: "commitment", entityId: cid, action: "rate-terms", before: before ?? null, after: row, months: [monthOf(input.effectiveDate)] });
    return row!;
  });
}

export const referenceRateInput = z
  .object({ reference: z.literal("prime"), effectiveDate: date, rate: z.number().int().min(-1_000_000).max(1_000_000), note: z.string().trim().min(1).max(200).nullable() })
  .strict();

/** What a new Prime value would change: each variable loan's effective rate, before → after. */
export async function previewReferenceRate(db: Executor, ctx: Ctx, raw: z.input<typeof referenceRateInput>) {
  const input = parse(referenceRateInput, raw);
  const { data, refs } = await loadAll(db, ctx);
  const loans = data.filter((d) => d.commitment.type === "loan" && !d.commitment.archivedAt).map((d) => ({ id: d.commitment.id, terms: d.terms }));
  return rateChangePreview(loans, refs, { reference: input.reference, effectiveDate: input.effectiveDate, rate: input.rate }).map((p) => ({
    ...p,
    name: data.find((d) => d.commitment.id === p.id)!.commitment.name,
  }));
}

/** Records a reference value the user read (Bank of Israel); never fetched, never applied without this confirmation. */
export async function addReferenceRate(db: FinDb, ctx: Ctx, raw: z.input<typeof referenceRateInput>) {
  const input = parse(referenceRateInput, raw);
  return inTransaction(db, async (tx) => {
    const [row] = await tx.insert(referenceRates).values({ ownerId: ctx.ownerId, ...input }).returning();
    await audit(tx, ctx, { entity: "reference_rate", entityId: row!.id, action: "create", after: row, months: [monthOf(input.effectiveDate)] });
    return row!;
  });
}

export async function deleteReferenceRate(db: FinDb, ctx: Ctx, rid: string) {
  return inTransaction(db, async (tx) => {
    const [before] = await tx.delete(referenceRates).where(and(eq(referenceRates.ownerId, ctx.ownerId), eq(referenceRates.id, rid))).returning();
    if (!before) throw new ServiceError("not-found", "reference rate");
    await audit(tx, ctx, { entity: "reference_rate", entityId: rid, action: "delete", before, months: [monthOf(before.effectiveDate)] });
  });
}

// ─────────────────────── declared outstanding ───────────────────────

export const declaredBalanceInput = z
  .object({
    date,
    amount: money.nonnegative(),
    /** statement = a lender's figure (loan); confirmation = agreed with the person (debt / receivable). */
    kind: z.enum(["statement", "confirmation"]),
    reason: z.string().trim().max(300).default(""),
    source: z.string().trim().max(120).nullable().default(null),
  })
  .strict();

/**
 * Records the outstanding as declared at a date, with the estimate at that
 * date and the gap (a gap needs a reason). Estimates restart from it; no
 * repayment or expense is ever invented to explain a gap.
 */
export async function recordCommitmentBalance(db: FinDb, ctx: Ctx, cid: string, raw: z.input<typeof declaredBalanceInput>, today: IsoDate) {
  const input = parse(declaredBalanceInput, raw);
  notFuture(input.date, today);
  return inTransaction(db, async (tx) => {
    const { data } = await loadAll(tx, ctx, cid);
    const d = data[0];
    if (!d) throw new ServiceError("not-found", "commitment");
    if (d.commitment.type === "installment") throw new ServiceError("forbidden-state", "an instalment plan follows its settlements");
    const estimate = outstandingOf(d, input.date).amount;
    const r = reconcile(estimate, input.amount, input.reason);
    if (!r.ok) throw new ServiceError("invalid", "reason");
    const [row] = await tx
      .insert(commitmentBalances)
      .values({
        ownerId: ctx.ownerId,
        commitmentId: cid,
        date: input.date,
        amount: input.amount,
        kind: input.kind,
        estimate,
        gap: r.gap,
        reason: input.reason || null,
        source: input.source,
      })
      .returning();
    await audit(tx, ctx, { entity: "commitment", entityId: cid, action: "declare-outstanding", after: row, months: [monthOf(input.date)] });
    return row!;
  });
}

// ─────────────────────── instalment settlements ───────────────────────

/** Marks an expected instalment / deferred debit as actually debited (before statements are imported). */
export async function confirmSettlement(db: FinDb, ctx: Ctx, settlementId: string, today: IsoDate) {
  return inTransaction(db, async (tx) => {
    const [s] = await tx
      .select()
      .from(transactionSettlements)
      .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), eq(transactionSettlements.id, settlementId)))
      .for("update");
    if (!s) throw new ServiceError("not-found", "settlement");
    if (s.status === "confirmed") throw new ServiceError("conflict", "already confirmed");
    if (!s.date || compareDates(s.date, today) > 0) throw new ServiceError("forbidden-state", "not due yet");
    const [after] = await tx.update(transactionSettlements).set({ status: "confirmed" }).where(eq(transactionSettlements.id, s.id)).returning();
    await audit(tx, ctx, { entity: "transaction", entityId: s.transactionId, action: "confirm-settlement", before: s, after, months: [monthOf(s.date)] });
    return after!;
  });
}

/** Loans (with their account) for the quick-add selects. */
export async function commitmentChoices(db: Executor, ctx: Ctx) {
  const rows = await db
    .select({ id: commitments.id, type: commitments.type, name: commitments.name, counterparty: commitments.counterparty, accountId: commitments.accountId, archivedAt: commitments.archivedAt })
    .from(commitments)
    .where(and(eq(commitments.ownerId, ctx.ownerId), inArray(commitments.type, ["loan", "debt", "receivable"])))
    .orderBy(asc(commitments.name));
  return rows.filter((r) => !r.archivedAt);
}
