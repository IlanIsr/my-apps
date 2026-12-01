import type { Locale } from "@/domain/format";

import { en } from "./en";
import { fr } from "./fr";
import { he } from "./he";
import type { V1Messages } from "./messages";

export type { V1Messages };

const DICTIONARIES: Record<Locale, V1Messages> = { fr, en, he };

export function v1Dictionary(locale: Locale): V1Messages {
  return DICTIONARIES[locale];
}

export const DIR: Record<Locale, "ltr" | "rtl"> = { fr: "ltr", en: "ltr", he: "rtl" };
