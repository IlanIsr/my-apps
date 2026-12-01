/**
 * Business dates. Client-safe, pure.
 *
 * A business date is a date-only string `YYYY-MM-DD` in the user's financial
 * calendar (Asia/Jerusalem, DECISIONS T-003); a month is `YYYY-MM`. All
 * arithmetic goes through a day number (days since 1970-01-01 in the
 * proleptic Gregorian calendar), never through `Date` + a time zone, so a
 * date can never shift by a UTC conversion or a daylight-saving change.
 * Only `todayIn` reads the clock, and it takes the instant as a parameter.
 */

export type IsoDate = string;
export type IsoMonth = string;

export const FINANCIAL_TIME_ZONE = "Asia/Jerusalem";

export class DateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DateError";
  }
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function monthLength(y: number, m: number): number {
  return m === 2 ? (isLeap(y) ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31;
}

function parts(date: IsoDate): [number, number, number] {
  const match = DATE_RE.exec(date);
  if (!match) throw new DateError(`not an ISO date: ${date}`);
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > monthLength(y, m)) {
    throw new DateError(`not a calendar date: ${date}`);
  }
  return [y, m, d];
}

function monthParts(month: IsoMonth): [number, number] {
  const match = MONTH_RE.exec(month);
  if (!match) throw new DateError(`not an ISO month: ${month}`);
  const y = Number(match[1]);
  const m = Number(match[2]);
  if (m < 1 || m > 12) throw new DateError(`not a month: ${month}`);
  return [y, m];
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const fmt = (y: number, m: number, d: number) => `${String(y).padStart(4, "0")}-${pad2(m)}-${pad2(d)}`;

/** Days since 1970-01-01 (Howard Hinnant's days_from_civil). */
function toDayNumber(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function fromDayNumber(z: number): IsoDate {
  const zz = z + 719468;
  const era = Math.floor(zz / 146097);
  const doe = zz - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  return fmt(y, m, d);
}

export function isIsoDate(value: string): boolean {
  try {
    parts(value);
    return true;
  } catch {
    return false;
  }
}

export function isIsoMonth(value: string): boolean {
  try {
    monthParts(value);
    return true;
  } catch {
    return false;
  }
}

/** Validates and returns the date (throws `DateError`). */
export function parseIsoDate(value: string): IsoDate {
  parts(value);
  return value;
}

export function dayNumber(date: IsoDate): number {
  return toDayNumber(...parts(date));
}

export function fromDay(n: number): IsoDate {
  return fromDayNumber(n);
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return fromDayNumber(dayNumber(date) + days);
}

/** `b − a` in days. */
export function daysBetween(a: IsoDate, b: IsoDate): number {
  return dayNumber(b) - dayNumber(a);
}

export function compareDates(a: IsoDate, b: IsoDate): number {
  return a < b ? -1 : a > b ? 1 : 0; // ISO strings sort chronologically
}

/** 1 = Monday … 7 = Sunday. */
export function isoWeekday(date: IsoDate): number {
  const n = dayNumber(date); // 1970-01-01 was a Thursday (4)
  return ((((n + 3) % 7) + 7) % 7) + 1;
}

export function monthOf(date: IsoDate): IsoMonth {
  parts(date);
  return date.slice(0, 7);
}

export function dayOfMonth(date: IsoDate): number {
  return parts(date)[2];
}

export function daysInMonth(month: IsoMonth): number {
  return monthLength(...monthParts(month));
}

export function monthStart(month: IsoMonth): IsoDate {
  const [y, m] = monthParts(month);
  return fmt(y, m, 1);
}

export function monthEnd(month: IsoMonth): IsoDate {
  const [y, m] = monthParts(month);
  return fmt(y, m, monthLength(y, m));
}

export function shiftMonth(month: IsoMonth, delta: number): IsoMonth {
  const [y, m] = monthParts(month);
  const index = y * 12 + (m - 1) + delta;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${pad2((index % 12) + 1)}`;
}

/** `b − a` in months. */
export function monthsBetween(a: IsoMonth, b: IsoMonth): number {
  const [ya, ma] = monthParts(a);
  const [yb, mb] = monthParts(b);
  return yb * 12 + mb - (ya * 12 + ma);
}

/**
 * Adds months keeping the day of month, clamped to the target month's last
 * day (31 Jan + 1 month = 28/29 Feb). This is the recurrence policy for
 * monthly rules (documented in ACCOUNTING.md); the original anchor day is
 * kept by the caller so 31 Jan → 28 Feb → 31 Mar, not 28 Mar.
 */
export function addMonthsClamped(date: IsoDate, months: number): IsoDate {
  const [y, m, d] = parts(date);
  const target = shiftMonth(fmt(y, m, 1).slice(0, 7), months);
  const [ty, tm] = monthParts(target);
  return fmt(ty, tm, Math.min(d, monthLength(ty, tm)));
}

/** Today's business date in a time zone, at instant `now`. */
export function todayIn(timeZone: string, now: Date): IsoDate {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** Today's date in the financial calendar (Asia/Jerusalem). */
export function financialToday(now: Date = new Date()): IsoDate {
  return todayIn(FINANCIAL_TIME_ZONE, now);
}
