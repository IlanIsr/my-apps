"use client";

/**
 * TX-15 — a page opened filtered from another module (a statistic, a
 * merchant, a receipt, an import line…) says where it was opened from, and
 * « Retour » goes back there through the browser history: the origin's
 * sub-tab, period, open panel and scroll position come back as they were.
 * Shown only when the previous page of this session belongs to another
 * module and the current URL carries filters.
 */

import { CornerUpLeft } from "lucide-react";
import { useEffect, useState } from "react";

import { plural } from "@/domain/format";

import { Button } from "./controls";
import { usePrivacy } from "./privacy";
import { ORIGIN_KEY, useShellTexts } from "./Shell";
import { useAppRouter } from "./navigation";

const MODULES = ["/statistics", "/commerce", "/settings", "/transactions/imports", "/transactions/planned", "/review"] as const;

export function OriginBanner({ filtered }: { filtered: boolean }) {
  const t = useShellTexts();
  const { locale } = usePrivacy();
  const router = useAppRouter();
  const [from, setFrom] = useState<string | null>(null);
  useEffect(() => {
    try {
      const v = sessionStorage.getItem(ORIGIN_KEY);
      // (read once on arrival: the browser's storage is only known on the client)
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFrom(v && MODULES.some((m) => v.startsWith(m)) ? v : null);
    } catch {
      setFrom(null);
    }
  }, []);
  if (!filtered || !from || !t) return null;
  const path = from.split("?")[0]!;
  const where = path.startsWith("/statistics")
    ? t.tabs.statistics
    : path.startsWith("/commerce")
      ? t.tabs.commerce
      : path.startsWith("/settings")
        ? t.settings
        : path.startsWith("/review")
          ? t.review
          : t.tabs.transactions;
  return (
    <div className="ex-alert ex-alert--info" role="status" data-testid="origin-banner" style={{ marginBottom: 10 }}>
      <div className="ex-alert__body ex-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
        <span>{plural(t.origin.text, { where }, locale)}</span>
        <Button variant="secondary" size="sm" icon={<CornerUpLeft className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />} onClick={() => (window.history.length > 1 ? router.back() : router.push(from))}>
          {t.origin.back}
        </Button>
      </div>
    </div>
  );
}
