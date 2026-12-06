/**
 * Transaction service: the only write path for financial operations.
 * Every read and write is scoped to `ctx.ownerId`.
 */
import "server-only";

import { and, asc, between, eq, inArray, or } from "drizzle-orm";

import {
  commitments,
  statementLines,
  transactionAllocations,
  transactionLinks,
  transactionSettlements,
  transactions,
} from "@/db/fin";
import { type Operation, type Posting, postingsOf, validateOperation } from "@/domain/accounting";
import { type IsoDate, compareDates, monthOf } from "@/domain/dates";

import { type Ctx, type Executor, type FinDb, type FinTx, ServiceError, audit, inTransaction } from "./core";
import { type TransactionInput, type ValidTransactionInput, transactionInput } from "./validate";

export type TransactionRow = typeof transactions.$inferSelect;
export type AllocationRow = typeof transactionAllocations.$inferSelect;
export type SettlementRow = typeof transactionSettlements.$inferSelect;
export type LinkRow = typeof transactionLinks.$inferSelect;

export interface TransactionView {
  transaction: TransactionRow;
  allocations: AllocationRow[];
  settlements: SettlementRow[];
  /** Links where this transaction is either side. */
  links: LinkRow[];
}

/** The domain operation of a stored transaction (for postings / KPIs). */
export function toOperation(v: TransactionView): Operation {
  const t = v.transaction;
  const original = v.links.find((l) => l.fromId === t.id && (l.type === "refund_of" || l.type === "reimbursement_of"));
  return {
    id: t.id,
    kind: t.kind,
    amount: t.amount,
    date: t.date,
    funding: t.funding,
    status: t.status,
    allocations: v.allocations.map((a) => ({ categoryId: a.categoryId, amount: a.amount })),
    settlements: v.settlements.map((s) => ({
      date: s.date,
      amount: s.amount,
      status: s.status,
      accountId: s.accountId,
      ...(s.viaCardBillId ? { viaCardBill: s.viaCardBillId } : {}),
    })),
    scheduleComplete: t.scheduleComplete,
    ...(t.cancelledInstallments !== null ? { cancelledInstallments: t.cancelledInstallments } : {}),
    ...(t.cancelsInstallments ? { cancelsInstallments: true } : {}),
    ...(t.accountId ? { accountId: t.accountId } : {}),
    ...(t.counterAccountId ? { counterAccountId: t.counterAccountId } : {}),
    ...(t.cardId ? { cardId: t.cardId } : {}),
    ...(t.commitmentId ? { commitmentId: t.commitmentId } : {}),
    ...(original ? { linkedTo: original.toId } : {}),
    ...(t.principal !== null && t.interest !== null && t.fees !== null
      ? { components: { principal: t.principal, interest: t.interest, fees: t.fees } }
      : {}),
    ...(t.direction ? { direction: t.direction } : {}),
  };
}

function operationOf(id: string, i: ValidTransactionInput): Operation {
  return {
    id,
    kind: i.kind,
    amount: i.amount,
    date: i.date,
    funding: i.funding,
    status: i.status,
    allocations: i.allocations.map((a) => ({ categoryId: a.categoryId, amount: a.amount })),
    settlements: i.settlements.map((s) => ({
      date: s.date,
      amount: s.amount,
      status: s.status,
      accountId: s.accountId,
      ...(s.viaCardBillId ? { viaCardBill: s.viaCardBillId } : {}),
    })),
    scheduleComplete: i.scheduleComplete,
    ...(i.cancelledInstallments !== null ? { cancelledInstallments: i.cancelledInstallments } : {}),
    ...(i.cancelsInstallments ? { cancelsInstallments: true } : {}),
    ...(i.accountId ? { accountId: i.accountId } : {}),
    ...(i.counterAccountId ? { counterAccountId: i.counterAccountId } : {}),
    ...(i.cardId ? { cardId: i.cardId } : {}),
    ...(i.commitmentId ? { commitmentId: i.commitmentId } : {}),
    ...(i.linkedTo ? { linkedTo: i.linkedTo } : {}),
    ...(i.components ? { components: i.components } : {}),
    ...(i.direction ? { direction: i.direction } : {}),
  };
}

