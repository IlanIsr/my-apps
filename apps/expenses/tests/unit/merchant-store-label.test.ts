/**
 * REAL-031 — a merchant and its store are two records; shown together, a store that bears its merchant's name is
 * written once. One formatter for every screen.
 */
import { describe, expect, it } from "vitest";

import { merchantStoreLabel } from "@/domain/format";

describe("merchant and store shown together", () => {
  it("a store named like its merchant is written once — whatever the case, the accents or the spacing", () => {
    expect(merchantStoreLabel("Épicerie du Coin", "Épicerie du Coin")).toBe("Épicerie du Coin");
    expect(merchantStoreLabel("Épicerie du Coin", "  epicerie  du coin ")).toBe("Épicerie du Coin");
    expect(merchantStoreLabel("סופר השכונה", "סופר השכונה")).toBe("סופר השכונה");
  });

  it("a store with its own name follows its merchant; a missing side leaves the other", () => {
    expect(merchantStoreLabel("Épicerie du Coin", "Rue Haute")).toBe("Épicerie du Coin · Rue Haute");
    expect(merchantStoreLabel("Épicerie du Coin", null)).toBe("Épicerie du Coin");
    expect(merchantStoreLabel(null, "Rue Haute")).toBe("Rue Haute");
    expect(merchantStoreLabel(null, null)).toBeNull();
  });
});
