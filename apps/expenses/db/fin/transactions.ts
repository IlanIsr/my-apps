/**
 * V1 financial schema — transactions, allocations, settlements, links.
 *
 * The database mirrors the domain invariants of `domain/accounting.ts`
 * (validated again by the services):
 * - CHECKs per kind (repayment components, transfer accounts, third-party
 *   funding only on purchases, pending only for refunds / reimbursements),
 *   each written with explicit NULL handling;
 * - composite FKs for owner isolation, store ↔ merchant and card ↔ account
 *   consistency, commitment ↔ kind consistency and "a card bill is a
 *   card_settlement";
 * - deferred constraint triggers (migration `fin_triggers`): allocations add
 *   up to the categorisable amount, settlements never exceed the amount
 *   (per leg for a transfer).
 * `revision` is bumped on every UPDATE (trigger) so a CLI correction plan
 * can detect stale records.
 */

import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import type { OperationKind } from "@/domain/accounting";

import { accounts, cards, categories, commitments, day, fin, merchants, ownedColumns, paymentMethods, stores, ts } from "./core";
import { envelopes } from "./budgeting";
import { receipts } from "./commerce";

const money = (name: string) => bigint(name, { mode: "number" });

/** Every money column is mapped to a JS number: keep it within the safe-integer range. */
const SAFE = "9007199254740991";
const safeMoney = (col: unknown, nullable = false) =>
  nullable
    ? sql`${col} IS NULL OR (${col} >= -${sql.raw(SAFE)} AND ${col} <= ${sql.raw(SAFE)})`
    : sql`${col} IS NOT NULL AND ${col} >= -${sql.raw(SAFE)} AND ${col} <= ${sql.raw(SAFE)}`;

export type Method = "cash" | "card" | "bank" | "cibus" | "other";

