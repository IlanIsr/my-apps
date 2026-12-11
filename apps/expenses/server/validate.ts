/**
 * Runtime validation of every externally supplied input (server actions,
 * CLI plans, imports). Shapes only — accounting rules are in `domain/`.
 */
import "server-only";

import { z } from "zod";

import { isIsoDate } from "@/domain/dates";

import { ServiceError } from "./core";

const SAFE = Number.MAX_SAFE_INTEGER;

export const uuid = z.uuid();
export const isoDate = z.string().refine(isIsoDate, "not a calendar date");
export const agorot = z.int().min(-SAFE).max(SAFE);
export const positiveAgorot = z.int().min(1).max(SAFE);
const text = (max: number) => z.string().trim().max(max);

export const allocationInput = z.object({
  categoryId: uuid.nullable(),
  amount: positiveAgorot,
  label: text(120).min(1).optional(),
});

export const settlementInput = z.object({
  date: isoDate.nullable(),
  amount: positiveAgorot,
  status: z.enum(["confirmed", "expected"]),
  accountId: uuid.nullable(),
  viaCardBillId: uuid.optional(),
});

export const transactionInput = z
  .object({
    kind: z.enum([
      "income",
      "expense",
      "refund",
      "reimbursement",
      "transfer",
      "borrowing",
      "repayment",
      "lending",
      "collection",
      "card_settlement",
      "adjustment",
    ]),
    date: isoDate,
    amount: positiveAgorot,
    funding: z.enum(["personal", "third_party"]).default("personal"),
    status: z.enum(["confirmed", "pending"]).default("confirmed"),
    method: z.enum(["cash", "card", "bank", "cibus", "other"]).nullable().default(null),
    merchantId: uuid.nullable().default(null),
    storeId: uuid.nullable().default(null),
    accountId: uuid.nullable().default(null),
    counterAccountId: uuid.nullable().default(null),
    cardId: uuid.nullable().default(null),
    paymentMethodId: uuid.nullable().default(null),
    commitmentId: uuid.nullable().default(null),
    components: z
      .object({ principal: agorot.min(0), interest: agorot.min(0), fees: agorot.min(0) })
      .nullable()
      .default(null),
    direction: z.enum(["in", "out"]).nullable().default(null),
    scheduleComplete: z.boolean().default(false),
    cancelledInstallments: agorot.min(0).nullable().default(null),
    cancelsInstallments: z.boolean().default(false),
    fixedVariable: z.enum(["fixed", "variable"]).nullable().default(null),
    recurring: z.boolean().default(false),
    note: text(300).nullable().default(null),
    counterparty: text(120).min(1).nullable().default(null),
    envelopeId: z.uuid().nullable().default(null),
    /** Cash paid − exact total, −5…5 agorot (cash expenses only). */
    cashRounding: z.int().min(-5).max(5).default(0),
    litersMilli: z.int().min(1).max(10_000_000).nullable().default(null),
    pricePerLiter: positiveAgorot.nullable().default(null),
    allocations: z.array(allocationInput).max(300).default([]),
    settlements: z.array(settlementInput).max(120).default([]),
    /** Original purchase of a refund / reimbursement. */
    linkedTo: uuid.nullable().default(null),
    /** The receipt this purchase totals (set by the receipts service only; never changed by an update). */
    receiptId: uuid.nullable().default(null),
    receiptKind: z.enum(["personal", "third_party"]).nullable().default(null),
  })
  .strict();

export type TransactionInput = z.input<typeof transactionInput>;
export type ValidTransactionInput = z.output<typeof transactionInput>;

/** Parses service input, mapping validation failures to `invalid` (no input echoed). */
export function parseInput<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}
