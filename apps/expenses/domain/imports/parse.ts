/**
 * Statement files → normalised lines (spec §20.1, DECISIONS D-018).
 * Client-safe, pure, exact: amounts are parsed from their text into integer
 * agorot (never through a float), dates are validated calendar dates, and
 * every line keeps its raw cells. Reuses and hardens the legacy parsers
 * (`lib/expense-logic.ts`: CSV, header detection, column hints).
 *
 * Sign convention of a normalised line: money **into** the statement's
 * account or card is positive, money out is negative. A card export's single
 * amount column is a charge (positive = purchase), so it is negated; a bank
 * export's single amount column is already signed; debit / credit columns
 * give credit − debit.
 */

import { type IsoDate, isIsoDate } from "../dates";
import { type Agorot } from "../money";

export type SourceKind = "bank" | "card";

/** Bytes → text: UTF-8 (BOM or valid), else Windows-1255 (Hebrew legacy exports). */
export function decodeStatement(bytes: Uint8Array): { text: string; encoding: "utf-8" | "windows-1255" } {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text: text.replace(/^\uFEFF/, ""), encoding: "utf-8" };
  } catch {
    return { text: new TextDecoder("windows-1255").decode(bytes), encoding: "windows-1255" };
  }
}

/** A CSV file → rows of cells (quotes, `,` / `;` / tab detected on the first line); blank rows dropped. */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = [",", ";", "\t"].reduce((best, d) => (firstLine.split(d).length > firstLine.split(best).length ? d : best));
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

/**
 * Amount text → signed agorot, exactly. Accepts « 1,234.50 », « 1.234,50 »,
 * « ₪ -12.30 », « 12.30- », « (12.30) ». More than two decimals, or no
 * digit, → null (never rounded silently).
 */
export function parseAmountText(raw: string | number | null | undefined): Agorot | null {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[\s  ₪$€]|ILS|NIS/gi, "").replace(/[−‒–]/g, "-");
  if (s.endsWith("-")) {
    negative = !negative;
    s = s.slice(0, -1);
  }
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith("+")) s = s.slice(1);
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  const seps = [...s.matchAll(/[.,]/g)].map((x) => x.index!);
  let int = s;
  let dec = "";
  if (seps.length) {
    const last = seps.at(-1)!;
    const tail = s.slice(last + 1);
    if (tail.length === 1 || tail.length === 2) {
      dec = tail;
      int = s.slice(0, last);
    } else if (tail.length === 3) {
      // « 12.345 » alone is ambiguous (decimal or thousands?): refused, as in parseShekels
      if (seps.length === 1) return null;
    } else return null;
  }
  // thousands separators: one character, groups of three, different from the decimal one
  if (/[.,]/.test(int)) {
    const sep = /[.,]/.exec(int)![0];
    if (dec && s[s.length - dec.length - 1] === sep) return null;
    if (!new RegExp(`^\\d{1,3}(\\${sep}\\d{3})+$`).test(int)) return null;
  }
  if (!/^\d+$/.test(int.replace(/[.,]/g, ""))) return null;
  const digits = int.replace(/[.,]/g, "");
  const value = BigInt(digits) * 100n + BigInt(dec.padEnd(2, "0") || "0");
  if (value > 9_000_000_000_000_000n) return null;
  const n = Number(value);
  return negative ? -n : n;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A date cell (text or spreadsheet Date) → `YYYY-MM-DD`, or null. */
