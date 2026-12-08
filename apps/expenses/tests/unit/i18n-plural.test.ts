/**
 * I18N-001 — every count string of the V1 dictionaries (FR / EN / HE) renders
 * for 0, 1, 2 and 5 with no syntax left over, and no « (s) » shortcut is left.
 */
import { describe, expect, it } from "vitest";

import { type Locale, plural } from "@/domain/format";

const modules = import.meta.glob("../../i18n/v1/*.ts", { eager: true }) as Record<string, Record<string, unknown>>;

function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
  return out;
}

describe("V1 dictionaries: plural forms", () => {
  for (const [path, mod] of Object.entries(modules)) {
    const locale = (/\/(fr|en|he)(-|\.)/.exec(path)?.[1] ?? null) as Locale | null;
    if (!locale) continue;
    it(path.split("/").pop()!, () => {
      const all = strings(mod);
      for (const s of all.filter((x) => x.includes("plural,"))) {
        for (const n of [0, 1, 2, 5]) {
          const r = plural(s, { n, shown: n, total: 9, name: "X", names: "X", list: "2026-11", target: "Y", source: "Z", month: "novembre 2026", max: 3, day: 5, date: "8 déc." }, locale);
          expect(r, `${s} (${n})`).not.toMatch(/plural,|[{}]/);
          // (an exact branch, « =0 {même jour} », or a Hebrew singular may word the number)
          if (s.includes("#") && !s.includes(`=${n} {`) && !(locale === "he" && n === 1)) expect(r).toContain(String(n));
        }
      }
      if (locale !== "he") expect(all.filter((x) => /\{n\}[^"]*\(s\)/.test(x))).toEqual([]);
    });
  }
});
