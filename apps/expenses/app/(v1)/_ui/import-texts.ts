"use client";

/** Import wording read on the client (T-016). */
import type { Locale } from "@/domain/format";
import { enImports } from "@/i18n/v1/en-imports";
import { frImports } from "@/i18n/v1/fr-imports";
import { heImports } from "@/i18n/v1/he-imports";
import type { ImportTexts } from "../transactions/imports/_components/texts";

import { usePrivacy } from "./privacy";

const IMPORTS: Record<Locale, ImportTexts> = { fr: frImports, en: enImports, he: heImports };

export function useImportTexts(): ImportTexts {
  return IMPORTS[usePrivacy().locale];
}
