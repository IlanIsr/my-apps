/**
 * Display formatting (design README "Numbers and dates", handoff §2.4).
 * Client-safe, pure. One formatter for UI, exports, reports and emails.
 *
 * - Money: ILS, `Intl.NumberFormat` per locale (fr-FR, en-IL, he-IL); the
 *   true minus sign (U+2212) before the amount; bidi control marks removed
 *   (the UI isolates amounts left-to-right instead).
 * - Percentages: no decimals unless under 10 %.
 * - Dates: business dates are rendered from their Y-M-D parts in UTC, so a
 *   date never shifts through the viewer's time zone.
 */

import type { Agorot } from "./money";
import type { IsoDate, IsoMonth } from "./dates";

export type Locale = "fr" | "en" | "he";

export const LOCALE_TAG: Record<Locale, string> = { fr: "fr-FR", en: "en-IL", he: "he-IL" };

const BIDI = /[‎‏؜‪-‮⁦-⁩]/g;
const MINUS = "−";

const moneyFormats = new Map<string, Intl.NumberFormat>();
function moneyFormat(locale: Locale, whole: boolean): Intl.NumberFormat {
  const key = `${locale}:${whole}`;
  let f = moneyFormats.get(key);
  if (!f) {
    f = new Intl.NumberFormat(LOCALE_TAG[locale], {
      style: "currency",
      currency: "ILS",
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: whole ? 0 : 2,
      signDisplay: "never",
    });
    moneyFormats.set(key, f);
  }
  return f;
}

export interface MoneyOptions {
  /** `always`: +10,00 ₪ / −10,00 ₪ (mixed lists); default: − only for negatives. */
  sign?: "auto" | "always";
  /** Round to the whole shekel (KPIs, charts). */
  whole?: boolean;
}

export function formatMoney(amount: Agorot, locale: Locale, opts: MoneyOptions = {}): string {
  const abs = Math.abs(amount);
  const whole = opts.whole ?? false;
  // exact decimal string for the formatter (avoids float division artefacts on large values)
  const value = whole ? Math.round(abs / 100) : abs / 100;
  const isZero = whole ? value === 0 : abs === 0;
  let body = moneyFormat(locale, whole)
    .format(whole ? value : Number(`${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`))
    .replace(BIDI, "");
  if (locale === "he") body = body.replace(/^₪\s?(.*)$/, "$1 ₪"); // he-IL may lead with the symbol in some ICU builds
  if (isZero) return body;
  if (amount < 0) return MINUS + body;
  return opts.sign === "always" ? `+${body}` : body;
}

export interface PercentOptions {
  sign?: "auto" | "always";
}

/** `ratio` is a fraction (0.12 = 12 %). */
export function formatPercent(ratio: number, locale: Locale, opts: PercentOptions = {}): string {
  const abs = Math.abs(ratio);
  const digits = abs < 0.1 && abs !== 0 ? 1 : 0;
  let body = new Intl.NumberFormat(LOCALE_TAG[locale], {
    style: "percent",
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
    signDisplay: "never",
  })
    .format(abs)
    .replace(BIDI, "");
  if (locale === "fr") body = body.replace(/\s%$/, " %");
  if (locale !== "fr") body = body.replace(/\s%$/, "%");
  if (ratio < 0 && body.replace(/[^0-9]/g, "").replace(/^0+/, "") !== "") return MINUS + body;
  return opts.sign === "always" && ratio > 0 ? `+${body}` : body;
}

function utcDate(date: IsoDate): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d));
}

export interface DayOptions {
  /** Today's business date: the year is shown only when it differs. */
  today: IsoDate;
  /** Always show the year. */
  year?: boolean;
  weekday?: boolean;
}

export function formatDay(date: IsoDate, locale: Locale, opts: DayOptions): string {
  const showYear = opts.year || date.slice(0, 4) !== opts.today.slice(0, 4);
  return new Intl.DateTimeFormat(LOCALE_TAG[locale], {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    ...(showYear ? { year: "numeric" } : {}),
    ...(opts.weekday ? { weekday: "short" } : {}),
  })
    .format(utcDate(date))
    .replace(BIDI, "");
}

export function formatMonth(month: IsoMonth, locale: Locale): string {
  return new Intl.DateTimeFormat(LOCALE_TAG[locale], { timeZone: "UTC", month: "long", year: "numeric" })
    .format(utcDate(`${month}-01`))
    .replace(BIDI, "");
}

/**
 * Fills a UI string's placeholders with counts and names, with plural forms
 * chosen by the language's rules (I18N-001): `{n}` is the value;
 * `{n, plural, one {opération} other {opérations}}` picks a branch by
 * `Intl.PluralRules` (French counts 0 and 1 as singular, English 1 only,
 * Hebrew has its own `two`), `=0 {…}` matches an exact value first, and `#`
 * inside a branch is the number. Pure.
 */
export function plural(template: string, values: Record<string, number | string>, locale: Locale): string {
  const rules = new Intl.PluralRules(LOCALE_TAG[locale]);
  let out = "";
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf("{", i);
    if (open < 0) {
      out += template.slice(i);
      break;
    }
    out += template.slice(i, open);
    // the matching brace (branches nest one level)
    let depth = 0;
    let close = open;
    for (; close < template.length; close++) {
      if (template[close] === "{") depth++;
      else if (template[close] === "}" && --depth === 0) break;
    }
    const body = template.slice(open + 1, close);
    const m = /^\s*(\w+)\s*,\s*plural\s*,(.*)$/s.exec(body);
    if (!m) {
      const key = body.trim();
      out += key in values ? String(values[key]) : `{${body}}`;
    } else {
      const v = values[m[1]!];
      const n = typeof v === "number" ? v : Number(v);
      const branches = new Map<string, string>();
      // (a branch may hold other placeholders, one level deep: « {name} »)
      for (const b of m[2]!.matchAll(/(=\d+|zero|one|two|few|many|other)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)) branches.set(b[1]!, b[2]!);
      const branch = branches.get(`=${n}`) ?? branches.get(rules.select(n)) ?? branches.get("other") ?? "";
      out += plural(branch.replace(/#/g, String(v)), values, locale);
    }
    i = close + 1;
  }
  return out;
}

/**
 * Text read from a file (a statement cell) that looks like an amount:
 * digits with optional thousands separators, decimals, sign or currency —
 * not a date. Such cells are masked when privacy is on (QA11-01).
 */
export function looksLikeAmount(text: string): boolean {
  const s = text.trim();
  if (!s || !/\d/.test(s)) return false;
  if (/^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/.test(s)) return false; // a date
  return /^[-+−(]?\s*[₪$€£]?\s*[-+−]?\s*\d{1,3}(?:[,.\s\u00a0\u202f']\d{3})*(?:[.,]\d{1,2})?\s*[₪$€£]?\s*[-+−)]?$|^[-+−(]?\s*[₪$€£]?\s*[-+−]?\d+(?:[.,]\d{1,2})?\s*[₪$€£]?\s*[-+−)]?$/.test(s);
}

const sameName = (a: string, b: string) => {
  const fold = (x: string) => x.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  return fold(a) === fold(b);
};

/**
 * A merchant and one of its stores, shown together (REAL-031): « Merchant · Store », and the name once when the
 * store bears its merchant's name. Presentation only — the two records and their relationship are untouched.
 */
export function merchantStoreLabel(merchant: string | null | undefined, store: string | null | undefined): string | null {
  const m = merchant?.trim() || null;
  const s = store?.trim() || null;
  if (!m) return s;
  if (!s || sameName(m, s)) return m;
  return `${m} · ${s}`;
}