export const transactions = fin.table(
  "transactions",
  {
    ...ownedColumns(),
    kind: text("kind").$type<OperationKind>().notNull(),
    /** Recognition date (purchase date for a purchase). */
    date: day("date").notNull(),
    amount: money("amount").notNull(),
    funding: text("funding").$type<"personal" | "third_party">().notNull().default("personal"),
    status: text("status").$type<"confirmed" | "pending">().notNull().default("confirmed"),
    method: text("method").$type<Method>(),
    merchantId: uuid("merchant_id"),
    storeId: uuid("store_id"),
    accountId: uuid("account_id"),
    counterAccountId: uuid("counter_account_id"),
    cardId: uuid("card_id"),
    /** A custom payment method (Bit, PayBox…), debited from its account. */
    paymentMethodId: uuid("payment_method_id"),
    commitmentId: uuid("commitment_id"),
    commitmentType: text("commitment_type"),
    principal: money("principal"),
    interest: money("interest"),
    fees: money("fees"),
    direction: text("direction").$type<"in" | "out">(),
    scheduleComplete: boolean("schedule_complete").notNull().default(false),
    cancelledInstallments: money("cancelled_installments"),
    cancelsInstallments: boolean("cancels_installments").notNull().default(false),
    fixedVariable: text("fixed_variable").$type<"fixed" | "variable">(),
    /** User-declared recurring operation (rules and occurrences arrive in Phase 4). */
    recurring: boolean("recurring").notNull().default(false),
    /** Cash paid − exact total (agorot, −5…5): the amount is what was paid in coins. */
    cashRounding: integer("cash_rounding").notNull().default(0),
    /** Who paid / who was paid when no merchant applies (income source, reimbursing party, third-party payer). */
    counterparty: text("counterparty"),
    litersMilli: integer("liters_milli"),
    pricePerLiter: integer("price_per_liter"),
    note: text("note"),
    /** Legacy statement-import dedup key (kept by the restore; never fabricated). */
    legacyImportKey: text("legacy_import_key"),
    /** The envelope that funds this purchase (Phase 5). */
    envelopeId: uuid("envelope_id"),
    /** Paid by card or bank from a cash envelope: the day its cash went back to the account. */
    returnedOn: day("returned_on"),
    /** The receipt this purchase is the total of (personal or third_party only — never external). */
    receiptId: uuid("receipt_id"),
    receiptKind: text("receipt_kind").$type<"personal" | "third_party">(),
    revision: integer("revision").notNull().default(1),
  },
  (t) => [
    unique("transactions_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.envelopeId], foreignColumns: [envelopes.ownerId, envelopes.id], name: "transactions_envelope_fk" }),
    check("transactions_envelope_ck", sql`(${t.envelopeId} IS NULL OR (${t.kind} IN ('expense','refund') AND ${t.funding} = 'personal')) AND (${t.returnedOn} IS NULL OR ${t.envelopeId} IS NOT NULL)`),
    unique("transactions_owner_id_kind_uq").on(t.ownerId, t.id, t.kind),
    // an external receipt can never carry a transaction; a linked receipt cannot become external (spec §17.1)
    foreignKey({ columns: [t.ownerId, t.receiptId, t.receiptKind], foreignColumns: [receipts.ownerId, receipts.id, receipts.kind], name: "transactions_receipt_fk" }).onUpdate("restrict"),
    uniqueIndex("transactions_receipt_uq").on(t.ownerId, t.receiptId).where(sql`${t.receiptId} IS NOT NULL`),
    check(
      "transactions_receipt_ck",
      sql`(${t.receiptId} IS NULL AND ${t.receiptKind} IS NULL)
          OR (${t.receiptId} IS NOT NULL AND ${t.kind} = 'expense'
              AND ((${t.receiptKind} = 'personal' AND ${t.funding} = 'personal') OR (${t.receiptKind} = 'third_party' AND ${t.funding} = 'third_party')))`,
    ),
    uniqueIndex("transactions_owner_legacy_key_uq").on(t.ownerId, t.legacyImportKey).where(sql`${t.legacyImportKey} IS NOT NULL`),
    index("transactions_owner_date_idx").on(t.ownerId, t.date),
    index("transactions_owner_kind_date_idx").on(t.ownerId, t.kind, t.date),

    foreignKey({ columns: [t.ownerId, t.merchantId], foreignColumns: [merchants.ownerId, merchants.id], name: "transactions_merchant_fk" }),
    // moving a store to another merchant carries its transactions along (ON UPDATE CASCADE)
    foreignKey({ columns: [t.ownerId, t.storeId, t.merchantId], foreignColumns: [stores.ownerId, stores.id, stores.merchantId], name: "transactions_store_merchant_fk" }).onUpdate("cascade"),
    foreignKey({ columns: [t.ownerId, t.accountId], foreignColumns: [accounts.ownerId, accounts.id], name: "transactions_account_fk" }),
    foreignKey({ columns: [t.ownerId, t.counterAccountId], foreignColumns: [accounts.ownerId, accounts.id], name: "transactions_counter_account_fk" }),
    foreignKey({ columns: [t.ownerId, t.cardId], foreignColumns: [cards.ownerId, cards.id], name: "transactions_card_fk" }),
    // when both are set, the account must be the card's account
    foreignKey({ columns: [t.ownerId, t.cardId, t.accountId], foreignColumns: [cards.ownerId, cards.id, cards.accountId], name: "transactions_card_account_fk" }),
    foreignKey({
      columns: [t.ownerId, t.paymentMethodId, t.accountId],
      foreignColumns: [paymentMethods.ownerId, paymentMethods.id, paymentMethods.accountId],
      name: "transactions_payment_method_account_fk",
    }),
    foreignKey({ columns: [t.ownerId, t.commitmentId, t.commitmentType], foreignColumns: [commitments.ownerId, commitments.id, commitments.type], name: "transactions_commitment_fk" }),

    check("transactions_amount_ck", sql`${t.amount} > 0`),
    check("transactions_amount_safe_ck", safeMoney(t.amount)),
    check("transactions_principal_safe_ck", safeMoney(t.principal, true)),
    check("transactions_interest_safe_ck", safeMoney(t.interest, true)),
    check("transactions_fees_safe_ck", safeMoney(t.fees, true)),
    check("transactions_cancelled_safe_ck", safeMoney(t.cancelledInstallments, true)),
    check(
      "transactions_kind_ck",
      sql`${t.kind} IN ('income','expense','refund','reimbursement','transfer','borrowing','repayment','lending','collection','card_settlement','adjustment')`,
    ),
    check("transactions_funding_ck", sql`${t.funding} = 'personal' OR (${t.funding} = 'third_party' AND ${t.kind} = 'expense')`),
    check("transactions_status_ck", sql`${t.status} = 'confirmed' OR (${t.status} = 'pending' AND ${t.kind} IN ('refund','reimbursement'))`),
    check("transactions_method_ck", sql`${t.method} IS NULL OR ${t.method} IN ('cash','card','bank','cibus','other')`),
    check("transactions_store_needs_merchant_ck", sql`${t.storeId} IS NULL OR ${t.merchantId} IS NOT NULL`),
    check(
      "transactions_transfer_ck",
      sql`(${t.kind} = 'transfer' AND ${t.accountId} IS NOT NULL AND ${t.counterAccountId} IS NOT NULL AND ${t.accountId} <> ${t.counterAccountId})
          OR (${t.kind} <> 'transfer' AND ${t.counterAccountId} IS NULL)`,
    ),
    check(
      "transactions_repayment_ck",
      // a repayment carries its whole split (principal + interest + fees = the payment) or none of it: a confirmed
      // payment whose allocation is not known yet (D-046) — never a partial or an approximate one
      sql`(${t.kind} = 'repayment' AND ${t.principal} IS NOT NULL AND ${t.interest} IS NOT NULL AND ${t.fees} IS NOT NULL
            AND ${t.principal} >= 0 AND ${t.interest} >= 0 AND ${t.fees} >= 0
            AND ${t.principal} + ${t.interest} + ${t.fees} = ${t.amount})
          OR (${t.kind} = 'repayment' AND ${t.commitmentType} = 'loan' AND ${t.principal} IS NULL AND ${t.interest} IS NULL AND ${t.fees} IS NULL)
          OR (${t.kind} <> 'repayment' AND ${t.principal} IS NULL AND ${t.interest} IS NULL AND ${t.fees} IS NULL)`,
    ),
    check(
      "transactions_adjustment_ck",
      sql`(${t.kind} = 'adjustment' AND ${t.direction} IS NOT NULL AND ${t.direction} IN ('in','out') AND ${t.accountId} IS NOT NULL)
          OR (${t.kind} <> 'adjustment' AND ${t.direction} IS NULL)`,
    ),
    check("transactions_card_settlement_ck", sql`${t.kind} <> 'card_settlement' OR (${t.accountId} IS NOT NULL AND ${t.cardId} IS NOT NULL)`),
    check(
      "transactions_commitment_kind_ck",
      sql`(${t.commitmentId} IS NULL AND ${t.commitmentType} IS NULL AND ${t.kind} NOT IN ('borrowing','repayment','lending','collection'))
          OR (${t.commitmentId} IS NOT NULL AND ${t.commitmentType} IS NOT NULL AND (
                (${t.kind} IN ('borrowing','repayment') AND ${t.commitmentType} IN ('loan','debt'))
             OR (${t.kind} IN ('lending','collection') AND ${t.commitmentType} = 'receivable')
             OR (${t.kind} IN ('expense','refund') AND ${t.commitmentType} = 'installment')))`,
    ),
    check(
      "transactions_cancelled_installments_ck",
      sql`${t.cancelledInstallments} IS NULL OR (${t.cancelledInstallments} >= 0 AND ${t.kind} = 'expense' AND ${t.commitmentId} IS NOT NULL)`,
    ),
    check(
      "transactions_cancels_installments_ck",
      sql`${t.cancelsInstallments} = false OR (${t.kind} = 'refund' AND ${t.commitmentId} IS NOT NULL)`,
    ),
    check(
      "transactions_cash_rounding_ck",
      sql`${t.cashRounding} BETWEEN -5 AND 5 AND (${t.cashRounding} = 0 OR (${t.method} = 'cash' AND ${t.kind} = 'expense'))`,
    ),
    check("transactions_payment_method_ck", sql`${t.paymentMethodId} IS NULL OR (${t.accountId} IS NOT NULL AND ${t.cardId} IS NULL)`),
    check("transactions_counterparty_ck", sql`${t.counterparty} IS NULL OR char_length(${t.counterparty}) BETWEEN 1 AND 120`),
    check("transactions_fixed_variable_ck", sql`${t.fixedVariable} IS NULL OR ${t.fixedVariable} IN ('fixed','variable')`),
    check(
      "transactions_liters_ck",
      sql`(${t.litersMilli} IS NULL AND ${t.pricePerLiter} IS NULL) OR (${t.litersMilli} IS NOT NULL AND ${t.pricePerLiter} IS NOT NULL AND ${t.litersMilli} > 0 AND ${t.pricePerLiter} > 0)`,
    ),
  ],
);

/**
 * Category allocation — the single source of category truth (spec §10.2).
 * An unsplit transaction has exactly one row; several rows may share a
 * category. `label` makes a row a detail line ("Shampoo", "Fuel").
 */
export const transactionAllocations = fin.table(
  "transaction_allocations",
  {
    ...ownedColumns(),
    transactionId: uuid("transaction_id").notNull(),
    categoryId: uuid("category_id"),
    amount: money("amount").notNull(),
    position: integer("position").notNull().default(0),
    label: text("label"),
  },
  (t) => [
    unique("transaction_allocations_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.transactionId], foreignColumns: [transactions.ownerId, transactions.id], name: "allocations_transaction_fk" }).onDelete("cascade"),
    foreignKey({ columns: [t.ownerId, t.categoryId], foreignColumns: [categories.ownerId, categories.id], name: "allocations_category_fk" }),
    check("allocations_amount_ck", sql`${t.amount} > 0`),
    check("allocations_amount_safe_ck", safeMoney(t.amount)),
    index("allocations_transaction_idx").on(t.transactionId),
    index("allocations_owner_category_idx").on(t.ownerId, t.categoryId),
  ],
);

/** When and on which account the money of a transaction actually moves (spec §7.3). */
export const transactionSettlements = fin.table(
  "transaction_settlements",
  {
    ...ownedColumns(),
    transactionId: uuid("transaction_id").notNull(),
    /** null = unknown (never replaced by the recognition date). */
    date: day("date"),
    amount: money("amount").notNull(),
    status: text("status").$type<"confirmed" | "expected">().notNull(),
    accountId: uuid("account_id"),
    /** The card bill (a `card_settlement` transaction) that pays this settlement. */
    viaCardBillId: uuid("via_card_bill_id"),
    viaCardBillKind: text("via_card_bill_kind"),
  },
  (t) => [
    unique("transaction_settlements_owner_id_uq").on(t.ownerId, t.id),
    foreignKey({ columns: [t.ownerId, t.transactionId], foreignColumns: [transactions.ownerId, transactions.id], name: "settlements_transaction_fk" }).onDelete("cascade"),
    foreignKey({ columns: [t.ownerId, t.accountId], foreignColumns: [accounts.ownerId, accounts.id], name: "settlements_account_fk" }),
    foreignKey({
      columns: [t.ownerId, t.viaCardBillId, t.viaCardBillKind],
      foreignColumns: [transactions.ownerId, transactions.id, transactions.kind],
      name: "settlements_card_bill_fk",
    }),
    check("settlements_amount_ck", sql`${t.amount} > 0`),
    check("settlements_amount_safe_ck", safeMoney(t.amount)),
    check("settlements_status_ck", sql`${t.status} IN ('confirmed','expected')`),
    check(
      "settlements_card_bill_ck",
      sql`(${t.viaCardBillId} IS NULL AND ${t.viaCardBillKind} IS NULL)
          OR (${t.viaCardBillId} IS NOT NULL AND ${t.viaCardBillKind} IS NOT NULL AND ${t.viaCardBillKind} = 'card_settlement' AND ${t.accountId} IS NULL)`,
    ),
    index("settlements_transaction_idx").on(t.transactionId),
    index("settlements_owner_date_idx").on(t.ownerId, t.date),
    index("settlements_card_bill_idx").on(t.viaCardBillId),
  ],
);

export type LinkType = "refund_of" | "reimbursement_of" | "related";

/**
 * Relationships between transactions. `from_kind` / `to_kind` repeat the
 * kinds so composite FKs pin them: a `refund_of` link always goes from a
 * refund to a purchase, a `reimbursement_of` from a reimbursement to a
 * purchase, and neither side's kind can change while linked. A refund or
 * reimbursement has at most one original (partial unique index); the
 * cumulative amount refunded / reimbursed never exceeds the purchase
 * (deferred trigger `fin.check_link_totals`). Deleting the refund removes
 * its link; deleting a purchase that still has refunds is refused.
 */
export const transactionLinks = fin.table(
  "transaction_links",
  {
    ownerId: text("owner_id").notNull(),
    fromId: uuid("from_id").notNull(),
    fromKind: text("from_kind").notNull(),
    toId: uuid("to_id").notNull(),
    toKind: text("to_kind").notNull(),
    type: text("type").$type<LinkType>().notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.fromId, t.toId, t.type], name: "transaction_links_pk" }),
    foreignKey({
      columns: [t.ownerId, t.fromId, t.fromKind],
      foreignColumns: [transactions.ownerId, transactions.id, transactions.kind],
      name: "links_from_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.ownerId, t.toId, t.toKind],
      foreignColumns: [transactions.ownerId, transactions.id, transactions.kind],
      name: "links_to_fk",
    }).onDelete("restrict"),
    check("links_not_self_ck", sql`${t.fromId} <> ${t.toId}`),
    check(
      "links_type_kinds_ck",
      sql`(${t.type} = 'refund_of' AND ${t.fromKind} = 'refund' AND ${t.toKind} = 'expense')
          OR (${t.type} = 'reimbursement_of' AND ${t.fromKind} = 'reimbursement' AND ${t.toKind} = 'expense')
          OR (${t.type} = 'related')`,
    ),
    uniqueIndex("links_one_original_uq").on(t.ownerId, t.fromId).where(sql`${t.type} IN ('refund_of','reimbursement_of')`),
    index("links_to_idx").on(t.ownerId, t.toId),
  ],
);
