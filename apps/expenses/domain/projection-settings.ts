/**
 * Projection assumptions (O-004, approved 2026-12-02): the single source of
 * the defaults and their validation, used by the projection engine (Phase 9)
 * for the screen, reports, CLI and exports alike. Stored per user in the
 * preferences (`projection`), edited in Settings › Projections — never
 * hard-coded in a presentation component. Archived reports keep the
 * assumptions they were computed with (snapshot), they are not recomputed.
 *
 * Percentages are whole numbers (−99..99): `variable` applies to variable
 * expenses vs history, `incomeGrowth` to unconfirmed income only; fixed
 * expenses, loan payments and known instalments never depend on the
 * scenario. `oneOffThreshold` (agorot) is the non-recurring expense size
 * excluded from the history average when `excludeOneOff` is on.
 */
import { z } from "zod";

const pct = z.int().min(-99).max(99);
const byScenario = (o: number, r: number, c: number) =>
  z.object({ optimistic: pct.default(o), realistic: pct.default(r), conservative: pct.default(c) }).strict().prefault({});

export const SCENARIOS = ["optimistic", "realistic", "conservative"] as const;
export type Scenario = (typeof SCENARIOS)[number];

export const projectionSettingsSchema = z
  .object({
    horizon: z.union([z.literal(3), z.literal(6), z.literal(12)]).default(6),
    scenario: z.enum(SCENARIOS).default("realistic"),
    /** avg3 / avg6: average of the last 3 / 6 complete months; med3: median of the last 3. */
    method: z.enum(["avg3", "avg6", "med3"]).default("avg3"),
    /** Off by default (D-022): no ordinary expense is left out on its amount alone unless the user asks. */
    excludeOneOff: z.boolean().default(false),
    oneOffThreshold: z.int().min(0).max(100_000_000).default(50_000),
    variable: byScenario(-8, 0, 12),
    incomeGrowth: byScenario(2, 0, -5),
    history: z
      .object({ minMonths: z.int().min(1).max(24).default(2), partial: z.enum(["exclude", "prorata"]).default("exclude") })
      .strict()
      .prefault({}),
  })
  .strict();

export type ProjectionSettings = z.output<typeof projectionSettingsSchema>;

export const PROJECTION_DEFAULTS: ProjectionSettings = projectionSettingsSchema.parse({});
