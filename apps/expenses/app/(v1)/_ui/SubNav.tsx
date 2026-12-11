"use client";

/**
 * A module's sub-navigation (Statistiques, Transactions, Commerce): pills in
 * the shared `ScrollRow` — never clipped without a sign, scroll buttons
 * while something is hidden, the current page revealed (UI-009).
 */

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { ScrollRow } from "@repo/ui/scroll-row";

import { useShellTexts } from "./Shell";

export function SubNav({ label, children }: { label: string; children: ReactNode }) {
  const t = useShellTexts();
  const path = usePathname();
  return (
    <nav className="ex-subnav" aria-label={label}>
      <ScrollRow previousLabel={t?.scroll.previous ?? "‹"} nextLabel={t?.scroll.next ?? "›"} revealKey={path} innerClassName="ex-subtabs">
        {children}
      </ScrollRow>
    </nav>
  );
}
