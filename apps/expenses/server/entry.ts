/**
 * Quick add service (spec §25): validates the entry form, gathers what the
 * pure builder needs (cards and their debit configuration for the entry's
 * month, cash and Cibus accounts, the original purchase, the fees category),
 * then writes everything in one transaction: a new merchant or commitment
 * when the form named one, the transaction, and an instalment purchase's
 * fees expense. Owner-scoped; audited by the transaction service.
 */
import "server-only";

import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { accounts, auditLog, cardConfigVersions, cards, categories, commitments, envelopes, merchants, paymentMethods, transactionAllocations, transactions } from "@/db/fin";
import { versionAt } from "@/domain/config-history";
import { type IsoDate, isIsoDate, monthOf } from "@/domain/dates";
import { ENTRY_KINDS, type EntryContext, type EntryDraft, type StoredTransaction, type TransactionDraft, buildEntry, draftFromTransaction } from "@/domain/entry";
import { toShekelsString } from "@/domain/money";
import { PAYMENT_PATTERN } from "@/domain/preferences";
import { nameKey } from "@/domain/references";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { commitmentOutstanding } from "./commitments";
import { findMerchantByName } from "./merchants";
import { type TransactionView, getTransaction, insertTransaction, updateTransaction } from "./transactions";

const str = (max: number) => z.string().max(max);
const id = z.uuid();
const date = z.string().refine(isIsoDate, "date");

export const entryDraftSchema = z
  .object({
    kind: z.enum(ENTRY_KINDS),
    amount: str(20),
    date,
    categoryId: id.nullable(),
    merchantId: id.nullable(),
    storeId: id.nullable(),
    payment: z.string().regex(PAYMENT_PATTERN),
    accountId: id.nullable(),
    toAccountId: id.nullable(),
    viaCard: id.nullable().optional(),
    otherPart: z.object({ accountId: id, amount: z.string().max(20) }).strict().nullable().optional(),
    settlementDate: date.nullable(),
    liters: z.object({ quantity: str(12), pricePerLiter: str(12) }).strict().nullable(),
    lines: z.array(z.object({ label: str(120), amount: str(20) }).strict()).max(100).nullable(),
    split: z.array(z.object({ categoryId: id.nullable(), amount: str(20) }).strict()).max(50).nullable(),
    fixedVariable: z.enum(["fixed", "variable"]).nullable(),
    recurring: z.boolean(),
    note: str(300),
    linkedTo: id.nullable(),
    expected: z.boolean(),
    commitmentId: id.nullable(),
    counterparty: str(120),
    components: z.object({ principal: str(20), interest: str(20), fees: str(20) }).strict().nullable(),
    allocationUnknown: z.boolean().optional(),
    installments: z.object({ count: str(4), first: date, fees: str(20) }).strict().nullable(),
    envelopeId: id.nullable().default(null),
  })
  .strict();

export const entryInput = z
  .object({
    draft: entryDraftSchema,
    /** A merchant typed in the form that is not in the list yet: found by name or alias, else created. */
    merchantName: z.string().trim().min(1).max(80).nullable().default(null),
    /** A new personal debt / receivable: the agreed plan and expected end (free text, never computed). */
    commitment: z
      .object({ plan: z.string().trim().max(200).nullable(), expectedEndDate: date.nullable() })
      .strict()
      .nullable()
      .default(null),
  })
  .strict();
export type EntryInput = z.input<typeof entryInput>;

/** Raised with the builder's error codes so the form can show them. */
export class EntryRejected extends ServiceError {
  constructor(readonly fields: string[]) {
    super("invalid", `entry: ${fields.join(",")}`);
  }
}