/** Months whose figures an operation touches (recognition and settlement dates). */
function monthsOf(t: { date: string }, settlements: { date: string | null }[]): string[] {
  return [monthOf(t.date), ...settlements.flatMap((s) => (s.date ? [monthOf(s.date)] : []))];
}

export async function getTransaction(db: Executor, ctx: Ctx, id: string): Promise<TransactionView> {
  const [transaction] = await db
    .select()
    .from(transactions)
    .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, id)));
  if (!transaction) throw new ServiceError("not-found", "transaction");
  const [allocations, settlements, links] = await Promise.all([
    db
      .select()
      .from(transactionAllocations)
      .where(and(eq(transactionAllocations.ownerId, ctx.ownerId), eq(transactionAllocations.transactionId, id)))
      .orderBy(asc(transactionAllocations.position)),
    db
      .select()
      .from(transactionSettlements)
      .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), eq(transactionSettlements.transactionId, id)))
      .orderBy(asc(transactionSettlements.date)),
    db
      .select()
      .from(transactionLinks)
      .where(and(eq(transactionLinks.ownerId, ctx.ownerId), or(eq(transactionLinks.fromId, id), eq(transactionLinks.toId, id)))),
  ]);
  return { transaction, allocations, settlements, links };
}

/** Creates a financial operation with its allocations, settlements and link, atomically and audited. */
export async function createTransaction(db: FinDb, ctx: Ctx, raw: TransactionInput): Promise<TransactionView> {
  return inTransaction(db, (tx) => insertTransaction(tx, ctx, raw));
}

/**
 * Creates a transaction inside the caller's database transaction (quick add
 * creates its commitment and fees expense in the same one). Validates the
 * input and the accounting rules, writes the children and the audit record.
 */
export async function insertTransaction(tx: Executor, ctx: Ctx, raw: TransactionInput): Promise<TransactionView> {
  const parsed = transactionInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError("invalid", parsed.error.issues[0]?.path.join(".") ?? "input");
  const input = parsed.data;
  validateOperationInput(input);
  {
    let commitmentType: string | null = null;
    if (input.commitmentId) {
      const [c] = await tx
        .select({ type: commitments.type })
        .from(commitments)
        .where(and(eq(commitments.ownerId, ctx.ownerId), eq(commitments.id, input.commitmentId)));
      if (!c) throw new ServiceError("invalid-reference", "commitment");
      commitmentType = c.type;
    }
    let original: { id: string; kind: string } | null = null;
    if (input.linkedTo) {
      if (input.kind !== "refund" && input.kind !== "reimbursement") {
        throw new ServiceError("invalid", "only a refund or a reimbursement links to an original purchase");
      }
      const [o] = await tx
        .select({ id: transactions.id, kind: transactions.kind })
        .from(transactions)
        .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, input.linkedTo)));
      if (!o) throw new ServiceError("invalid-reference", "original");
      original = o;
    }

    const [row] = await tx
      .insert(transactions)
      .values({ ownerId: ctx.ownerId, ...columnsOf(input, commitmentType), receiptId: input.receiptId, receiptKind: input.receiptKind })
      .returning({ id: transactions.id });
    const id = row!.id;

    if (input.allocations.length > 0) {
      await tx.insert(transactionAllocations).values(
        input.allocations.map((a, position) => ({
          ownerId: ctx.ownerId,
          transactionId: id,
          categoryId: a.categoryId,
          amount: a.amount,
          position,
          label: a.label ?? null,
        })),
      );
    }
    if (input.settlements.length > 0) {
      await tx.insert(transactionSettlements).values(
        input.settlements.map((s) => ({
          ownerId: ctx.ownerId,
          transactionId: id,
          date: s.date,
          amount: s.amount,
          status: s.status,
          accountId: s.accountId,
          viaCardBillId: s.viaCardBillId ?? null,
          viaCardBillKind: s.viaCardBillId ? "card_settlement" : null,
        })),
      );
    }
    if (original) {
      await tx.insert(transactionLinks).values({
        ownerId: ctx.ownerId,
        fromId: id,
        fromKind: input.kind,
        toId: original.id,
        toKind: original.kind,
        type: input.kind === "refund" ? "refund_of" : "reimbursement_of",
      });
    }

    const view = await getTransaction(tx, ctx, id);
    await audit(tx, ctx, {
      entity: "transaction",
      entityId: id,
      action: "create",
      after: view,
      months: monthsOf(input, input.settlements),
    });
    return view;
  }
}

