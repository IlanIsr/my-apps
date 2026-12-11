"use client";

/**
 * Until the production cutover the legacy pages and the new interface (V1)
 * live side by side. Outside production only (UI-004 / UI-009), every
 * legacy page shows this persistent banner with a link to its V1
 * equivalent, so nobody needs to know the new URLs. Production is
 * unchanged: the layout never renders it there.
 */

import Link from "next/link";
import { usePathname } from "next/navigation";

import { v1Equivalent } from "@/lib/v1-routes";

export type V1BannerTexts = { text: string; open: string };

export function V1Banner({ t }: { t: V1BannerTexts }) {
  const pathname = usePathname();
  return (
    <div role="region" aria-label={t.open} className="border-b border-[var(--accent)] bg-[color-mix(in_oklab,var(--accent)_12%,transparent)] px-4 py-2 text-sm" data-testid="v1-banner">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2">
        <span>{t.text}</span>
        <Link href={v1Equivalent(pathname)} className="font-semibold underline underline-offset-2">
          {t.open} →
        </Link>
      </div>
    </div>
  );
}
