"use client";

/** V1 client providers: React Aria / HeroUI locale (direction, formatting), privacy and toasts. */

import { I18nProvider } from "@repo/ui/i18n-provider";

import { LOCALE_TAG, type Locale } from "@/domain/format";

import { setPrivacyAction } from "../actions";
import { type PrivacyLevel, PrivacyProvider } from "./privacy";
import { ToastProvider } from "./Toast";

export function V1Providers({
  locale,
  initialLevel,
  eyeLevel,
  decimals,
  children,
}: {
  locale: Locale;
  /** The level the server rendered (from the start-up preference). */
  initialLevel: PrivacyLevel;
  eyeLevel: "standard" | "strict";
  decimals: "auto" | "always";
  children: React.ReactNode;
}) {
  return (
    <I18nProvider locale={LOCALE_TAG[locale]}>
      <PrivacyProvider initial={initialLevel} initialEyeLevel={eyeLevel} locale={locale} decimals={decimals} persist={setPrivacyAction}>
        <ToastProvider>{children}</ToastProvider>
      </PrivacyProvider>
    </I18nProvider>
  );
}