/** What the builder needs, read for this owner. `keep` = the edited transaction's own card / method, even archived. */
export async function entryContext(
  db: Executor,
  ctx: Ctx,
  draft: EntryDraft,
  today: IsoDate,
  keep: { cardId: string | null; paymentMethodId: string | null } = { cardId: null, paymentMethodId: null },
): Promise<EntryContext> {
  const month = monthOf(draft.date);
  const [cs, vs, ms, as, fees] = await Promise.all([
    db.select().from(cards).where(eq(cards.ownerId, ctx.ownerId)),
    db.select().from(cardConfigVersions).where(eq(cardConfigVersions.ownerId, ctx.ownerId)),
    db.select().from(paymentMethods).where(eq(paymentMethods.ownerId, ctx.ownerId)),
    db.select().from(accounts).where(and(eq(accounts.ownerId, ctx.ownerId), isNull(accounts.archivedAt))).orderBy(asc(accounts.position), asc(accounts.createdAt)),
    db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.defaultKey, "financial_fees"), isNull(categories.archivedAt))),
  ]);
  const usable = <T extends { id: string; archivedAt: Date | null }>(x: T, kept: string | null) => !x.archivedAt || x.id === kept;
  let original: EntryContext["original"] = null;
  if (draft.linkedTo) {
    const [o] = await db
      .select({ id: transactions.id, amount: transactions.amount, kind: transactions.kind })
      .from(transactions)
      .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, draft.linkedTo)));
    if (o && o.kind === "expense") {
      const allocs = await db
        .select({ categoryId: transactionAllocations.categoryId, amount: transactionAllocations.amount })
        .from(transactionAllocations)
        .where(and(eq(transactionAllocations.ownerId, ctx.ownerId), eq(transactionAllocations.transactionId, o.id)))
        .orderBy(asc(transactionAllocations.position));
      original = { id: o.id, amount: o.amount, allocations: allocs };
    }
  }
  return {
    today,
    cards: cs
      .filter((c) => usable(c, keep.cardId))
      .flatMap((c) => {
        const v = versionAt(
          vs.filter((x) => x.cardId === c.id),
          month,
        );
        return v ? [{ id: c.id, accountId: c.accountId, debitType: v.debitType, debitDay: v.debitDay }] : [];
      }),
    methods: ms.filter((m) => usable(m, keep.paymentMethodId)).map((m) => ({ id: m.id, accountId: m.accountId })),
    cashAccountId: as.find((a) => a.type === "cash")?.id ?? null,
    cibusAccountId: as.find((a) => a.type === "cibus")?.id ?? null,
    bankAccountIds: as.filter((a) => a.type !== "cash" && a.type !== "cibus").map((a) => a.id),
    original,
    feesCategoryId: fees[0]?.id ?? null,
  };
}

/** The stored fields the form needs, from a transaction view. */
export function storedOf(v: TransactionView): StoredTransaction {
  const t = v.transaction;
  const original = v.links.find((l) => l.fromId === t.id && (l.type === "refund_of" || l.type === "reimbursement_of"));
  return {
    kind: t.kind as StoredTransaction["kind"],
    date: t.date,
    amount: t.amount,
    funding: t.funding,
    status: t.status,
    method: t.method === "other" ? null : t.method,
    merchantId: t.merchantId,
    storeId: t.storeId,
    accountId: t.accountId,
    counterAccountId: t.counterAccountId,
    cardId: t.cardId,
    paymentMethodId: t.paymentMethodId,
    commitmentId: t.commitmentId,
    commitmentType: t.commitmentType,
    components: t.principal !== null ? { principal: t.principal, interest: t.interest ?? 0, fees: t.fees ?? 0 } : null,
    direction: t.direction,
    fixedVariable: t.fixedVariable,
    recurring: t.recurring,
    note: t.note,
    counterparty: t.counterparty,
    litersMilli: t.litersMilli,
    pricePerLiter: t.pricePerLiter,
    cashRounding: t.cashRounding,
    allocations: v.allocations.map((a) => ({ categoryId: a.categoryId, amount: a.amount, label: a.label })),
    settlements: v.settlements.map((s) => ({ date: s.date, amount: s.amount, status: s.status, viaCardBill: !!s.viaCardBillId, accountId: s.accountId })),
    linkedTo: original?.toId ?? null,
    envelopeId: t.envelopeId,
  };
}

async function resolveMerchant(tx: Executor, ctx: Ctx, draft: EntryDraft, name: string | null): Promise<string | null> {
  if (draft.merchantId || !name) return draft.merchantId;
  const found = await findMerchantByName(tx, ctx, name);
  if (found) {
    if (found.archivedAt || found.mergedIntoId) throw new ServiceError("forbidden-state", "archived merchant");
    return found.id;
  }
  const key = nameKey(name);
  if (!key) throw new EntryRejected(["merchant"]);
  const [row] = await tx.insert(merchants).values({ ownerId: ctx.ownerId, name: name.trim(), nameKey: key }).returning();
  await audit(tx, ctx, { entity: "merchant", entityId: row!.id, action: "create", after: row });
  return row!.id;
}

