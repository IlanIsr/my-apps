/**
 * Deferred card debits (spec §11.4, approved): a card has a debit day
 * 1–31; purchases are debited on that day of the following month, clamped
 * to the month's last day when the month is shorter. The configured day is
 * the anchor: it is never replaced by a clamped date (31 → 28 Feb → 31 Mar).
 */
import { type IsoDate, monthEnd, monthOf, shiftMonth } from "./dates";

export const DEBIT_DAY_MIN = 1;
export const DEBIT_DAY_MAX = 31;

export function isDebitDay(day: number): boolean {
  return Number.isInteger(day) && day >= DEBIT_DAY_MIN && day <= DEBIT_DAY_MAX;
}

/** Estimated debit date of a purchase on a deferred card. */
export function deferredDebitDate(purchase: IsoDate, debitDay: number): IsoDate {
  if (!isDebitDay(debitDay)) throw new RangeError(`debit day ${debitDay} outside ${DEBIT_DAY_MIN}–${DEBIT_DAY_MAX}`);
  const end = monthEnd(shiftMonth(monthOf(purchase), 1));
  const last = Number(end.slice(8));
  return `${end.slice(0, 8)}${String(Math.min(debitDay, last)).padStart(2, "0")}`;
}
