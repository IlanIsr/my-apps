"use client";

/**
 * Month navigation, one implementation (REAL-022): previous · month · next on a single aligned row, the arrows
 * following the reading direction (in Hebrew « previous » sits on the right and points right), an optional shortcut
 * to the current month, a disabled « next » at the end of what can be shown, and a pending state while the month
 * loads (REAL-002).
 */

import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "./controls";

export function MonthNav({
  label,
  labels,
  onPrevious,
  onNext,
  onCurrent,
  pending,
  center,
}: {
  /** The month shown, already formatted. */
  label: string;
  labels: { group: string; previous: string; next: string; current?: string };
  onPrevious: () => void;
  /** null = nothing after this month. */
  onNext: (() => void) | null;
  /** Shown only when the month is not the current one. */
  onCurrent?: (() => void) | null;
  pending?: boolean;
  /** The month takes the room between the arrows (a calendar's head). */
  center?: boolean;
}) {
  return (
    <span className={`ex-monthnav ${center ? "ex-monthnav--wide" : ""}`} role="group" aria-label={labels.group} aria-busy={pending || undefined} data-testid="month-nav">
      <Button variant="ghost" size="sm" iconOnly label={labels.previous} icon={<ChevronLeft className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />} onClick={onPrevious} disabled={pending} />
      <span className="ex-monthnav__label title-sm" aria-live="polite">
        {label}
      </span>
      <Button variant="ghost" size="sm" iconOnly label={labels.next} icon={<ChevronRight className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />} onClick={() => onNext?.()} disabled={pending || !onNext} />
      {onCurrent && labels.current ? (
        <Button variant="secondary" size="sm" onClick={onCurrent} disabled={pending}>
          {labels.current}
        </Button>
      ) : null}
    </span>
  );
}