async function createCommitment(
  tx: Executor,
  ctx: Ctx,
  spec: { type: "loan" | "debt" | "receivable" | "installment"; name: string | null; counterparty: string | null },
  fallbackName: string,
  date: IsoDate,
  details: { plan: string | null; expectedEndDate: IsoDate | null } | null = null,
  accountId: string | null = null,
) {
  if (details?.expectedEndDate && details.expectedEndDate < date) throw new EntryRejected(["date"]);
  const [row] = await tx
    .insert(commitments)
    .values({
      ownerId: ctx.ownerId,
      type: spec.type,
      name: (spec.name ?? fallbackName).slice(0, 80),
      counterparty: spec.counterparty,
      startDate: date,
      plan: details?.plan || null,
      expectedEndDate: details?.expectedEndDate ?? null,
      accountId: spec.type === "installment" ? null : accountId,
    })
    .returning();
  await audit(tx, ctx, { entity: "commitment", entityId: row!.id, action: "create", after: row });
  return row!.id;
}

export const asInput = (t: TransactionDraft) => ({ ...t, allocations: t.allocations.map((a) => ({ categoryId: a.categoryId, amount: a.amount, ...(a.label ? { label: a.label } : {}) })) });

/** The envelope of an entry: the one chosen (active, the owner's), or a refund's original purchase's. */
async function envelopeFor(tx: Executor, ctx: Ctx, d: EntryDraft): Promise<string | null> {
  if (d.kind !== "expense" && d.kind !== "refund") return null;
  if (d.envelopeId) {
    const [e] = await tx.select({ archivedAt: envelopes.archivedAt }).from(envelopes).where(and(eq(envelopes.ownerId, ctx.ownerId), eq(envelopes.id, d.envelopeId)));
    if (!e) throw new ServiceError("invalid-reference", "envelope");
    if (e.archivedAt) throw new ServiceError("forbidden-state", "archived envelope");
    return d.envelopeId;
  }
  if (d.kind === "refund" && d.linkedTo) {
    const [o] = await tx.select({ envelopeId: transactions.envelopeId }).from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, d.linkedTo)));
    return o?.envelopeId ?? null;
  }
  return null;
}

/** Creates the operation entered in quick add. */
export async function createEntry(
  db: FinDb,
  ctx: Ctx,
  raw: EntryInput,
  today: IsoDate,
  /** Name of a new instalment commitment when the purchase has no merchant (translated by the caller). */
  commitmentFallback = "—",
): Promise<{ transaction: TransactionView; fees: TransactionView | null }> {
  const parsed = entryInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError("invalid", parsed.error.issues[0]?.path.join(".") || "entry");
  return inTransaction(db, (tx) => insertEntry(tx, ctx, parsed.data, today, commitmentFallback));
}

/** The quick-add write inside the caller's transaction (recurring confirmations use it with their own decision row). */
export async function insertEntry(
  tx: Executor,
  ctx: Ctx,
  input: z.output<typeof entryInput>,
  today: IsoDate,
  commitmentFallback = "—",
): Promise<{ transaction: TransactionView; fees: TransactionView | null }> {
  const { draft, merchantName, commitment: details } = input;
  const merchantId = await resolveMerchant(tx, ctx, draft, merchantName);
  const d = { ...draft, merchantId, envelopeId: await envelopeFor(tx, ctx, draft) };
  const context = await entryContext(tx, ctx, d, today);
  if ((d.kind === "debt_pay" || d.kind === "recv_pay") && d.commitmentId) {
    context.outstanding = await commitmentOutstanding(tx, ctx, d.commitmentId, d.date);
  }
  const built = buildEntry(d, context);
  if (!built.ok) throw new EntryRejected(built.errors);
  const { transaction, fees, commitment } = built.value;
  if (commitment) {
    const [m] = merchantId ? await tx.select({ name: merchants.name }).from(merchants).where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.id, merchantId))) : [];
    transaction.commitmentId = await createCommitment(tx, ctx, commitment, m?.name ?? commitmentFallback, d.date, details, transaction.accountId);
  }
  const view = await insertTransaction(tx, ctx, asInput(transaction));
  const feeView = fees ? await insertTransaction(tx, ctx, asInput(fees)) : null;
  return { transaction: view, fees: feeView };
}

