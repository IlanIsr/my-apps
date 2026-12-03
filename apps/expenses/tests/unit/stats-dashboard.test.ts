import { describe, expect, it } from "vitest";

import { DEFAULT_DASHBOARD, moveKpi, moveWidget, normalizeLayout, pinAnalysis, resetLayout, setWidgetHidden, toggleKpi, unpinAnalysis } from "@/domain/stats/dashboard";
import { DEFAULT_PREFERENCES, preferencesSchema } from "@/domain/preferences";

const id = "11111111-1111-4111-8111-111111111111";

describe("dashboard layout (SET-04)", () => {
  it("defaults: the six KPIs in order, merchants and groceries hidden; stored with the preferences", () => {
    expect(DEFAULT_DASHBOARD.kpis).toEqual(["net", "income", "budget", "savings", "flow", "liquidity"]);
    expect(DEFAULT_DASHBOARD.hidden).toEqual(["merchants", "groceries"]);
    expect(DEFAULT_PREFERENCES.dashboard).toEqual(DEFAULT_DASHBOARD);
    expect(preferencesSchema.safeParse({ dashboard: { kpis: [] } }).success).toBe(false);
  });

  it("KPIs: no maximum, selection order, at least one kept", () => {
    let l = DEFAULT_DASHBOARD;
    const added = toggleKpi(l, "debt");
    expect(added).not.toBe("last-kpi");
    l = added as typeof l;
    expect(l.kpis.at(-1)).toBe("debt");
    expect(moveKpi(l, "debt", -1).kpis.slice(-2)).toEqual(["debt", "liquidity"]);
    expect(toggleKpi({ ...l, kpis: ["net"] }, "net")).toBe("last-kpi");
  });

  it("widgets move among visible ones, hide / show; pinned analyses go to the top; reset keeps them pinned", () => {
    const l = setWidgetHidden(DEFAULT_DASHBOARD, "upcoming", true);
    const m = moveWidget(l, "trend", -1);
    expect(m.order.indexOf("trend")).toBeLessThan(m.order.indexOf("budgets"));
    expect(m.order.indexOf("upcoming")).toBe(1);
    const p = pinAnalysis(m, id);
    expect(p.order[0]).toBe(`pin:${id}`);
    expect(unpinAnalysis(p, id).order).not.toContain(`pin:${id}`);
    expect(resetLayout([id])).toMatchObject({ kpis: DEFAULT_DASHBOARD.kpis, hidden: DEFAULT_DASHBOARD.hidden });
    expect(resetLayout([id]).order[0]).toBe(`pin:${id}`);
  });

  it("normalisation: duplicates dropped, missing catalogue widgets appended hidden", () => {
    const n = normalizeLayout({ kpis: ["net", "net"], order: ["recent", "recent"], hidden: [] });
    expect(n.kpis).toEqual(["net"]);
    expect(n.order[0]).toBe("recent");
    expect(n.order).toContain("budgets");
    expect(n.hidden).toContain("budgets");
    expect(n.hidden).not.toContain("recent");
  });
});