/** The transaction row's own columns for a validated input (create and update share it). */
function columnsOf(input: ValidTransactionInput, commitmentType: string | null) {
  if (input.cashRounding !== 0 && (input.kind !== "expense" || input.method !== "cash")) {
    throw new ServiceError("invalid", "cashRounding");
  }
  if ((input.litersMilli === null) !== (input.pricePerLiter === null)) throw new ServiceError("invalid", "liters");
  return {
    kind: input.kind,
    date: input.date,
    amount: input.amount,
    funding: input.funding,
    status: input.status,
    method: input.method,
    merchantId: input.merchantId,
    storeId: input.storeId,
    accountId: input.accountId,
    counterAccountId: input.counterAccountId,
    cardId: input.cardId,
    paymentMethodId: input.paymentMethodId,
    commitmentId: input.commitmentId,
    commitmentType,
    principal: input.components?.principal ?? null,
    interest: input.components?.interest ?? null,
    fees: input.components?.fees ?? null,
    direction: input.direction,
    scheduleComplete: input.scheduleComplete,
    cancelledInstallments: input.cancelledInstallments,
    cancelsInstallments: input.cancelsInstallments,
    fixedVariable: input.fixedVariable,
    recurring: input.recurring,
    note: input.note,
    counterparty: input.counterparty,
    envelopeId: input.envelopeId,
    cashRounding: input.cashRounding,
    litersMilli: input.litersMilli,
    pricePerLiter: input.pricePerLiter,
  };
}

function validateOperationInput(input: ValidTransactionInput) {
  try {
    validateOperation(operationOf("new", input));
  } catch (e) {
    throw new ServiceError("invalid", (e as Error).message);
  }
}

/**
 * Locks the owner's transaction row for the rest of the database transaction
 * and checks its revision atomically: a concurrent writer either waits for
 * this lock or has already committed, in which case the re-read revision no
 * longer matches and the caller gets `stale`.
 */
async function lockTransaction(
  tx: FinTx,
  ctx: Ctx,
  id: string,
  mode: "update" | "no key update",
  expectedRevision: number | undefined,
): Promise<void> {
  const [row] = await tx
    .select({ revision: transactions.revision })
    .from(transactions)
    .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, id)))
    .for(mode);
  if (!row) throw new ServiceError("not-found", "transaction");
  if (expectedRevision !== undefined && row.revision !== expectedRevision) {
    throw new ServiceError("stale", "transaction changed since it was read");
  }
}

/**
 * Deletes a transaction (allocations and settlements go with it). Refused by
 * the database when it would leave a refund, a card reconciliation or an
 * instalment commitment inconsistent. `expectedRevision` guards against
 * deleting a record that changed since it was read.
 */
/** Settlements (among `ids`) reconciled with an applied statement line. */
export async function reconciledSettlementIds(db: Executor, ctx: Ctx, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db
    .select({ id: statementLines.settlementId })
    .from(statementLines)
    .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), inArray(statementLines.settlementId, [...ids])));
  return new Set(rows.flatMap((r) => (r.id ? [r.id] : [])));
}

/** The transaction is linked to an applied statement line. */
export async function isReconciled(db: Executor, ctx: Ctx, id: string): Promise<boolean> {
  const [r] = await db
    .select({ id: statementLines.id })
    .from(statementLines)
    .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), eq(statementLines.transactionId, id)))
    .limit(1);
  return !!r;
}

