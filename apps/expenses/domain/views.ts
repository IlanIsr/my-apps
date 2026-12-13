/**
 * Saved register views (spec §27, SET-15): a relative period is resolved on
 * the day the view is opened ("updates every day"); a fixed range always
 * shows the same dates. Client-safe, pure.
 */
import { type IsoDate, addDays, monthOf } from "./dates";
import { type RegisterState, stateOf } from "./register";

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

/**
 * A stored register view: the register's state, its period rule and the configuration's version (`v`). Older
 * configurations may lack fields (their defaults apply) or carry keys the register no longer knows.
 */
export type StoredView = RegisterState & { range: ViewRange; v?: number };

/**
 * The register state a saved view opens to (L1, ttZLIJ1Y): exactly the fields of a manual query — the version and any
 * other stored key never reach the register's strict query — with the period resolved for `today`. Every entry point
 * (the register's « Vues » menu, Settings › Vues through `?view=`) opens a view through here.
 */
export function openView(config: StoredView, today: IsoDate): RegisterState {
  const s = stateOf(config);
  return { ...s, filters: { ...s.filters, ...resolveRange(config.range, today, { from: s.filters.from, to: s.filters.to }) } };
}

/** The configuration a view is saved with: the current state and its period rule; only a fixed range keeps its dates. */
export function viewOf(state: RegisterState, range: ViewRange): Omit<StoredView, "v"> {
  const s = stateOf(state);
  return { ...s, range, filters: range === "fixed" ? s.filters : { ...s.filters, from: null, to: null } };
}
