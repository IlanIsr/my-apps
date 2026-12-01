"use client";

/**
 * V1 client providers: React Aria / HeroUI locale (direction, formatting)
 * and privacy. With "hide amounts at launch", the server renders the page
 * masked; on the first load of a browser session the mask stays, afterwards
 * (same session) the saved level is restored.
 */

import { useEffect } from "react";

import { I18nProvider } from "@repo/ui/i18n-provider";

import { LOCALE_TAG, type Locale } from "@/domain/format";

import { setPrivacyLevelAction } from "../actions";
import { type PrivacyLevel, PrivacyProvider, usePrivacy } from "./privacy";

const SESSION_KEY = "expenses.privacy.session";

function LaunchMask({ hideAtLaunch, saved }: { hideAtLaunch: boolean; saved: PrivacyLevel }) {
  const { level, setLevel } = usePrivacy();
  useEffect(() => {
    if (!hideAtLaunch) return;
    if (sessionStorage.getItem(SESSION_KEY)) {
      if (level !== saved) setLevel(saved);
    } else {
      sessionStorage.setItem(SESSION_KEY, "1");
    }
    // run once at mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

export function V1Providers({
  locale,
  privacy,
  initialLevel,
  hideAtLaunch,
  showDecimals,
  children,
}: {
  locale: Locale;
  /** The saved level. */
  privacy: PrivacyLevel;
  /** The level the server rendered (masked at launch when asked). */
  initialLevel: PrivacyLevel;
  hideAtLaunch: boolean;
  showDecimals: boolean;
  children: React.ReactNode;
}) {
  return (
    <I18nProvider locale={LOCALE_TAG[locale]}>
      <PrivacyProvider initial={initialLevel} locale={locale} showDecimals={showDecimals} persist={setPrivacyLevelAction}>
        <LaunchMask hideAtLaunch={hideAtLaunch} saved={privacy} />
        {children}
      </PrivacyProvider>
    </I18nProvider>
  );
}