export async function deleteTransaction(
  db: FinDb,
  ctx: Ctx,
  id: string,
  expectedRevision?: number,
): Promise<void> {
  await inTransaction(db, async (tx) => {
    await lockTransaction(tx, ctx, id, "update", expectedRevision);
    const before = await getTransaction(tx, ctx, id);
    // a receipt's transaction is deleted from the receipt, where the choice is explicit (spec §17.6)
    if (before.transaction.receiptId) throw new ServiceError("forbidden-state", "receipt-linked");
    // a transaction reconciled with a statement line is unreconciled first (explicitly), never deleted under it
    if (await isReconciled(tx, ctx, id)) throw new ServiceError("forbidden-state", "reconciled");
    await tx.delete(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, id)));
    await audit(tx, ctx, {
      entity: "transaction",
      entityId: id,
      action: "delete",
      before,
      months: monthsOf(before.transaction, before.settlements),
    });
  });
}

const sameBillSettlement = (a: SettlementRow, b: ValidTransactionInput["settlements"][number]) =>
  b.viaCardBillId === a.viaCardBillId && b.date === a.date && b.amount === a.amount && b.status === a.status;

/**
 * Replaces a transaction's fields, allocations, settlements and original
 * link, atomically, if it is still at `expectedRevision` (else `stale`).
 *
 * Settlements paid through a card bill belong to the reconciliation workflow:
 * an update must carry them unchanged, and cannot add new ones
 * (`forbidden-state`). A linked transaction cannot change kind.
 */
