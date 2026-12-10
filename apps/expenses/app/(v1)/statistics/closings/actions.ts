"use server";

/**
 * Closing, « À vérifier », reports and report-email actions (Phase 10).
 * Thin wrappers: the owner comes from the session, the services validate,
 * lock, audit and refuse what the state does not allow.
 */

import type { Locale } from "@/domain/format";
import { runAction } from "@/lib/v1/action";
import * as closing from "@/server/closing";
import { ServiceError } from "@/server/core";
import { appUrl, removeRecipient, requestDeliveryAction, resendProvider, setRecipient, verifyRecipient } from "@/server/email";
import { getPreferences, updatePreferences } from "@/server/preferences";
import { reviewMonth } from "@/server/month-review";
import { acknowledgeItem, reopenItem } from "@/server/quality";
import { requestReportLocale, retryReport } from "@/server/reports";

/** D-048: the explicit review of a month before active tracking — an immutable record, never a closing. */
export async function reviewMonthAction(raw: { month: string; fingerprint: string; note: string | null }) {
  return runAction(({ db, ctx, today }) => reviewMonth(db, ctx, raw.month, { fingerprint: raw.fingerprint, note: raw.note }, today));
}

export async function startClosingAction(month: string) {
  return runAction(({ db, ctx, today }) => closing.startClosing(db, ctx, month, today));
}

export async function acknowledgeWarningAction(raw: { month: string; key: string; fingerprint: string }) {
  return runAction(({ db, ctx, today }) => closing.acknowledgeWarning(db, ctx, raw, today));
}

export async function withdrawAcknowledgementAction(raw: { month: string; key: string }) {
  return runAction(({ db, ctx, today }) => closing.withdrawAcknowledgement(db, ctx, raw, today));
}

export async function markReviewedAction(raw: { month: string; step: "budgets" | "envelopes" | "allocations" | "savings" | "summary"; reviewed: boolean }) {
  return runAction(({ db, ctx, today }) => closing.markReviewed(db, ctx, raw, today));
}

export async function setClosingNotesAction(raw: { month: string; notes: string }) {
  return runAction(({ db, ctx, today }) => closing.setClosingNotes(db, ctx, raw, today));
}

export async function setDeficitResolutionAction(raw: { month: string; envelopeId: string; resolution: "deduct_available" | "carry_deficit" | "record_only" | null }) {
  return runAction(({ db, ctx, today }) => closing.setDeficitResolution(db, ctx, raw, today));
}

export async function beginRevalidationAction(raw: { month: string; reason: string }) {
  return runAction(({ db, ctx, today }) => closing.beginRevalidation(db, ctx, raw, today));
}

/** Confirms; the report job is then run by the browser (`/api/jobs/run`) and the daily sweep. */
export async function confirmClosingAction(raw: { month: string; dataRev: number }) {
  return runAction(({ db, ctx, today }) => closing.confirmClosing(db, ctx, raw, today));
}

export async function acknowledgeItemAction(raw: { key: string; fingerprint: string; note: string }) {
  return runAction(({ db, ctx, today }) => acknowledgeItem(db, ctx, raw, today));
}

export async function reopenItemAction(key: string) {
  return runAction(({ db, ctx }) => reopenItem(db, ctx, key));
}

export async function requestReportLocaleAction(raw: { closingVersionId: string; locale: Locale }) {
  return runAction(({ db, ctx }) => requestReportLocale(db, ctx, raw));
}

export async function retryReportAction(id: string) {
  return runAction(({ db, ctx }) => retryReport(db, ctx, id));
}

export async function deliveryAction(raw: { reportId: string; kind: "manual" | "retry"; retryOf: string | null }) {
  return runAction(async ({ db, ctx }) => {
    const d = await requestDeliveryAction(db, ctx, raw);
    return { status: d.status, errorCode: d.errorCode };
  });
}

export async function saveReportPrefsAction(raw: { autoSend: boolean; mode: "link" | "attachment"; attachOptIn: boolean; locale: Locale | null }) {
  return runAction(async ({ db, ctx }) => {
    // the attachment is only ever sent with the explicit opt-in
    if (raw.mode === "attachment" && !raw.attachOptIn) throw new ServiceError("invalid", "opt-in");
    await updatePreferences(db, ctx, { reports: { autoSend: !!raw.autoSend, mode: raw.mode, attachOptIn: !!raw.attachOptIn, locale: raw.locale } });
  });
}

/** Sets the recipient and emails the verification link; mail failures come back as their code. */
export async function setRecipientAction(address: string) {
  return runAction(async ({ db, ctx }) => {
    const prefs = await getPreferences(db, ctx);
    try {
      await setRecipient(db, ctx, { address }, { mailer: resendProvider, appUrl: appUrl(), locale: prefs.locale });
      return { sent: true as const, code: null };
    } catch (e) {
      if (e instanceof ServiceError && e.code === "forbidden-state") return { sent: false as const, code: e.detail ?? null };
      throw e;
    }
  });
}

export async function verifyRecipientAction(token: string) {
  return runAction(({ db, ctx }) => verifyRecipient(db, ctx, token));
}

export async function removeRecipientAction() {
  return runAction(({ db, ctx }) => removeRecipient(db, ctx));
}

