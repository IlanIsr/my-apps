/**
 * The commit guard of the public repository (`scripts/privacy/`): which lines carry a value of the private data.
 * Every figure here is invented, and the dates sit outside any real period.
 */
import { describe, expect, it } from "vitest";

import { addedLines, amountsOf, datesOf, distinctive, findLeaks, isTestFile, leaksIn } from "@/scripts/privacy/match.mjs";

/** An invented private dataset: a card line bought on 2031-03-14 and charged on 2031-04-10, a salary, a balance. */
const index = {
  pairs: new Map([
    ["2031-03-14", new Set([731_43, 340_00, 463_00])],
    ["2031-04-10", new Set([731_43, 340_00, 463_00, 8_246_57])],
    ["2031-04-01", new Set([61_350_00])],
  ]),
  amounts: new Set([731_43, 340_00, 463_00, 8_246_57, 61_350_00]),
  ids: new Set(["4455667788"]),
  phrases: new Set(["a private sentence about the loan", "user_abcdefghij1234"]),
  secrets: new Set(["s3cr3t-part-of-a-connection"]),
};
const kinds = (text: string, testFile = false) => leaksIn(text, index, { testFile });

describe("privacy guard: reading a line", () => {
  it("reads amounts inside CSV rows and code, where a comma is a separator", () => {
    expect(amountsOf("14/03/2031,SHOP,x,731.43,10/04/2031").decimals).toEqual([731_43]);
    expect(amountsOf('["2031-03-14", 46300, "expected"],').integers).toEqual([46300]);
    expect(amountsOf("total 9,876.54 or 12,50").decimals).toEqual(expect.arrayContaining([9_876_54, 12_50]));
    expect(amountsOf("2031-03-14").integers).toEqual([]);
  });

  it("reads ISO and day-first dates", () => {
    expect(datesOf("from 2031-03-14 to 10/04/2031 and 1.4.31")).toEqual(["2031-03-14", "2031-04-10", "2031-04-01"]);
  });

  it("reads the added lines of a diff with their file and line number", () => {
    const diff = ["+++ b/tests/a.test.ts", "@@ -3,0 +4,2 @@", "+one", "+two", "+++ b/docs/b.md", "@@ -0,0 +9 @@", "+three"].join("\n");
    expect(addedLines(diff)).toEqual([
      { file: "tests/a.test.ts", line: 4, text: "one" },
      { file: "tests/a.test.ts", line: 5, text: "two" },
      { file: "docs/b.md", line: 9, text: "three" },
    ]);
  });
});

describe("privacy guard: what counts as a leak", () => {
  it("a distinctive real amount leaks alone; an invented one does not", () => {
    expect(distinctive(731_43)).toBe(true);
    expect(kinds("x,731.43,y")).toEqual(["amount"]);
    expect(kinds("x,731.44,y")).toEqual([]);
    expect(kinds("the salary of 61,350.00")).toEqual(["amount"]);
  });

  it("in a test file a bare integer is an amount too — agorot, or whole shekels when large", () => {
    expect(kinds("toBe(73143)", true)).toEqual(["amount"]);
    expect(kinds("amount: 61350", true)).toEqual(["amount"]);
    expect(kinds("listen on 73143")).toEqual([]);
    expect(isTestFile("apps/expenses/tests/unit/a.test.ts")).toBe(true);
    expect(isTestFile("apps/expenses/server/imports.ts")).toBe(false);
  });

  it("a real amount next to its date leaks, within three days when the amount is rare", () => {
    expect(kinds('["2031-03-14", 46300, "expected"],')).toEqual(["date with its amount"]);
    expect(kinds('["2031-03-15", 46300, "expected"],')).toEqual([]);
    expect(kinds("13/04/2031,BANK,8246.57")).toEqual(expect.arrayContaining(["date with its amount"]));
  });

  it("a round amount says nothing with one date, and leaks with its purchase day and its charge day", () => {
    expect(distinctive(340_00)).toBe(false);
    expect(kinds('spend("340", "2031-03-14")')).toEqual([]);
    expect(kinds("14/03/2031,SHOP,x,340.00,10/04/2031")).toEqual(["date with its amount"]);
  });

  it("private wording, identifiers, long reference numbers and credentials leak wherever they appear", () => {
    expect(kinds("// A Private Sentence about the loan, reworded nowhere")).toEqual(["private text"]);
    expect(kinds("owner: user_abcdefghij1234")).toEqual(["private text"]);
    expect(kinds("ref 4455667788")).toEqual(["reference number"]);
    expect(kinds("postgres://app:s3cr3t-part-of-a-connection@host/db")).toEqual(["credential"]);
  });

  it("reports where and which kind, never the value", () => {
    const leaks = findLeaks([{ file: "tests/a.test.ts", line: 7, text: "x,731.43,y" }, { file: "tests/a.test.ts", line: 8, text: "x,100.00,y" }], index);
    expect(leaks).toEqual([{ file: "tests/a.test.ts", line: 7, kinds: ["amount"] }]);
    expect(JSON.stringify(leaks)).not.toContain("731");
  });
});