export function parseDateCell(value: unknown): IsoDate | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    // spreadsheet dates are calendar days: read in UTC
    const iso = `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
    return isIsoDate(iso) ? iso : null;
  }
  if (typeof value !== "string") return null;
  const text = value.trim();
  let iso: string | null = null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(text);
  if (m) iso = `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`;
  else {
    m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(text);
    if (m) iso = `${m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3])}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`;
  }
  return iso && isIsoDate(iso) ? iso : null;
}

/** « תשלום 2 מתוך 6 », « 2/6 » at the end, « 2 sur 6 », « 2 of 6 » → { k, n }. */
export function parseInstallment(text: string): { k: number; n: number } | null {
  const m = /(\d{1,2})\s*(?:מתוך|sur|of|\/)\s*(\d{1,2})\s*$/.exec(text.trim()) ?? /תשלום\s*(\d{1,2})\s*מתוך\s*(\d{1,2})/.exec(text);
  if (!m) return null;
  const k = Number(m[1]);
  const n = Number(m[2]);
  return k >= 1 && n >= 2 && k <= n && n <= 60 ? { k, n } : null;
}

/** Header hints (lower-cased, partial; an exact match wins). */
export const COLUMN_HINTS = {
  date: ["תאריך עסקה", "תאריך רכישה", "תאריך", "date opération", "date", "transaction date"],
  chargeDate: ["תאריך חיוב", "תאריך ערך", "date de valeur", "date valeur", "date de débit", "value date", "charge date"],
  description: ["שם בית העסק", "שם בית עסק", "בית עסק", "תיאור", "פרטים", "libellé", "commerçant", "description", "merchant", "label"],
  amount: ["סכום חיוב", "סכום לחיוב", "סכום", "montant", "amount"],
  debit: ["חובה", "débit", "debit"],
  credit: ["זכות", "crédit", "credit"],
  category: ["קטגוריה", "catégorie", "category"],
  reference: ["אסמכתא", "מספר שובר", "référence", "reference", "ref"],
  details: ["פירוט נוסף", "הערות", "détails", "details", "notes"],
} as const;

export type MappingField = keyof typeof COLUMN_HINTS;
export type Mapping = Record<MappingField, number>;

function guess(headers: readonly string[], field: MappingField, taken: Set<number>): number {
  const lower = headers.map((h) => h.toLowerCase().trim());
  for (const hint of COLUMN_HINTS[field]) {
    const exact = lower.findIndex((h, i) => h === hint && !taken.has(i));
    if (exact !== -1) return exact;
  }
  for (const hint of COLUMN_HINTS[field]) {
    const i = lower.findIndex((h, j) => h.includes(hint) && !taken.has(j));
    if (i !== -1) return i;
  }
  return -1;
}

/** Proposed mapping (the user reviews it): specific fields first so « תאריך חיוב » is not taken as the date. */
export function guessMapping(headers: readonly string[]): Mapping {
  const taken = new Set<number>();
  const out = {} as Mapping;
  for (const f of ["chargeDate", "date", "debit", "credit", "amount", "category", "reference", "details", "description"] as const) {
    const i = guess(headers, f, taken);
    out[f] = i;
    if (i !== -1) taken.add(i);
  }
  // a « date » header must not be the charge date column
  if (out.date === -1 && out.chargeDate !== -1 && /^(date|תאריך)$/i.test(headers[out.chargeDate]!.trim())) {
    out.date = out.chargeDate;
    out.chargeDate = -1;
  }
  // debit / credit columns replace a single amount
  if (out.debit !== -1 || out.credit !== -1) out.amount = -1;
  return out;
}

/** The header row: the first naming a date and an amount (or a debit / credit), else the first row. */
export function findHeaderRow(rows: readonly unknown[][]): number {
  const i = rows.findIndex((row) => {
    const m = guessMapping(row.map((c) => (typeof c === "string" ? c : "")));
    return m.date !== -1 && (m.amount !== -1 || m.debit !== -1 || m.credit !== -1);
  });
  return Math.max(0, i);
}

/**
 * A workbook's sheets → one grid. An issuer may spread one statement over several sheets with the same columns
 * (for instance domestic and foreign transactions): the rows under the same header row of the other sheets are
 * appended to the first sheet's. A sheet without that header row is not read, and counted — never guessed.
 */
export function mergeSheets(sheets: readonly (readonly unknown[][])[]): { rows: unknown[][]; read: number; ignored: number } {
  const first = sheets[0] ?? [];
  const rows = first.map((r) => [...r]);
  const signature = (r: readonly unknown[]) => {
    const cells = r.map((c) => (typeof c === "string" ? c.trim() : c === null || c === undefined ? "" : String(c)));
    while (cells.length && !cells.at(-1)) cells.pop();
    return cells.join("\u0001");
  };
  const header = first.length ? signature(first[findHeaderRow(first as unknown[][])] ?? []) : "";
  let read = sheets.length ? 1 : 0;
  let ignored = 0;
  for (const sheet of sheets.slice(1)) {
    if (!sheet.some((r) => r.some((c) => c !== null && c !== undefined && String(c).trim()))) continue; // an empty sheet
    const at = header ? sheet.findIndex((r) => signature(r) === header) : -1;
    if (at === -1) {
      ignored++;
      continue;
    }
    read++;
    for (const r of sheet.slice(at + 1)) rows.push([...r]);
  }
  return { rows, read, ignored };
}

export interface StatementLine {
  /** 1-based row in the data (after the header). */
  row: number;
  date: IsoDate;
  /** Card charge / bank value date when the file gives it. */
  chargeDate: IsoDate | null;
  /** Signed agorot: + into the account / card, − out. */
  amount: Agorot;
  description: string;
  details: string;
  category: string;
  reference: string;
  installment: { k: number; n: number } | null;
  /** The original cells, as read. */
  raw: unknown[];
}

export type SkipReason = "date" | "amount" | "description";

const cell = (row: readonly unknown[], i: number) => (i < 0 ? "" : row[i] instanceof Date ? (row[i] as Date).toISOString() : String(row[i] ?? "").trim());

/**
 * Data rows → lines; rows without a valid date or amount are reported (a
 * summary line, a column mapped wrongly) — never dropped silently, never
 * guessed. A zero amount is reported too.
 */
export function normalizeRows(rows: readonly unknown[][], m: Mapping, source: SourceKind): { lines: StatementLine[]; skipped: { row: number; reason: SkipReason }[] } {
  const lines: StatementLine[] = [];
  const skipped: { row: number; reason: SkipReason }[] = [];
  rows.forEach((r, i) => {
    const row = i + 1;
    const date = parseDateCell(m.date < 0 ? null : r[m.date]);
    if (!date) return void skipped.push({ row, reason: "date" });
    let amount: Agorot | null = null;
    if (m.debit >= 0 || m.credit >= 0) {
      const d = m.debit >= 0 && cell(r, m.debit) ? parseAmountText(cell(r, m.debit)) : 0;
      const c = m.credit >= 0 && cell(r, m.credit) ? parseAmountText(cell(r, m.credit)) : 0;
      const both = m.debit >= 0 && m.credit >= 0 && !!cell(r, m.debit) && !!cell(r, m.credit) && d !== 0 && c !== 0;
      if (d !== null && c !== null && !both) amount = Math.abs(c) - Math.abs(d);
    } else if (m.amount >= 0) {
      const v = parseAmountText(cell(r, m.amount));
      if (v !== null) amount = source === "card" ? -v : v;
    }
    if (amount === null || amount === 0) return void skipped.push({ row, reason: "amount" });
    const description = cell(r, m.description);
    if (!description) return void skipped.push({ row, reason: "description" });
    const details = cell(r, m.details);
    lines.push({
      row,
      date,
      chargeDate: m.chargeDate < 0 ? null : parseDateCell(r[m.chargeDate]),
      amount,
      description,
      details,
      category: cell(r, m.category),
      reference: cell(r, m.reference),
      installment: parseInstallment(details) ?? parseInstallment(description),
      raw: [...r],
    });
  });
  return { lines, skipped };
}