export async function updateTransaction(
  db: FinDb,
  ctx: Ctx,
  id: string,
  expectedRevision: number,
  raw: TransactionInput,
): Promise<TransactionView> {
  const parsed = transactionInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError("invalid", parsed.error.issues[0]?.path.join(".") ?? "input");
  const input = parsed.data;
  validateOperationInput(input);

  return inTransaction(db, async (tx) => {
    await lockTransaction(tx, ctx, id, "no key update", expectedRevision);
    const before = await getTransaction(tx, ctx, id);
    const t = before.transaction;

    if (input.kind !== t.kind && before.links.length > 0) {
      throw new ServiceError("forbidden-state", "a linked transaction cannot change kind");
    }
    const billSettlements = before.settlements.filter((s) => s.viaCardBillId);
    const keptBill = input.settlements.filter((s) => s.viaCardBillId);
    if (
      keptBill.length !== billSettlements.length ||
      !billSettlements.every((b) => keptBill.some((k) => sameBillSettlement(b, k)))
    ) {
      throw new ServiceError("forbidden-state", "card-bill settlements change only through reconciliation");
    }

    let commitmentType: string | null = null;
    if (input.commitmentId) {
      const [c] = await tx
        .select({ type: commitments.type })
        .from(commitments)
        .where(and(eq(commitments.ownerId, ctx.ownerId), eq(commitments.id, input.commitmentId)));
      if (!c) throw new ServiceError("invalid-reference", "commitment");
      commitmentType = c.type;
    }
    const currentOriginal = before.links.find((l) => l.fromId === id && (l.type === "refund_of" || l.type === "reimbursement_of"));
    let newOriginal: { id: string; kind: string } | null = null;
    if (input.linkedTo && input.linkedTo !== currentOriginal?.toId) {
      if (input.kind !== "refund" && input.kind !== "reimbursement") {
        throw new ServiceError("invalid", "only a refund or a reimbursement links to an original purchase");
      }
      const [o] = await tx
        .select({ id: transactions.id, kind: transactions.kind })
        .from(transactions)
        .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, input.linkedTo)));
      if (!o) throw new ServiceError("invalid-reference", "original");
      newOriginal = o;
    }
    if (currentOriginal && input.linkedTo !== currentOriginal.toId) {
      await tx
        .delete(transactionLinks)
        .where(
          and(
            eq(transactionLinks.ownerId, ctx.ownerId),
            eq(transactionLinks.fromId, id),
            eq(transactionLinks.toId, currentOriginal.toId),
            eq(transactionLinks.type, currentOriginal.type),
          ),
        );
    }

    await tx
      .update(transactions)
      .set(columnsOf(input, commitmentType))
      .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, id)));

    // rewritten only when they change: an identical rewrite would look like a financial change to the closing triggers
    const sameAllocations =
      before.allocations.length === input.allocations.length &&
      [...before.allocations].sort((x, y) => x.position - y.position).every((x, i) => x.categoryId === input.allocations[i]!.categoryId && x.amount === input.allocations[i]!.amount && (x.label ?? null) === (input.allocations[i]!.label ?? null));
    if (!sameAllocations) await tx
      .delete(transactionAllocations)
      .where(and(eq(transactionAllocations.ownerId, ctx.ownerId), eq(transactionAllocations.transactionId, id)));
    if (!sameAllocations && input.allocations.length > 0) {
      await tx.insert(transactionAllocations).values(
        input.allocations.map((a, position) => ({
          ownerId: ctx.ownerId,
          transactionId: id,
          categoryId: a.categoryId,
          amount: a.amount,
          position,
          label: a.label ?? null,
        })),
      );
    }
    // settlements reconciled with a statement line are verified facts: kept as they are, never replaced (D-018)
    const reconciled = await reconciledSettlementIds(tx, ctx, before.settlements.map((s) => s.id));
    const newPlain = input.settlements.filter((s) => !s.viaCardBillId);
    for (const s of before.settlements.filter((x) => !x.viaCardBillId && reconciled.has(x.id))) {
      const k = newPlain.findIndex((x) => x.date === s.date && x.amount === s.amount && x.status === s.status && x.accountId === s.accountId);
      if (k < 0) throw new ServiceError("forbidden-state", "reconciled-settlement");
      newPlain.splice(k, 1);
    }
    const plainRows = before.settlements.filter((s) => !s.viaCardBillId && !reconciled.has(s.id));
    const sig = (x: { date: string | null; amount: number; status: string; accountId: string | null }) => `${x.date}|${x.amount}|${x.status}|${x.accountId}`;
    const unchanged = plainRows.length === newPlain.length && plainRows.map(sig).sort().join(";") === newPlain.map(sig).sort().join(";");
    if (unchanged) newPlain.length = 0;
    const plain = unchanged ? [] : plainRows.map((s) => s.id);
    if (plain.length > 0) {
      await tx
        .delete(transactionSettlements)
        .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), inArray(transactionSettlements.id, plain)));
    }
    if (newPlain.length > 0) {
      await tx.insert(transactionSettlements).values(
        newPlain.map((s) => ({
          ownerId: ctx.ownerId,
          transactionId: id,
          date: s.date,
          amount: s.amount,
          status: s.status,
          accountId: s.accountId,
        })),
      );
    }
    if (newOriginal) {
      await tx.insert(transactionLinks).values({
        ownerId: ctx.ownerId,
        fromId: id,
        fromKind: input.kind,
        toId: newOriginal.id,
        toKind: newOriginal.kind,
        type: input.kind === "refund" ? "refund_of" : "reimbursement_of",
      });
    }

    const after = await getTransaction(tx, ctx, id);
    await audit(tx, ctx, {
      entity: "transaction",
      entityId: id,
      action: "update",
      before,
      after,
      months: [...monthsOf(t, before.settlements), ...monthsOf(input, input.settlements)],
    });
    return after;
  });
}

/** The owner's transactions with these ids, with their children (other owners' ids are ignored). */
export async function listTransactionViews(db: Executor, ctx: Ctx, ids: string[]): Promise<TransactionView[]> {
  if (ids.length === 0) return [];
  const [rows, allocations, settlements, links] = await Promise.all([
    db.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), inArray(transactions.id, ids))),
    db
      .select()
      .from(transactionAllocations)
      .where(and(eq(transactionAllocations.ownerId, ctx.ownerId), inArray(transactionAllocations.transactionId, ids))),
    db
      .select()
      .from(transactionSettlements)
      .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), inArray(transactionSettlements.transactionId, ids))),
    db
      .select()
      .from(transactionLinks)
      .where(and(eq(transactionLinks.ownerId, ctx.ownerId), or(inArray(transactionLinks.fromId, ids), inArray(transactionLinks.toId, ids)))),
  ]);
  return rows.map((transaction) => ({
    transaction,
    allocations: allocations.filter((a) => a.transactionId === transaction.id).sort((a, b) => a.position - b.position),
    settlements: settlements.filter((s) => s.transactionId === transaction.id),
    links: links.filter((l) => l.fromId === transaction.id || l.toId === transaction.id),
  }));
}

