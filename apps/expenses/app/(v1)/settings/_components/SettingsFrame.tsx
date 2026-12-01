"use client";

/** Two-column settings layout; on mobile `/settings` shows the list, a page shows itself (design `settingsView`). */

import { usePathname } from "next/navigation";

export function SettingsFrame({ nav, children }: { nav: React.ReactNode; children: React.ReactNode }) {
  const root = usePathname() === "/settings";
  return (
    <div className="ov-page ov-settings st-layout" data-root={root}>
      {nav}
      <div className="st-main" style={{ minWidth: 0 }}>
        {children}
      </div>
    </div>
  );
}
