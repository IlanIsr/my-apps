"use client";

/**
 * Privacy mode (design PrivacyMode, spec §30): visible / standard / strict.
 *
 * The level is a user preference rendered by the server on `<html
 * data-privacy>` (so nothing flashes at load) and held here for the client.
 * Figures go through `Amount` / `Percent` / `Sensitive`, which render **no
 * digits** when masked (not even hidden ones): the mask is a fixed-width
 * shape, so neither the value nor its length leaks to the screen, a copy or
 * a screen reader. This is visual protection, not authorisation.
 */

import { createContext, useCallback, useContext, useMemo, useState, useTransition } from "react";

import type { Agorot } from "@/domain/money";
import { type Locale, type MoneyOptions, formatMoney, formatPercent } from "@/domain/format";

export type PrivacyLevel = "visible" | "standard" | "strict";

/** `<html data-privacy>` values used by the design stylesheet. */
export const PRIVACY_ATTR: Record<PrivacyLevel, string> = { visible: "off", standard: "on", strict: "strict" };

interface PrivacyState {
  level: PrivacyLevel;
  locale: Locale;
  /** Display preference: agorot in lists (KPIs pass `whole` explicitly). */
  showDecimals: boolean;
  setLevel: (level: PrivacyLevel) => void;
  pending: boolean;
}

const PrivacyContext = createContext<PrivacyState | null>(null);

export function PrivacyProvider({
  initial,
  locale,
  showDecimals,
  persist,
  children,
}: {
  initial: PrivacyLevel;
  locale: Locale;
  showDecimals: boolean;
  /** Server action saving the level in the user's preferences. */
  persist: (level: PrivacyLevel) => Promise<unknown>;
  children: React.ReactNode;
}) {
  const [level, setState] = useState(initial);
  const [pending, start] = useTransition();
  const setLevel = useCallback(
    (next: PrivacyLevel) => {
      setState(next);
      document.documentElement.dataset.privacy = PRIVACY_ATTR[next];
      start(async () => {
        await persist(next);
      });
    },
    [persist],
  );
  const value = useMemo(() => ({ level, locale, showDecimals, setLevel, pending }), [level, locale, showDecimals, setLevel, pending]);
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
 * of the operation is labelled elsewhere.
 */
export function Amount({
  value,
  t,
  direction,
  estimated,
  whole,
  sign,
  className = "",
}: {
  value: Agorot | null;
  t: FigureTexts;
  direction?: Direction;
  estimated?: boolean;
  whole?: boolean;
  sign?: MoneyOptions["sign"];
  className?: string;
}) {
  const { level, locale, showDecimals } = usePrivacy();
  if (value === null) return <span className={`ex-amt ex-amt--unknown ${className}`}>{t.unknown}</span>;
  if (level !== "visible") return <span className={`ex-amt ex-amt--masked ${className}`} role="img" aria-label={t.masked} />;
  const signed = direction === "in" ? "always" : sign;
  const text = formatMoney(value, locale, { whole: whole ?? !showDecimals, sign: signed });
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
