/**
 * Exports (spec §38): cells safe for spreadsheets and CSV text. Pure.
 *
 * Formula injection (CSV / spreadsheet): a text cell starting with = + − @
 * TAB or CR is prefixed with an apostrophe, so no spreadsheet evaluates it.
 * Amounts are never text cells: they stay exact (integer agorot, and a
 * decimal string / number of shekels made from it).
 */
import type { Agorot } from "./money";

const DANGEROUS = /^[=+\-@\t\r−]/;

/** A user / statement text made safe for a spreadsheet cell. */
export function safeText(s: string | null | undefined): string {
  if (s === null || s === undefined) return "";
  return DANGEROUS.test(s) ? `'${s}` : s;
}

/** Exact shekels as a decimal string ("−12.50" uses "-"): built from agorot, never from a float. */
export function shekels(a: Agorot): string {
  const neg = a < 0;
  const abs = Math.abs(a);
  return `${neg ? "-" : ""}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export type CsvCell = string | number | null;

/** RFC 4180 CSV (CRLF, quotes doubled), with a UTF-8 BOM so spreadsheets read Hebrew correctly. */
export function toCsv(header: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  const cell = (v: CsvCell) => {
    const s = v === null ? "" : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `\uFEFF${[header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}
