"use server";

/** Budgets, envelopes, savings and goals: thin wrappers over the services (owner from the session). */

import { runAction } from "@/lib/v1/action";
import * as bud from "@/server/budgets";
import * as env from "@/server/envelopes";
import * as sav from "@/server/savings";

export async function previewBudgetAction(input: Parameters<typeof bud.previewBudgetChange>[2]) {
  return runAction(({ db, ctx, today }) => bud.previewBudgetChange(db, ctx, input, today), { readOnly: true });
}
export async function setBudgetAction(input: Parameters<typeof bud.setBudget>[2]) {
  return runAction(async ({ db, ctx, today }) => (await bud.setBudget(db, ctx, input, today)).id);
}

export async function createEnvelopeAction(input: Parameters<typeof env.createEnvelope>[2]) {
  return runAction(async ({ db, ctx, today }) => (await env.createEnvelope(db, ctx, input, today)).id);
}
export async function previewEnvelopeAction(id: string, input: Parameters<typeof env.previewEnvelopeChange>[3]) {
  return runAction(({ db, ctx, today }) => env.previewEnvelopeChange(db, ctx, id, input, today), { readOnly: true });
}
export async function setEnvelopeVersionAction(id: string, input: Parameters<typeof env.setEnvelopeVersion>[3]) {
  return runAction(async ({ db, ctx, today }) => (await env.setEnvelopeVersion(db, ctx, id, input, today)).toRevalidate);
}
export async function updateEnvelopeAction(id: string, input: Parameters<typeof env.updateEnvelope>[3]) {
  return runAction(async ({ db, ctx }) => (await env.updateEnvelope(db, ctx, id, input)).id);
}
export async function archiveEnvelopeAction(id: string, archived: boolean) {
  return runAction(async ({ db, ctx }) => (await env.setEnvelopeArchived(db, ctx, id, archived)).id);
}
export async function closeEnvelopesAction(month: string, resolutions: Record<string, "deduct_available" | "carry_deficit" | "record_only">) {
  return runAction(({ db, ctx, today }) => env.closeEnvelopeMonth(db, ctx, { month, resolutions }, today));
}
export async function markReturnedAction(ids: string[], date: string) {
  return runAction(({ db, ctx, today }) => env.markReturned(db, ctx, { ids, date }, today));
}
export async function unmarkReturnedAction(id: string) {
  return runAction(async ({ db, ctx }) => {
    await env.unmarkReturned(db, ctx, id);
    return id;
  });
}

export async function allocateSavingsAction(month: string, amount: number, reason: string) {
  return runAction(async ({ db, ctx }) => (await sav.allocateSavings(db, ctx, { month, amount, reason })).id);
}
export async function createGoalAction(input: Parameters<typeof sav.createGoal>[2]) {
  return runAction(async ({ db, ctx, today }) => (await sav.createGoal(db, ctx, input, today)).id);
}
export async function setGoalAmountAction(id: string, input: Parameters<typeof sav.setGoalAmount>[3]) {
  return runAction(async ({ db, ctx, today }) => (await sav.setGoalAmount(db, ctx, id, input, today)).id);
}
export async function archiveGoalAction(id: string, archived: boolean) {
  return runAction(async ({ db, ctx }) => (await sav.setGoalArchived(db, ctx, id, archived)).id);
}
