/**
 * Transaction service: the only write path for financial operations.
 * Every read and write is scoped to `ctx.ownerId`.
 */
import "server-only";

import { and, asc, eq, inArray, or } from "drizzle-orm";

import {
  commitments,
  transactionAllocations,
  transactionLinks,
  transactionSettlements,
  transactions,
} from "@/db/fin";
import { type Operation, validateOperation } from "@/domain/accounting";
import { monthOf } from "@/domain/dates";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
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
  const parsed = transactionInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError("invalid", parsed.error.issues[0]?.path.join(".") ?? "input");
  const input = parsed.data;
  validateOperationInput(input);

  return inTransaction(db, async (tx) => {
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
      .values({
        ownerId: ctx.ownerId,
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
        note: input.note,
      })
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
  });
}

function validateOperationInput(input: ValidTransactionInput) {
  try {
    validateOperation(operationOf("new", input));
  } catch (e) {
    throw new ServiceError("invalid", (e as Error).message);
  }
}

/**
 * Deletes a transaction (allocations and settlements go with it). Refused by
 * the database when it would leave a refund, a card reconciliation or an
 * instalment commitment inconsistent. `expectedRevision` guards against
 * deleting a record that changed since it was read.
 */
export async function deleteTransaction(
  db: FinDb,
  ctx: Ctx,
  id: string,
  expectedRevision?: number,
): Promise<void> {
  await inTransaction(db, async (tx) => {
    const before = await getTransaction(tx, ctx, id);
    if (expectedRevision !== undefined && before.transaction.revision !== expectedRevision) {
      throw new ServiceError("stale", "transaction changed since it was read");
    }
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

/** Transactions recognised in [from, to] (inclusive), owner-scoped, with their children. */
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
