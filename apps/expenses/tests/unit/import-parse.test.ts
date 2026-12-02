import { describe, expect, it } from "vitest";

import { decodeStatement, findHeaderRow, guessMapping, normalizeRows, parseAmountText, parseCsv, parseDateCell, parseInstallment } from "@/domain/imports/parse";

const enc = (s: string) => new TextEncoder().encode(s);
/** "תאריך" in Windows-1255 (Hebrew letters 0xE0–0xFA). */
const cp1255 = (s: string) => Uint8Array.from([...s].map((ch) => (ch >= "א" && ch <= "ת" ? 0xe0 + ch.charCodeAt(0) - 0x5d0 : ch.charCodeAt(0))));

describe("decoding a statement file", () => {
  it("UTF-8 with or without BOM; Windows-1255 when the bytes are not valid UTF-8", () => {
    expect(decodeStatement(enc("﻿תאריך,סכום"))).toEqual({ text: "תאריך,סכום", encoding: "utf-8" });
    expect(decodeStatement(enc("date;amount"))).toEqual({ text: "date;amount", encoding: "utf-8" });
    expect(decodeStatement(cp1255("תאריך,סכום"))).toEqual({ text: "תאריך,סכום", encoding: "windows-1255" });
  });
});

describe("CSV", () => {
  it("quotes, escaped quotes, ; or tab delimiters, blank lines dropped", () => {
    expect(parseCsv('a;b\n"x;1";"say ""hi"""\n\n')).toEqual([
      ["a", "b"],
      ["x;1", 'say "hi"'],
    ]);
    expect(parseCsv("a\tb\r\n1\t2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
});

describe("exact amounts and dates", () => {
  it("amount text → agorot with its sign, never through a float", () => {
    expect(parseAmountText("1,234.50")).toBe(123450);
    expect(parseAmountText("1.234,50")).toBe(123450);
    expect(parseAmountText("₪ -12.30")).toBe(-1230);
    expect(parseAmountText("12.30-")).toBe(-1230);
    expect(parseAmountText("(12.30)")).toBe(-1230);
    expect(parseAmountText("0.1")).toBe(10);
    expect(parseAmountText("19.999")).toBeNull();
    expect(parseAmountText("")).toBeNull();
    expect(parseAmountText("abc")).toBeNull();
  });
  it("dates: dd/mm/yyyy, dd.mm.yy, ISO, spreadsheet dates; impossible dates refused", () => {
    expect(parseDateCell("05/11/2026")).toBe("2026-11-05");
    expect(parseDateCell("5.11.26")).toBe("2026-11-05");
    expect(parseDateCell("2026-11-05")).toBe("2026-11-05");
    expect(parseDateCell(new Date(Date.UTC(2026, 10, 5)))).toBe("2026-11-05");
    expect(parseDateCell("31/02/2026")).toBeNull();
  });
  it("instalment details: « תשלום 2 מתוך 6 », « 2/6 », « 2 sur 6 »", () => {
    expect(parseInstallment("תשלום 2 מתוך 6")).toEqual({ k: 2, n: 6 });
    expect(parseInstallment("FRIGO 2/6")).toEqual({ k: 2, n: 6 });
    expect(parseInstallment("échéance 2 sur 6")).toEqual({ k: 2, n: 6 });
    expect(parseInstallment("12/2026")).toBeNull();
  });
});

describe("headers and mapping (Hebrew, French, English)", () => {
  const card = ["תאריך עסקה", "שם בית העסק", "קטגוריה", "סכום חיוב", "תאריך חיוב", "פירוט נוסף"];
  const bank = ["תאריך", "תאריך ערך", "תיאור", "אסמכתא", "חובה", "זכות", "יתרה"];
  it("the header row is the first naming a date and an amount (or debit/credit)", () => {
    expect(findHeaderRow([["פירוט עסקאות"], [""], bank, ["01/11/2026"]])).toBe(2);
  });
  it("card statements: one signed amount; bank statements: debit and credit columns", () => {
    expect(guessMapping(card)).toMatchObject({ date: 0, description: 1, category: 2, amount: 3, chargeDate: 4, details: 5, debit: -1, credit: -1 });
    expect(guessMapping(bank)).toMatchObject({ date: 0, chargeDate: 1, description: 2, reference: 3, debit: 4, credit: 5, amount: -1 });
    expect(guessMapping(["Date", "Libellé", "Débit", "Crédit"])).toMatchObject({ date: 0, description: 1, debit: 2, credit: 3 });
  });
});

describe("normalising rows", () => {
  it("card: a purchase is money out (negative), a credit is in; raw cells are kept", () => {
    const rows = [
      ["01/11/2026", "SHUFERSAL", "מזון", "120.50", "10/12/2026", ""],
      ["03/11/2026", "SHUFERSAL", "מזון", "-20", "10/12/2026", "זיכוי"],
      ["", "סה״כ", "", "100.50", "", ""],
    ];
    const r = normalizeRows(rows, { date: 0, description: 1, category: 2, amount: 3, chargeDate: 4, details: 5, debit: -1, credit: -1, reference: -1 }, "card");
    expect(r.lines.map((l) => [l.row, l.date, l.amount, l.chargeDate, l.category])).toEqual([
      [1, "2026-11-01", -12050, "2026-12-10", "מזון"],
      [2, "2026-11-03", 2000, "2026-12-10", "מזון"],
    ]);
    expect(r.lines[0]!.raw).toEqual(rows[0]);
    // a summary line without a date is reported, never imported silently
    expect(r.skipped).toEqual([{ row: 3, reason: "date" }]);
  });
  it("bank: credit − debit; both empty or both set is an error to review", () => {
    const rows = [
      ["01/11/2026", "", "משכורת", "123", "", "9,000.00"],
      ["02/11/2026", "", "ישראכרט", "124", "1,532.40", ""],
      ["03/11/2026", "", "?", "125", "", ""],
    ];
    const r = normalizeRows(rows, { date: 0, chargeDate: 1, description: 2, reference: 3, debit: 4, credit: 5, amount: -1, category: -1, details: -1 }, "bank");
    expect(r.lines.map((l) => [l.amount, l.reference])).toEqual([
      [900000, "123"],
      [-153240, "124"],
    ]);
    expect(r.skipped).toEqual([{ row: 3, reason: "amount" }]);
  });
});
