"use client";

/** Closing / review / reports wording read on the client (T-016). */
import type { Locale } from "@/domain/format";
import { enClosing } from "@/i18n/v1/en-closing";
import { frClosing } from "@/i18n/v1/fr-closing";
import { heClosing } from "@/i18n/v1/he-closing";
import type { ClosingTexts } from "../statistics/closings/_components/texts";

import { usePrivacy } from "./privacy";

const TEXTS: Record<Locale, ClosingTexts> = { fr: frClosing, en: enClosing, he: heClosing };

export function useClosingTexts(): ClosingTexts {
  return TEXTS[usePrivacy().locale];
}
