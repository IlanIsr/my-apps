"use client";

/**
 * Phase 4 wording read on the client (T-016). These texts interpolate
 * values through functions (« 3 échéances », « prévue le 15 nov. »), which
 * cannot cross the server → client boundary as props; the client components
 * of accounts, commitments and recurring operations read them here, for the
 * active locale. Only these texts are bundled, not the whole dictionary.
 */
import type { Locale } from "@/domain/format";
import { enPlanning } from "@/i18n/v1/en-planning";
import { frPlanning } from "@/i18n/v1/fr-planning";
import { hePlanning } from "@/i18n/v1/he-planning";
import type { V1Messages } from "@/i18n/v1/messages";

import { usePrivacy } from "./privacy";

export type PlanningTexts = Pick<V1Messages, "finance" | "planned" | "rules" | "commitmentSettings" | "budgeting">;

const PLANNING: Record<Locale, PlanningTexts> = { fr: frPlanning, en: enPlanning, he: hePlanning };

export function usePlanningTexts(): PlanningTexts {
  return PLANNING[usePrivacy().locale];
}
