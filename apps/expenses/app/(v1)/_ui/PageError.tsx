"use client";

/**
 * The error state of a V1 module (Next `error.tsx`): what happened in plain
 * words, a retry that re-renders the segment, and a way back. The error's
 * message is never shown or logged here (it may carry data); only Next's
 * opaque digest, so a report can be matched with the server log.
 */

import { TriangleAlert } from "lucide-react";
import Link from "next/link";

import { Button } from "./controls";
import { useShellTexts } from "./Shell";

export function PageError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const t = useShellTexts()?.error;
  return (
    <div className="ex-page" role="alert" data-testid="page-error">
      <div className="ex-card">
        <div className="ex-card__body ex-stack" style={{ gap: 10, alignItems: "flex-start" }}>
          <h1 className="title-md" style={{ margin: 0, display: "flex", gap: 8, alignItems: "center" }}>
            <TriangleAlert className="ex-ic" aria-hidden /> {t?.title ?? "Error"}
          </h1>
          <p style={{ margin: 0 }}>{t?.body}</p>
          {error.digest ? (
            <p className="ex-subtle" style={{ margin: 0, fontSize: 12 }}>
              {t?.code} <span className="ex-ltr">{error.digest}</span>
            </p>
          ) : null}
          <div className="ex-row" style={{ gap: 8 }}>
            <Button variant="primary" onClick={retry}>
              {t?.retry ?? "Retry"}
            </Button>
            <Link className="ex-btn ex-btn--ghost" href="/statistics">
              {t?.home}
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

export function PageNotFound() {
  const t = useShellTexts()?.notFound;
  return (
    <div className="ex-page" data-testid="page-not-found">
      <div className="ex-card">
        <div className="ex-card__body ex-stack" style={{ gap: 10, alignItems: "flex-start" }}>
          <h1 className="title-md" style={{ margin: 0 }}>
            {t?.title ?? "Not found"}
          </h1>
          <p style={{ margin: 0 }}>{t?.body}</p>
          <Link className="ex-btn ex-btn--primary" href="/statistics">
            {t?.home}
          </Link>
        </div>
      </div>
    </div>
  );
}
