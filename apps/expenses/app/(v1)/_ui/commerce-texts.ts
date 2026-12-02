"use client";

/** Commerce wording read on the client (T-016: texts with functions cannot cross the server → client boundary). */
import type { Locale } from "@/domain/format";
import { enCommerce } from "@/i18n/v1/en-commerce";
import { frCommerce } from "@/i18n/v1/fr-commerce";
import { heCommerce } from "@/i18n/v1/he-commerce";
import type { CommerceTexts } from "../commerce/_components/texts";

import { usePrivacy } from "./privacy";

const COMMERCE: Record<Locale, CommerceTexts> = { fr: frCommerce, en: enCommerce, he: heCommerce };

export function useCommerceTexts(): CommerceTexts {
  return COMMERCE[usePrivacy().locale];
}
