"use client";

/**
 * UI-010 — immediate feedback while a page is loading. A click on an internal
 * link (a row of a table, a tab, a breadcrumb) shows a thin progress bar at
 * the top, marks the link busy (`aria-busy`, `data-pending`: a second click
 * on it does nothing) and announces « Chargement… » until the new page is
 * shown (path or query changed), or after 10 s at most. New tabs, downloads,
 * other sites and same-page anchors are left alone. Reduced motion: a still
 * bar.
 */

import { usePathname, useSearchParams } from "next/navigation";

/** Any part of the app can show the bar while it prepares something (detail: true / false), e.g. a dialog loading its form. */
export const PENDING_EVENT = "ex:pending";
import { useEffect, useRef, useState } from "react";

export function NavigationProgress({ label }: { label: string }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const [pending, setPending] = useState(false);
  const link = useRef<HTMLAnchorElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = () => {
    setPending(false);
    if (link.current) {
      link.current.removeAttribute("aria-busy");
      delete link.current.dataset.pending;
      link.current = null;
    }
    if (timer.current) clearTimeout(timer.current);
  };

  // the new page is shown: done
  const key = `${pathname}?${search.toString()}`;
  const shown = useRef(key);
  useEffect(() => {
    if (shown.current === key) return;
    shown.current = key;
    stop();
  });

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      if (a.dataset.pending) {
        // already on its way: no second activation
        e.preventDefault();
        return;
      }
      stop();
      link.current = a;
      a.setAttribute("aria-busy", "true");
      a.dataset.pending = "true";
      setPending(true);
      timer.current = setTimeout(stop, 10_000);
    };
    const onPending = (e: Event) => setPending(!!(e as CustomEvent<boolean>).detail);
    document.addEventListener("click", onClick, true);
    window.addEventListener(PENDING_EVENT, onPending);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener(PENDING_EVENT, onPending);
    };
  }, []);

  // REAL-002: while a page is on its way its content stays shown, visibly marked as being refreshed
  useEffect(() => {
    document.documentElement.toggleAttribute("data-nav-pending", pending);
    return () => document.documentElement.removeAttribute("data-nav-pending");
  }, [pending]);

  return (
    <div className="ex-navprogress" data-active={pending || undefined} data-testid="nav-progress" aria-hidden={!pending}>
      <span className="ex-navprogress__bar" />
      <span className="sr-only" role="status">
        {pending ? label : ""}
      </span>
    </div>
  );
}
