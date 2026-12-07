import { describe, expect, it } from "vitest";

import { safeReturn } from "@/lib/v1/return-to";

describe("UI-018 return to the originating page", () => {
  it("accepts the register and statistics pages of this app with their query", () => {
    expect(safeReturn("/transactions?open=abc&group=day")).toBe("/transactions?open=abc&group=day");
    expect(safeReturn("/transactions")).toBe("/transactions");
    expect(safeReturn("/statistics/finances/accounts?x=1")).toBe("/statistics/finances/accounts?x=1");
  });
  it("refuses anything else: other sites, schemes, protocol-relative, backslashes, other pages", () => {
    for (const bad of [undefined, null, "", "https://evil.example/transactions", "//evil.example/transactions", "/\\evil.example", "javascript:alert(1)", "/settings", "/transactionsX", "transactions"]) expect(safeReturn(bad)).toBeNull();
  });
});
