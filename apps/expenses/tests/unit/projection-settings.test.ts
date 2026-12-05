import { describe, expect, it } from "vitest";

import { DEFAULT_PREFERENCES, preferencesSchema } from "@/domain/preferences";
import { PROJECTION_DEFAULTS, projectionSettingsSchema } from "@/domain/projection-settings";

describe("projection settings (O-004, centralised)", () => {
  it("defaults follow the validated design, one-off exclusion off (D-023)", () => {
    expect(PROJECTION_DEFAULTS).toEqual({
      horizon: 6,
      scenario: "realistic",
      method: "avg3",
      excludeOneOff: false,
      oneOffThreshold: 50_000,
      variable: { optimistic: -8, realistic: 0, conservative: 12 },
      incomeGrowth: { optimistic: 2, realistic: 0, conservative: -5 },
      history: { minMonths: 2, partial: "exclude" },
    });
  });

  it("are part of the user's preferences (configurable per user), defaults filled in", () => {
    expect(DEFAULT_PREFERENCES.projection).toEqual(PROJECTION_DEFAULTS);
    const p = preferencesSchema.parse({ projection: { horizon: 12, variable: { conservative: 20 } } });
    expect(p.projection.horizon).toBe(12);
    expect(p.projection.variable).toEqual({ optimistic: -8, realistic: 0, conservative: 20 });
  });

  it("percentages are whole numbers from −99 to 99; horizon 3 / 6 / 12; methods avg3 / avg6 / med3", () => {
    for (const bad of [{ variable: { realistic: 100 } }, { variable: { realistic: 1.5 } }, { incomeGrowth: { optimistic: -100 } }, { horizon: 9 }, { method: "avg12" }, { history: { minMonths: 0 } }]) {
      expect(projectionSettingsSchema.safeParse(bad).success).toBe(false);
    }
  });
});
