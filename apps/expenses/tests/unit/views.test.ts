import { describe, expect, it } from "vitest";

import { resolveRange } from "@/domain/views";

describe("saved view ranges", () => {
  const fixed = { from: "2026-09-01", to: "2026-09-30" };
  it("relative ranges follow today; a fixed range never moves", () => {
    expect(resolveRange("cur", "2026-11-18", fixed)).toEqual({ from: "2026-11-01", to: "2026-11-18" });
    expect(resolveRange("last30", "2026-11-18", fixed)).toEqual({ from: "2026-10-20", to: "2026-11-18" });
    expect(resolveRange("w12", "2026-11-18", fixed)).toEqual({ from: "2026-08-27", to: "2026-11-18" });
    expect(resolveRange("all", "2026-11-18", fixed)).toEqual({ from: null, to: null });
    expect(resolveRange("fixed", "2027-03-01", fixed)).toEqual(fixed);
  });
});
