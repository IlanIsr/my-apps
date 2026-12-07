import { describe, expect, it } from "vitest";

import { v1Equivalent } from "@/lib/v1-routes";

describe("legacy page → V1 page (UI-004)", () => {
  it("every legacy section has its V1 home; anything else opens the statistics", () => {
    expect(v1Equivalent("/")).toBe("/statistics");
    expect(v1Equivalent("/stats")).toBe("/statistics");
    expect(v1Equivalent("/goals")).toBe("/statistics/budgets");
    expect(v1Equivalent("/categories/")).toBe("/settings/categories");
    expect(v1Equivalent("/import")).toBe("/transactions/imports/new");
    expect(v1Equivalent("/receipts/abc/edit")).toBe("/commerce/stores");
    expect(v1Equivalent("/stores")).toBe("/commerce/stores");
    expect(v1Equivalent("/products/duplicates")).toBe("/commerce/products");
    expect(v1Equivalent("/shopping")).toBe("/commerce/shopping");
    expect(v1Equivalent("/statsx")).toBe("/statistics");
  });
});
