import { readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { legacyRedirect, v1Equivalent } from "@/lib/v1-routes";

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

/**
 * Phase 13 — the UI switch (T-008): with V1 in production, no page of the previous application is ever run; each one
 * leads to its V1 replacement. Temporary redirects (307): a rollback to the previous application must not find
 * browsers holding a permanent redirect.
 */
describe("Phase 13 — every page of the previous application redirects to V1", () => {
  const legacyPages = readdirSync(new URL("../../app/(legacy)", import.meta.url), { recursive: true, encoding: "utf8" })
    .filter((f) => /(^|\/)(page\.tsx|route\.ts)$/.test(f) && !f.startsWith("sign-in"))
    .map((f) => `/${f.replace(/\/?(page\.tsx|route\.ts)$/, "")}`.replace(/\[[^\]]+\]/g, "x").replace(/\/$/, "") || "/");

  it("each legacy page and route (home page included) has a V1 destination", () => {
    expect(legacyPages.length).toBeGreaterThan(10);
    for (const path of legacyPages) expect(legacyRedirect(path), path).toMatch(/^\/(statistics|settings|transactions|commerce)/);
    expect(legacyRedirect("/")).toBe("/statistics");
    expect(legacyRedirect("/export")).toBe("/settings/data");
    expect(legacyRedirect("/receipts/x/edit")).toBe("/commerce/stores");
  });

  it("V1 pages, the API, the sign-in page and the report links are never redirected", () => {
    for (const path of ["/statistics", "/statistics/budgets", "/transactions", "/transactions/imports", "/commerce/products", "/commerce/stores", "/settings/categories", "/settings/data", "/review", "/r/abc", "/sign-in", "/sign-in/factor-one", "/api/exports", "/api/jobs/run", "/storesx"]) {
      expect(legacyRedirect(path), path).toBeNull();
    }
  });
});
