"use server";

/** Recurring rules and their occurrences: thin wrappers over `server/recurring.ts`. */

import { runAction } from "@/lib/v1/action";
import * as rec from "@/server/recurring";

export async function confirmOccurrenceAction(input: Parameters<typeof rec.confirmOccurrence>[2]) {
  return runAction(async ({ db, ctx, today }) => (await rec.confirmOccurrence(db, ctx, input, today)).transactionId);
}

export async function candidatesAction(ruleId: string, dueDate: string) {
  return runAction(
    async ({ db, ctx, today }) =>
      (await rec.occurrenceCandidates(db, ctx, ruleId, dueDate, today)).map((c) => ({
        id: c.id,
        score: c.score,
        reasons: c.reasons,
        date: c.transaction.date,
        amount: c.transaction.amount,
        merchantId: c.transaction.merchantId,
      })),
    { readOnly: true },
  );
}

export async function matchOccurrenceAction(ruleId: string, dueDate: string, transactionId: string) {
  return runAction(async ({ db, ctx, today }) => (await rec.matchOccurrence(db, ctx, { ruleId, dueDate, transactionId }, today)).id);
}

export async function ignoreOccurrenceAction(ruleId: string, dueDate: string, reason: string) {
  return runAction(async ({ db, ctx, today }) => (await rec.ignoreOccurrence(db, ctx, { ruleId, dueDate, reason }, today)).id);
}

export async function reopenOccurrenceAction(ruleId: string, dueDate: string) {
  return runAction(async ({ db, ctx }) => {
    await rec.reopenOccurrence(db, ctx, { ruleId, dueDate });
    return dueDate;
  });
}

export async function adjustOccurrenceAction(ruleId: string, dueDate: string, amount: number | null, date: string | null, reason: string) {
  return runAction(async ({ db, ctx, today }) => {
    await rec.adjustOccurrence(db, ctx, { ruleId, dueDate, amount, date, reason }, today);
    return dueDate;
  });
}

export async function createRuleAction(input: Parameters<typeof rec.createRule>[2]) {
  return runAction(async ({ db, ctx }) => (await rec.createRule(db, ctx, input)).id);
}

export async function updateRuleAction(id: string, revision: number, input: Parameters<typeof rec.updateRule>[4]) {
  return runAction(async ({ db, ctx }) => (await rec.updateRule(db, ctx, id, revision, input)).id);
}

export async function ruleStateAction(id: string, change: "disable" | "enable" | "archive" | "restore") {
  return runAction(async ({ db, ctx }) => (await rec.setRuleState(db, ctx, id, change)).id);
}

export async function duplicateRuleAction(id: string, name: string) {
  return runAction(async ({ db, ctx, today }) => (await rec.duplicateRule(db, ctx, id, name, today)).id);
}
