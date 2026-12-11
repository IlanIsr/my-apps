"use client";

/**
 * A horizontal row that can be wider than its container — sub-navigation
 * bars, steppers (UI-009 / UI-012). Built on HeroUI's `ScrollShadow`:
 *
 * - nothing is ever clipped without a sign: the overflowing edge fades, and
 *   a previous / next button appears only while there is more on that side
 *   (pointer and touch users; keyboard users simply Tab — focus scrolls);
 * - the active item (`aria-current` / `aria-selected`, or `activeSelector`)
 *   is revealed when the row mounts or `revealKey` changes;
 * - RTL: « previous » is the start edge, « next » the end edge, whatever the
 *   writing direction; the chevrons mirror.
 */

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@heroui/react/button";
import { ScrollShadow } from "@heroui/react/scroll-shadow";

export interface ScrollRowProps {
  children: ReactNode;
  /** Accessible names of the scroll buttons. */
  previousLabel: string;
  nextLabel: string;
  /** Which child is the active one (revealed on mount). */
  activeSelector?: string;
  /** Change it to reveal the active item again (e.g. the pathname). */
  revealKey?: string | number;
  className?: string;
  innerClassName?: string;
}

const Chevron = ({ end }: { end: boolean }) => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false" className={end ? "rtl:-scale-x-100" : "-scale-x-100 rtl:scale-x-100"}>
    <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function ScrollRow({ children, previousLabel, nextLabel, activeSelector = '[aria-current="page"], [aria-current="step"], [aria-selected="true"]', revealKey, className = "", innerClassName = "" }: ScrollRowProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    // (in RTL, scrollLeft runs from 0 to −max)
    const fromStart = Math.abs(el.scrollLeft);
    setEdges({ start: fromStart > 1, end: max - fromStart > 1 });
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>(activeSelector);
    if (active) active.scrollIntoView({ block: "nearest", inline: "nearest" });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [activeSelector, revealKey, measure]);

  const scroll = (towardsEnd: boolean) => {
    const el = ref.current;
    if (!el) return;
    const rtl = getComputedStyle(el).direction === "rtl";
    const delta = el.clientWidth * 0.8 * (towardsEnd ? 1 : -1) * (rtl ? -1 : 1);
    el.scrollBy({ left: delta, behavior: "smooth" });
  };

  const button = (end: boolean) => (
    <Button
      isIconOnly
      size="sm"
      variant="ghost"
      aria-label={end ? nextLabel : previousLabel}
      excludeFromTabOrder
      onPress={() => scroll(end)}
      className="scroll-row__btn shrink-0"
      data-edge={end ? "end" : "start"}
    >
      <Chevron end={end} />
    </Button>
  );

  return (
    <div className={`scroll-row flex min-w-0 items-center gap-1 ${className}`}>
      {edges.start ? button(false) : null}
      <ScrollShadow ref={ref} orientation="horizontal" hideScrollBar className="min-w-0 flex-1">
        <div className={`flex w-max items-center ${innerClassName}`}>{children}</div>
      </ScrollShadow>
      {edges.end ? button(true) : null}
    </div>
  );
}
