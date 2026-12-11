"use server";

/**
 * Statistics actions (Phase 8): remembered period bar, dashboard layout,
 * saved analyses and running an analysis. Thin wrappers — the owner comes
 * from the session; the services validate and audit.
 */

import { z } from "zod";

import { resolveRange } from "@/domain/views";
import { type DashboardLayout, moveKpi, moveWidget, normalizeLayout, resetLayout, setWidgetHidden, toggleKpi } from "@/domain/stats/dashboard";
import { KPI_KEYS, type KpiKey } from "@/domain/stats/kpis";
import { runAction } from "@/lib/v1/action";
import { ServiceError } from "@/server/core";
import * as an from "@/server/analyses";
import { getPreferences, replacePreferenceSections, updatePreferences } from "@/server/preferences";
import { runAnalysis } from "@/server/stats";

const remember = z.object({ period: z.string(), compare: z.string(), perspective: z.string() }).strict();

export async function rememberStatsAction(raw: { period: string; compare: string; perspective: string }) {
  return runAction(async ({ db, ctx }) => {
    const v = remember.parse(raw);
    await updatePreferences(db, ctx, { statistics: v as never });
  }, { readOnly: true });
}

type LayoutChange =
  | { op: "toggle-kpi"; key: KpiKey }
  | { op: "move-kpi"; key: KpiKey; delta: -1 | 1 }
  | { op: "move-widget"; key: string; delta: -1 | 1 }
  | { op: "hide"; key: string; hidden: boolean }
  | { op: "reset" };

/** Applies one layout change; « last-kpi » is refused (at least one indicator stays). */
export async function changeLayoutAction(change: LayoutChange) {
  return runAction(
    async ({ db, ctx }) => {
      const prefs = await getPreferences(db, ctx);
      const l = normalizeLayout(prefs.dashboard);
      let next: DashboardLayout | "last-kpi";
      switch (change.op) {
        case "toggle-kpi":
          if (!(KPI_KEYS as readonly string[]).includes(change.key)) throw new ServiceError("invalid", "kpi");
          next = toggleKpi(l, change.key);
          break;
        case "move-kpi":
          next = moveKpi(l, change.key, change.delta);
          break;
        case "move-widget":
          next = moveWidget(l, change.key, change.delta);
          break;
        case "hide":
          next = setWidgetHidden(l, change.key, change.hidden);
          break;
        case "reset":
          next = resetLayout((await an.listAnalyses(db, ctx)).filter((a) => a.pinned).map((a) => a.id));
          break;
      }
      if (next === "last-kpi") throw new ServiceError("invalid", "last-kpi");
      await replacePreferenceSections(db, ctx, { dashboard: next });
      return next;
    },
    { revalidate: "/statistics" },
  );
}

export async function saveAnalysisAction(raw: { id: string | null; name: string; config: unknown; pin: boolean }) {
  return runAction(
    async ({ db, ctx }) => {
      if (raw.id) {
        const a = await an.updateAnalysis(db, ctx, raw.id, { name: raw.name, config: raw.config });
        return { id: a.id };
      }
      return { id: (await an.createAnalysis(db, ctx, { name: raw.name, config: raw.config, pin: raw.pin })).id };
    },
    { revalidate: "/statistics" },
  );
}

export async function pinAnalysisAction(id: string, pinned: boolean) {
  return runAction(({ db, ctx }) => an.setAnalysisPinned(db, ctx, id, pinned), { revalidate: "/statistics" });
}

export async function duplicateAnalysisAction(id: string, copy: string) {
  return runAction(async ({ db, ctx }) => ({ id: (await an.duplicateAnalysis(db, ctx, id, copy)).id }), { revalidate: "/statistics" });
}

export async function deleteAnalysisAction(id: string) {
  return runAction(({ db, ctx }) => an.deleteAnalysis(db, ctx, id), { revalidate: "/statistics" });
}

/** Runs an (unsaved) analysis configuration: groups only, aggregated on the server. */
export async function runAnalysisAction(raw: unknown) {
  return runAction(
    async ({ db, ctx, today }) => {
      const c = an.analysisConfig.safeParse(raw);
      if (!c.success) throw new ServiceError("invalid", "analysis");
      const r = resolveRange(c.data.range, today, { from: c.data.from, to: c.data.to });
      const from = r.from ?? today;
      const to = r.to ?? today;
      return { from, to, result: await runAnalysis(db, ctx, { from, to, perspective: c.data.perspective, dimension: c.data.dimension, measure: c.data.measure, filters: c.data.filters }) };
    },
    { readOnly: true },
  );
}

/** Settings › Projections: validated by the single schema; only projections change (calculation setting). */
export async function saveProjectionSettingsAction(raw: unknown) {
  return runAction(
    async ({ db, ctx }) => {
      const { projectionSettingsSchema } = await import("@/domain/projection-settings");
      const p = projectionSettingsSchema.safeParse(raw);
      if (!p.success) throw new ServiceError("invalid", p.error.issues[0]?.path.join(".") || "projection");
      await replacePreferenceSections(db, ctx, { projection: p.data });
    },
    { revalidate: "/statistics/projections" },
  );
}