/** Saves the quick-add form opened on an existing transaction (stale revisions are refused). */
export async function updateEntry(db: FinDb, ctx: Ctx, id: string, expectedRevision: number, raw: EntryInput, today: IsoDate): Promise<TransactionView> {
  const parsed = entryInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError("invalid", parsed.error.issues[0]?.path.join(".") || "entry");
  const { draft, merchantName } = parsed.data;
  return inTransaction(db, async (tx) => {
    const before = await getTransaction(tx, ctx, id);
    if (before.transaction.kind === "card_settlement") throw new ServiceError("forbidden-state", "a card bill changes through reconciliation");
    // a receipt's total and categories change from the receipt itself
    if (before.transaction.receiptId) throw new ServiceError("forbidden-state", "receipt-linked");
    const merchantId = await resolveMerchant(tx, ctx, draft, merchantName);
    const d = { ...draft, merchantId, commitmentId: draft.commitmentId ?? (draft.kind === "installment" ? before.transaction.commitmentId : null) };
    const built = buildEntry(
      d,
      await entryContext(tx, ctx, d, today, { cardId: before.transaction.cardId, paymentMethodId: before.transaction.paymentMethodId }),
    );
    if (!built.ok) throw new EntryRejected(built.errors);
    const { transaction, commitment } = built.value;
    if (commitment && !transaction.commitmentId) transaction.commitmentId = await createCommitment(tx, ctx, commitment, "—", d.date);
    // keep the card-bill settlements as they are (reconciliation owns them)
    const billed = before.settlements.filter((s) => s.viaCardBillId);
    const input = billed.length
      ? {
          ...asInput(transaction),
          settlements: [
            ...billed.map((s) => ({ date: s.date, amount: s.amount, status: s.status, accountId: s.accountId, viaCardBillId: s.viaCardBillId! })),
            ...transaction.settlements.slice(billed.length),
          ],
        }
      : asInput(transaction);
    return updateTransaction(tx as unknown as FinDb, ctx, id, expectedRevision, input);
  });
}

export const allocationInput = z.object({ principal: z.int().min(0), interest: z.int().min(0), fees: z.int().min(0) }).strict();

/**
 * D-046 — completes the split of a confirmed loan payment recorded without it: the same operation, the same
 * settlement (reconciled or not), no other cash movement. Principal + interest + fees must equal the payment.
 */
export async function completeRepaymentAllocation(db: FinDb, ctx: Ctx, id: string, expectedRevision: number, raw: z.input<typeof allocationInput>, today: IsoDate): Promise<TransactionView> {
  const parsed = allocationInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError("invalid", "components");
  const c = parsed.data;
  const before = await getTransaction(db, ctx, id);
  if (before.transaction.kind !== "repayment" || before.transaction.principal !== null) throw new ServiceError("forbidden-state", "allocation-known");
  if (c.principal + c.interest + c.fees !== before.transaction.amount) throw new EntryRejected(["components"]);
  const draft = draftFromTransaction(storedOf(before), "edit", today);
  if (!draft) throw new ServiceError("invalid", "transaction");
  return updateEntry(db, ctx, id, expectedRevision, { draft: { ...draft, allocationUnknown: false, components: { principal: toShekelsString(c.principal), interest: toShekelsString(c.interest), fees: toShekelsString(c.fees) } }, merchantName: null }, today);
}

/** The latest audit entries of a transaction (the detail panel's history). */
export async function transactionHistory(db: Executor, ctx: Ctx, id: string) {
  const { desc } = await import("drizzle-orm");
  return db
    .select({ at: auditLog.at, action: auditLog.action, origin: auditLog.origin, reason: auditLog.reason })
    .from(auditLog)
    .where(and(eq(auditLog.ownerId, ctx.ownerId), eq(auditLog.entity, "transaction"), eq(auditLog.entityId, id)))
    .orderBy(desc(auditLog.at))
    .limit(50);
}
