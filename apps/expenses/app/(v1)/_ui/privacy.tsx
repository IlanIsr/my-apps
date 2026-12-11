"use client";

/**
 * Privacy mode (design PrivacyMode, spec §30): visible / standard / strict.
 *
 * The eye toggles masking at the user's eye level (standard or strict); the
 * current state is remembered in the preferences and rendered by the server
 * on `<html data-privacy>`, so nothing flashes at load. Figures go through
 * `Amount` / `Percent` / `Sensitive`, which render **no digits** when masked
 * (not even hidden ones): the mask is a fixed-width shape, so neither the
 * value nor its length reaches the screen, a copy or a screen reader. This
 * is visual protection, not authorisation.
 */

import { createContext, useCallback, useContext, useMemo, useState, useTransition } from "react";

import { type Locale, type MoneyOptions, formatMoney, formatPercent, looksLikeAmount } from "@/domain/format";
import type { Agorot } from "@/domain/money";
import { PRIVACY_ATTR, type PrivacyLevel } from "@/domain/preferences";

export type { PrivacyLevel };
export { PRIVACY_ATTR };

/** `<html data-privacy>` values used by the design stylesheet. */

interface PrivacyState {
  level: PrivacyLevel;
  eyeLevel: "standard" | "strict";
  locale: Locale;
  decimals: "auto" | "always";
  /** Eye icon: visible ↔ eye level. */
  toggle: () => void;
  setLevel: (level: PrivacyLevel) => void;
  setEyeLevel: (level: "standard" | "strict") => void;
}

const PrivacyContext = createContext<PrivacyState | null>(null);

export function PrivacyProvider({
  initial,
  initialEyeLevel,
  locale,
  decimals,
  persist,
  children,
}: {
  initial: PrivacyLevel;
  initialEyeLevel: "standard" | "strict";
  locale: Locale;
  decimals: "auto" | "always";
  /** Server action saving the active level and/or the eye level. */
  persist: (patch: { active?: PrivacyLevel; eyeLevel?: "standard" | "strict" }) => Promise<unknown>;
  children: React.ReactNode;
}) {
  const [level, setState] = useState(initial);
  const [eyeLevel, setEye] = useState(initialEyeLevel);
  const [, start] = useTransition();
  const setLevel = useCallback(
    (next: PrivacyLevel) => {
      setState(next);
      document.documentElement.dataset.privacy = PRIVACY_ATTR[next];
      start(async () => void (await persist({ active: next })));
    },
    [persist],
  );
  const setEyeLevel = useCallback(
    (next: "standard" | "strict") => {
      setEye(next);
      if (level === "visible") {
        start(async () => void (await persist({ eyeLevel: next })));
        return;
      }
      setState(next);
      document.documentElement.dataset.privacy = PRIVACY_ATTR[next];
      start(async () => void (await persist({ eyeLevel: next, active: next })));
    },
    [level, persist],
  );
  const toggle = useCallback(() => setLevel(level === "visible" ? eyeLevel : "visible"), [level, eyeLevel, setLevel]);
  const value = useMemo(
    () => ({ level, eyeLevel, locale, decimals, toggle, setLevel, setEyeLevel }),
    [level, eyeLevel, locale, decimals, toggle, setLevel, setEyeLevel],
  );
  return <PrivacyContext.Provider value={value}>{children}</PrivacyContext.Provider>;
}

export function usePrivacy(): PrivacyState {
  const v = useContext(PrivacyContext);
  if (!v) throw new Error("usePrivacy outside PrivacyProvider");
  return v;
}

export interface FigureTexts {
  /** Accessible name of a masked figure ("Montant masqué"). */
  masked: string;
  /** Word for unknown data ("Inconnu") — never 0. */
  unknown: string;
}

type Direction = "in" | "out" | "neutral";

/**
 * A monetary figure. `value === null` = unknown (shown as the word, never 0).
 * `direction` is money direction only (incoming in blue with +); the nature
 * of the operation is labelled elsewhere. `whole` = rounded to the shekel
 * (KPIs, charts) unless the user asked for 2 decimals everywhere.
 */
export function Amount({
  value,
  t,
  direction,
  estimated,
  none,
  whole,
  sign,
  className = "",
}: {
  value: Agorot | null;
  t: FigureTexts;
  direction?: Direction;
  estimated?: boolean;
  /** What a null value means here when it is not « unknown » (e.g. « no allocation recorded »). */
  none?: string;
  whole?: boolean;
  sign?: MoneyOptions["sign"];
  className?: string;
}) {
  const { level, locale, decimals } = usePrivacy();
  if (value === null) return <span className={`ex-amt ex-amt--unknown ${className}`}>{none ?? t.unknown}</span>;
  if (level !== "visible") return <span className={`ex-amt ex-amt--masked ${className}`} role="img" aria-label={t.masked} />;
  const signed = direction === "in" ? "always" : sign;
  const text = formatMoney(value, locale, { whole: decimals === "always" ? false : !!whole, sign: signed });
  const cls = [
    "ex-amt",
    direction === "in" ? "ex-amt--in" : "",
    direction === "neutral" ? "ex-amt--transfer" : "",
    estimated ? "ex-amt--est" : "",
    className,
  ].join(" ");
  return <span className={cls}>{estimated ? `≈ ${text}` : text}</span>;
}

/** A percentage that is a ratio of money (budget use, savings rate): masked in strict mode. */
export function Percent({ ratio, t, sign, className = "" }: { ratio: number | null; t: FigureTexts; sign?: "auto" | "always"; className?: string }) {
  const { level, locale } = usePrivacy();
  if (ratio === null || !Number.isFinite(ratio)) return <span className={`ex-pct ${className}`}>{t.unknown}</span>;
  if (level === "strict") return <span className={`ex-pct ex-pct--masked ${className}`} role="img" aria-label={t.masked} />;
  return <span className={`ex-pct ${className}`}>{formatPercent(ratio, locale, { sign })}</span>;
}

/** Any other figure that could reveal an amount (counts on financial screens): masked in strict mode. */
export function Sensitive({ children, t }: { children: React.ReactNode; t: FigureTexts }) {
  const { level } = usePrivacy();
  if (level === "strict") return <span className="ex-sensitive ex-pct--masked" role="img" aria-label={t.masked} />;
  return <span className="ex-sensitive">{children}</span>;
}

/**
 * Text read from a file or typed elsewhere (a statement cell): shown as is,
 * except an amount-like value, masked as soon as privacy is on (QA11-01).
 */
export function RawText({ text, t }: { text: string; t: FigureTexts }) {
  const { level } = usePrivacy();
  if (level !== "visible" && looksLikeAmount(text)) return <span className="ex-amt ex-amt--masked" role="img" aria-label={t.masked} />;
  return <bdi dir="auto">{text}</bdi>;
}

/** The same rule for plain-text places (option labels): an amount-like part is replaced by the masked word. */
export function rawLabel(text: string, level: PrivacyLevel, masked: string): string {
  return level === "visible" ? text : text.split(" | ").map((part) => (looksLikeAmount(part) ? masked : part)).join(" | ");
}
