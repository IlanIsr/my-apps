"use server";

/**
 * Accounts and commitments server actions. Thin wrappers: the owner comes
 * from the session; the services validate, lock and audit.
 */

import type { EntryDraft } from "@/domain/entry";
import { runAction } from "@/lib/v1/action";
import { correctBalance, declareBalance } from "@/server/balances";
import * as cm from "@/server/commitments";
import { completeRepaymentAllocation, createEntry } from "@/server/entry";

export async function declareBalanceAction(accountId: string, date: string, amount: number, note: string) {
  return runAction(async ({ db, ctx, today }) => ({ id: (await declareBalance(db, ctx, { accountId, date, amount, note }, today)).id }));
}

export async function correctBalanceAction(snapshotId: string, amount: number, reason: string) {
  return runAction(async ({ db, ctx }) => ({ id: (await correctBalance(db, ctx, { snapshotId, amount, reason })).id }));
}

export async function createLoanAction(input: Parameters<typeof cm.createLoan>[2]) {
  return runAction(async ({ db, ctx, today }) => ({ id: (await cm.createLoan(db, ctx, input, today)).id }));
}

export async function updateCommitmentAction(id: string, revision: number, input: Parameters<typeof cm.updateCommitment>[4]) {
  return runAction(async ({ db, ctx }) => ({ id: (await cm.updateCommitment(db, ctx, id, revision, input)).id }));
}

export async function archiveCommitmentAction(id: string, archived: boolean) {
  return runAction(async ({ db, ctx }) => ({ id: (await cm.setCommitmentArchived(db, ctx, id, archived)).id }));
}

export async function setRateTermsAction(id: string, input: Parameters<typeof cm.setRateTerms>[3]) {
  return runAction(async ({ db, ctx }) => ({ id: (await cm.setRateTerms(db, ctx, id, input)).id }));
}

export async function previewPrimeAction(effectiveDate: string, rate: number) {
  return runAction(async ({ db, ctx }) => cm.previewReferenceRate(db, ctx, { reference: "prime", effectiveDate, rate, note: null }), { readOnly: true });
}

export async function addPrimeAction(effectiveDate: string, rate: number, note: string | null) {
  return runAction(async ({ db, ctx }) => ({ id: (await cm.addReferenceRate(db, ctx, { reference: "prime", effectiveDate, rate, note })).id }));
}

export async function deletePrimeAction(id: string) {
  return runAction(async ({ db, ctx }) => {
    await cm.deleteReferenceRate(db, ctx, id);
    return { id };
  });
}

export async function recordOutstandingAction(id: string, input: Parameters<typeof cm.recordCommitmentBalance>[3]) {
  return runAction(async ({ db, ctx, today }) => ({ id: (await cm.recordCommitmentBalance(db, ctx, id, input, today)).id }));
}

export async function confirmSettlementAction(settlementId: string) {
  return runAction(async ({ db, ctx, today }) => ({ id: (await cm.confirmSettlement(db, ctx, settlementId, today)).id }));
}

/** D-046: completes the split of a loan payment recorded without it — the same operation, no other cash movement. */
export async function completeAllocationAction(transactionId: string, revision: number, parts: { principal: number; interest: number; fees: number }) {
  return runAction(async ({ db, ctx, today }) => ({ id: (await completeRepaymentAllocation(db, ctx, transactionId, revision, parts, today)).transaction.id }), { revalidate: "/" });
}

/** A repayment, a payment received, or a new personal debt / receivable: the quick-add service, with its checks. */
export async function commitmentEntryAction(draft: EntryDraft, details: { plan: string | null; expectedEndDate: string | null } | null) {
  return runAction(async ({ db, ctx, today }) => {
    const r = await createEntry(db, ctx, { draft, merchantName: null, commitment: details }, today);
    return { id: r.transaction.transaction.id, commitmentId: r.transaction.transaction.commitmentId };
  });
}
