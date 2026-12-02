"use client";

import { useSyncExternalStore } from "react";

/** The design's mobile breakpoint (C-01): below 720 px. */
export const MOBILE_QUERY = "(max-width: 719px)";

const subscribe = (cb: () => void) => {
  const m = window.matchMedia(MOBILE_QUERY);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};

/** True below 720 px (false while rendering on the server). */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(MOBILE_QUERY).matches, () => false);
}
