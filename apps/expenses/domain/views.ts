/**
 * Saved register views (spec §27, SET-15): a relative period is resolved on
 * the day the view is opened ("updates every day"); a fixed range always
 * shows the same dates. Client-safe, pure.
 */
import { type IsoDate, addDays, monthOf } from "./dates";

export const VIEW_RANGES = ["all", "cur", "last30", "w12", "fixed"] as const;
export type ViewRange = (typeof VIEW_RANGES)[number];

/** The dates a range covers on `today` (null = open-ended); `fixed` keeps the stored dates. */
export function resolveRange(range: ViewRange, today: IsoDate, fixed: { from: IsoDate | null; to: IsoDate | null }): { from: IsoDate | null; to: IsoDate | null } {
  switch (range) {
    case "all":
      return { from: null, to: null };
    case "cur":
      return { from: `${monthOf(today)}-01`, to: today };
    case "last30":
      return { from: addDays(today, -29), to: today };
    case "w12":
      return { from: addDays(today, -83), to: today };
    case "fixed":
      return fixed;
  }
}
