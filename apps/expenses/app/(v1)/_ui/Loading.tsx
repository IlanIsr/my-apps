"use client";

/**
 * The loading state of a V1 page (Next `loading.tsx`): shown at once when a
 * navigation starts, while the server prepares the page (Part D: a click
 * always gets immediate feedback; repeated clicks are not needed). A page
 * skeleton in the design's shapes — title, toolbar, cards, rows — with a
 * polite status for screen readers; no layout shift once the page arrives.
 */

import { useShellTexts } from "./Shell";

export function PageLoading({ rows = 6 }: { rows?: number }) {
  const t = useShellTexts();
  return (
    <div className="ex-page ex-stack" aria-busy="true" data-testid="page-loading">
      <span role="status" className="sr-only">
        {t?.loading ?? "…"}
      </span>
      <div className="ex-page-head" aria-hidden>
        <div className="ex-skel" style={{ width: 220, height: 28 }} />
        <div className="ex-skel" style={{ width: "min(420px, 80%)", height: 14 }} />
      </div>
      <div className="ex-row" style={{ gap: 12 }} aria-hidden>
        {[0, 1, 2].map((i) => (
          <div key={i} className="ex-skel" style={{ flex: 1, height: 72 }} />
        ))}
      </div>
      <div className="ex-card" aria-hidden>
        <div className="ex-stack" style={{ gap: 10, padding: 16 }}>
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="ex-skel" style={{ height: 18, width: `${90 - (i % 3) * 12}%` }} />
          ))}
        </div>
      </div>
    </div>
  );
}
