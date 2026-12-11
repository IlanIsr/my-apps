"use client";

/**
 * Settings › Administration des données (SET-17): every data workflow in one
 * place, with what needs attention now — each entry opens the existing
 * screen (imports, statement lines still « later », reconciliation, À
 * vérifier, duplicates, bulk edits, merges, closings, modification history,
 * exports). Nothing is reimplemented here.
 */

import { ArrowRight, ClipboardCheck, Copy, Download, FileUp, History, Inbox, Layers, Lock, Merge, type LucideIcon } from "lucide-react";
import Link from "next/link";

import { plural } from "@/domain/format";
import type { dataHub } from "@/server/data-hub";

import { useClosingTexts } from "../../_ui/closing-texts";
import { Badge } from "../../_ui/feedback";
import { usePrivacy } from "../../_ui/privacy";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";

type Hub = Awaited<ReturnType<typeof dataHub>>;

export function DataHubView({ hub, nav, kinds }: { hub: Hub; nav: SettingsNavTexts; kinds: Record<ChangeKind, ChangeKindTexts> }) {
  const t = useClosingTexts().hub;
  const { locale } = usePrivacy();
  const items: { key: keyof typeof t.items; href: string; icon: LucideIcon; count?: number; tone?: "warning" | "danger" }[] = [
    { key: "import", href: "/transactions/imports/new", icon: FileUp, count: hub.draftImports },
    { key: "history", href: "/transactions/imports", icon: Layers },
    { key: "pending", href: "/transactions/imports#pending", icon: ClipboardCheck, count: hub.pendingLines, tone: "warning" },
    { key: "review", href: "/review", icon: Inbox, count: hub.review.open, tone: hub.review.critical ? "danger" : "warning" },
    { key: "duplicates", href: "/settings/merchants", icon: Copy, count: hub.duplicates.merchants + hub.duplicates.products },
    { key: "bulk", href: "/settings/bulk", icon: Layers },
    { key: "merges", href: "/settings/categories", icon: Merge },
    { key: "closings", href: "/statistics/closings", icon: Lock, count: hub.toRevalidate, tone: "warning" },
    { key: "changes", href: "/settings/history", icon: History },
    { key: "exports", href: "/settings/data", icon: Download },
  ];
  return (
    <div>
      <StHead page="admin" nav={nav} kinds={kinds} sub={t.sub} />
      <ul className="dh-grid" data-testid="data-hub">
        {items.map(({ key, href, icon: Icon, count, tone }) => (
          <li key={key}>
            <Link href={href} className="dh-item">
              <Icon className="ex-ic" aria-hidden />
              <span className="dh-item__main">
                <b>{t.items[key].title}</b>
                <span className="ex-subtle">{t.items[key].help}</span>
              </span>
              {count ? <Badge tone={tone ?? "neutral"}>{plural(t.count, { n: count }, locale)}</Badge> : null}
              <ArrowRight className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
