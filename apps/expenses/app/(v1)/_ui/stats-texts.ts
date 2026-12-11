"use client";

/** Statistics wording read on the client (T-016). */
import type { Locale } from "@/domain/format";
import { enStats } from "@/i18n/v1/en-stats";
import { frStats } from "@/i18n/v1/fr-stats";
import { heStats } from "@/i18n/v1/he-stats";
import type { StatsTexts } from "../statistics/_components/texts";

import { usePrivacy } from "./privacy";

const STATS: Record<Locale, StatsTexts> = { fr: frStats, en: enStats, he: heStats };

export function useStatsTexts(): StatsTexts {
  return STATS[usePrivacy().locale];
}
