"use client";

/**
 * REAL-002 — a navigation started by a control (a period or month selector, a filter, a toggle, the end of a form)
 * gives the same immediate feedback as a click on a link: the progress bar, the « loading » announcement, and the
 * page content marked as being refreshed while the previous data stays visible. `useAppRouter()` is the router
 * every V1 view uses: same `push` / `replace` / `refresh`, run as a transition so that `pending` is true until the
 * new page is shown. The same navigation asked twice is started once; a different one replaces it (the last wins —
 * an earlier response is never shown over a later one).
 */

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useTransition } from "react";

import { PENDING_EVENT } from "./NavigationProgress";

type Options = Parameters<ReturnType<typeof useRouter>["push"]>[1];

export function useAppRouter() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const target = useRef<string | null>(null);
  const announced = useRef(false);
  useEffect(() => {
    // only a change is announced: a view that mounts idle never clears someone else's pending state
    if (pending === announced.current) return;
    announced.current = pending;
    window.dispatchEvent(new CustomEvent(PENDING_EVENT, { detail: pending }));
    if (!pending) target.current = null;
  }, [pending]);
  return useMemo(() => {
    const go = (kind: "push" | "replace") => (href: string, options?: Options) => {
      if (target.current === `${kind}:${href}`) return;
      target.current = `${kind}:${href}`;
      start(() => router[kind](href, options));
    };
    return { push: go("push"), replace: go("replace"), refresh: () => start(() => router.refresh()), back: () => router.back(), pending };
  }, [router, pending]);
}
