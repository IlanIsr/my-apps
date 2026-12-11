import { describe, expect, it } from "vitest";

import { plural } from "@/domain/format";

describe("plural (I18N-001)", () => {
  const fr = "{shown, plural, one {# opération affichée} other {# opérations affichées}} sur {total}";
  it("French: 0 and 1 singular, 2+ plural; names kept", () => {
    expect(plural(fr, { shown: 1, total: 1 }, "fr")).toBe("1 opération affichée sur 1");
    expect(plural(fr, { shown: 0, total: 3 }, "fr")).toBe("0 opération affichée sur 3");
    expect(plural(fr, { shown: 2, total: 9 }, "fr")).toBe("2 opérations affichées sur 9");
  });
  it("English: 1 singular, 0 and 2+ plural; exact matches first", () => {
    const en = "{n, plural, =0 {no operation} one {# operation} other {# operations}}";
    expect(plural(en, { n: 0 }, "en")).toBe("no operation");
    expect(plural(en, { n: 1 }, "en")).toBe("1 operation");
    expect(plural(en, { n: 5 }, "en")).toBe("5 operations");
  });
  it("Hebrew: one / two / other", () => {
    const he = "{n, plural, one {פעולה אחת} two {שתי פעולות} other {# פעולות}}";
    expect(plural(he, { n: 1 }, "he")).toBe("פעולה אחת");
    expect(plural(he, { n: 2 }, "he")).toBe("שתי פעולות");
    expect(plural(he, { n: 7 }, "he")).toBe("7 פעולות");
  });
  it("plain placeholders and unknown ones", () => {
    expect(plural("{n} · « {name} »", { n: 3, name: "Lait" }, "fr")).toBe("3 · « Lait »");
    expect(plural("{x}", {}, "fr")).toBe("{x}");
  });
  it("a branch may hold other placeholders", () => {
    const t = "{n, plural, one {# transaction affichera « {name} »} other {# transactions afficheront « {name} »}}";
    expect(plural(t, { n: 1, name: "Lait" }, "fr")).toBe("1 transaction affichera « Lait »");
    expect(plural(t, { n: 3, name: "Lait" }, "fr")).toBe("3 transactions afficheront « Lait »");
  });
});
