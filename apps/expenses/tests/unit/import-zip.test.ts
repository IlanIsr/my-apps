import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { ZIP_LIMITS, ZipRejected, checkZip } from "@/domain/imports/zip";

/** Offset of the (last) central directory header. */
const centralDir = (b: Uint8Array) => {
  for (let i = b.length - 4; i >= 0; i--) if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x01 && b[i + 3] === 0x02) return i;
  return -1;
};

const problem = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof ZipRejected ? e.problem : "other";
  }
  return null;
};

describe("XLSX archive limits (D-019)", () => {
  it("accepts a normal workbook-sized archive and reports its real size", () => {
    const z = zipSync({ "xl/worksheets/sheet1.xml": strToU8("<row>1</row>".repeat(1000)), "[Content_Types].xml": strToU8("<Types/>") });
    expect(checkZip(z)).toMatchObject({ entries: 2 });
  });

  it("stops a zip bomb by measuring the real expansion, not the declared size", () => {
    const bomb = zipSync({ "xl/sharedStrings.xml": new Uint8Array(30 * 1024 * 1024) }, { level: 9 });
    expect(bomb.length).toBeLessThan(200_000);
    expect(problem(() => checkZip(bomb))).toBe("expanded");
    // lying about it in the central directory changes nothing
    const lie = bomb.slice();
    const cd = centralDir(lie);
    lie.set([1, 0, 0, 0], cd + 24);
    expect(problem(() => checkZip(lie))).toBe("expanded");
  });

  it("refuses an excessive compression ratio, too many entries, encryption and malformed archives", () => {
    const ratio = zipSync({ "a.xml": new Uint8Array(2 * 1024 * 1024) }, { level: 9 });
    expect(problem(() => checkZip(ratio))).toBe("ratio");
    const many = zipSync(Object.fromEntries(Array.from({ length: ZIP_LIMITS.entries + 1 }, (_, i) => [`f${i}.xml`, strToU8("x")])));
    expect(problem(() => checkZip(many))).toBe("entries");
    const enc = zipSync({ "a.xml": strToU8("hello") });
    enc[6] = enc[6]! | 1; // local header flag
    const cd = centralDir(enc);
    enc[cd + 8] = enc[cd + 8]! | 1;
    expect(problem(() => checkZip(enc))).toBe("encrypted");
    const ok = zipSync({ "a.xml": strToU8("hello world ".repeat(100)) });
    expect(problem(() => checkZip(ok.slice(0, ok.length - 30)))).toBe("malformed");
    expect(problem(() => checkZip(strToU8("PK not a zip at all")))).toBe("malformed");
  });
});