export interface PeriodPostings {
  /** Postings dated within [from, to] — by recognition date or settlement date, as each measure requires. */
  postings: Posting[];
  /**
   * Postings with an unknown date (unknown / unscheduled settlements) of
   * operations recognised within the period: shown as such, never placed on
   * an invented date.
   */
  undated: Posting[];
  /** Recognition date of each operation that has undated postings. */
  recognisedOn: Record<string, IsoDate>;
}

/**
 * The ledger of a period (inclusive), owner-scoped: every transaction
 * recognised in it or with a settlement in it, and — for the card bills
 * among them — the operations they pay (stored reconciliation links). The
 * one loader behind postings, statistics facts and reports.
 */
export async function rangeLedger(db: Executor, ctx: Ctx, from: IsoDate, to: IsoDate) {
  if (compareDates(from, to) > 0) throw new ServiceError("invalid", "period");
  const recognised = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.ownerId, ctx.ownerId), between(transactions.date, from, to)));
  const settled = await db
    .select({ id: transactionSettlements.transactionId })
    .from(transactionSettlements)
    .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), between(transactionSettlements.date, from, to)));
  const recognisedIds = new Set(recognised.map((r) => r.id));
  const ids = [...new Set([...recognisedIds, ...settled.map((r) => r.id)])];
  const views = await listTransactionViews(db, ctx, ids);

  // operations paid through the card bills in scope
  const billIds = views.filter((v) => v.transaction.kind === "card_settlement").map((v) => v.transaction.id);
  const billOps = new Map<string, Operation[]>();
  if (billIds.length > 0) {
    const linkedIds = await db
      .selectDistinct({ id: transactionSettlements.transactionId })
      .from(transactionSettlements)
      .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), inArray(transactionSettlements.viaCardBillId, billIds)));
    const linked = await listTransactionViews(db, ctx, linkedIds.map((r) => r.id));
    for (const billId of billIds) {
      billOps.set(
        billId,
        linked.filter((v) => v.settlements.some((s) => s.viaCardBillId === billId)).map(toOperation),
      );
    }
  }
  return { views, recognisedIds, billOps };
}

/** The postings of ledger views within [from, to]; undated ones only for operations recognised in the period. */
export function postingsOfLedger(ledger: Awaited<ReturnType<typeof rangeLedger>>, from: IsoDate, to: IsoDate): PeriodPostings {
  const postings: Posting[] = [];
  const undated: Posting[] = [];
  const recognisedOn: Record<string, IsoDate> = {};
  for (const v of ledger.views) {
    const op = toOperation(v);
    const ps = postingsOf(op, op.kind === "card_settlement" ? { cardBillOps: ledger.billOps.get(op.id) ?? [] } : {});
    for (const p of ps) {
      if (p.date === null) {
        if (ledger.recognisedIds.has(v.transaction.id)) {
          undated.push(p);
          recognisedOn[v.transaction.id] = v.transaction.date;
        }
      } else if (compareDates(p.date, from) >= 0 && compareDates(p.date, to) <= 0) {
        postings.push(p);
      }
    }
  }
  return { postings, undated, recognisedOn };
}

/**
 * All postings of a period (inclusive), owner-scoped. An operation
 * contributes wherever its postings are dated: a purchase in November paid
 * in December puts its expense in November and its cash in December. Card
 * bills are computed with their linked operations loaded from the stored
 * reconciliation relationships.
 */
export async function postingsForRange(db: Executor, ctx: Ctx, from: IsoDate, to: IsoDate): Promise<PeriodPostings> {
  return postingsOfLedger(await rangeLedger(db, ctx, from, to), from, to);
}
