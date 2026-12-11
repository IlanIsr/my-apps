import { describe, expect, it } from "vitest";

import { type ProductLite, nameSimilarity, productDuplicates, productPairKey } from "@/domain/products";

const p = (id: string, name: string, over: Partial<ProductLite> = {}): ProductLite => ({ id, name, barcodes: [], groupId: null, ...over });

describe("product duplicates (spec §16.6, legacy detector kept)", () => {
  it("alike names are suggested, best first; never merged automatically", () => {
    expect(nameSimilarity("Lait Tnuva 3%", "lait tnuva 3 %")).toBe(1);
    expect(nameSimilarity("Bamba", "Bisli")).toBeLessThan(0.7);
    const s = productDuplicates([p("a", "Houmous Tsabar"), p("b", "Houmous Tsabar 400g"), p("c", "Pain")], new Set());
    expect(s.map((x) => [x.keepId, x.dropId])).toEqual([["a", "b"]]);
  });

  it("rejected pairs, two different barcodes and declared equivalents are never suggested", () => {
    const a = p("a", "Houmous Tsabar");
    const b = p("b", "Houmous Tsabar 400g");
    expect(productDuplicates([a, b], new Set([productPairKey("b", "a")]))).toEqual([]);
    expect(productDuplicates([{ ...a, barcodes: ["111"] }, { ...b, barcodes: ["222"] }], new Set())).toEqual([]);
    expect(productDuplicates([{ ...a, groupId: "g" }, { ...b, groupId: "g" }], new Set())).toEqual([]);
  });

  it("the same barcode is always a suggestion, whatever the names", () => {
    expect(productDuplicates([p("a", "Coca", { barcodes: ["7290000"] }), p("b", "קוקה קולה", { barcodes: ["7290000"] })], new Set()).map((x) => x.reason)).toEqual(["barcode"]);
  });
});
