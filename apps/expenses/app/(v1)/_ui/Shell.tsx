"use client";

/**
 * The V1 frame (design AppShell): header with the three main tabs, the
 * persistent À vérifier count, the privacy eye with its level menu, the
 * settings gear and quick add; below 720px a compact top bar and the bottom
 * tab bar with the quick-add FAB. Settings is never a tab.
 */

import { ChartPie, Eye, EyeOff, Inbox, LayoutGrid, Plus, ReceiptText, Settings, Store } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { Dropdown } from "@repo/ui/dropdown";

import { type PrivacyLevel, usePrivacy } from "./privacy";

export interface ShellTexts {
  hub: string;
  tabs: { statistics: string; transactions: string; commerce: string };
  review: string;
  settings: string;
  add: string;
  mainNav: string;
  /** Placeholder of a section not built yet (preprod only). */
  notYet: { title: string; body: string };
  privacy: {
    menu: string;
    visible: string;
    standard: string;
    strict: string;
    strictBadge: string;
  };
}

const TABS = [
  { key: "statistics", href: "/statistics", icon: ChartPie },
  { key: "transactions", href: "/transactions", icon: ReceiptText },
  { key: "commerce", href: "/commerce", icon: Store },
] as const;

function PrivacyMenu({ t, compact }: { t: ShellTexts; compact?: boolean }) {
  const { level, setLevel } = usePrivacy();
  const Icon = level === "visible" ? Eye : EyeOff;
  return (
    <Dropdown>
      <Dropdown.Trigger className={`ex-btn ex-btn--ghost ex-btn--icon ${compact ? "ex-btn--sm" : ""}`} aria-label={t.privacy.menu}>
        <Icon className="ex-ic" aria-hidden />
        {level === "strict" && !compact ? <span className="ex-priv-level">{t.privacy.strictBadge}</span> : null}
      </Dropdown.Trigger>
      <Dropdown.Popover>
        <Dropdown.Menu
          aria-label={t.privacy.menu}
          selectionMode="single"
          selectedKeys={[level]}
          onSelectionChange={(keys) => {
            const [k] = keys as Set<PrivacyLevel>;
            if (k) setLevel(k);
          }}
        >
          {(["visible", "standard", "strict"] as const).map((l) => (
            <Dropdown.Item key={l} id={l} textValue={t.privacy[l]}>
              {t.privacy[l]}
              <Dropdown.ItemIndicator />
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

export function Shell({
  t,
  reviewCount,
  quickAdd,
  children,
}: {
  t: ShellTexts;
  /** Unresolved À vérifier items (critical + warnings). */
  reviewCount: number;
  /** Quick-add trigger (available from Phase 3); null = not yet available. */
  quickAdd: ReactNode | null;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const active = TABS.find((tab) => pathname.startsWith(tab.href))?.key;
  const reviewLabel = `${t.review}${reviewCount > 0 ? ` (${reviewCount})` : ""}`;
  return (
    <div className="ex-root min-h-dvh">
      <header className="ex-header">
        <div className="ex-header__hub">
          <a className="ex-btn ex-btn--ghost ex-btn--icon ex-btn--sm" href="https://myappshub.dev" aria-label={t.hub}>
            <LayoutGrid className="ex-ic ex-ic--sm" aria-hidden />
          </a>
          <span className="ex-header__app">
            <span className="ex-mark" aria-hidden>
              E
            </span>
            Expenses
          </span>
        </div>
        <nav className="ex-header__nav max-[719px]:hidden" aria-label={t.mainNav}>
          <div className="ex-tabs">
            {TABS.map(({ key, href, icon: Icon }) => (
              <Link key={key} href={href} className="ex-tab" aria-current={active === key ? "page" : undefined} aria-selected={active === key}>
                <Icon className="ex-ic" aria-hidden />
                {t.tabs[key]}
              </Link>
            ))}
          </div>
        </nav>
        <div className="ex-header__actions">
          <Link href="/review" className="ex-btn ex-btn--ghost ex-btn--sm" aria-label={reviewLabel}>
            <Inbox className="ex-ic ex-ic--sm" aria-hidden />
            <span className="max-[719px]:hidden">{t.review}</span>
            {reviewCount > 0 ? <span className="ex-btn__count">{reviewCount}</span> : null}
          </Link>
          <PrivacyMenu t={t} />
          <Link href="/settings" className="ex-btn ex-btn--ghost ex-btn--icon" aria-label={t.settings} aria-current={pathname.startsWith("/settings") ? "page" : undefined}>
            <Settings className="ex-ic" aria-hidden />
          </Link>
          <span className="max-[719px]:hidden">{quickAdd}</span>
        </div>
      </header>
      <main>{children}</main>
      <nav className="ex-tabbar min-[720px]:hidden fixed inset-x-0 bottom-0" aria-label={t.mainNav}>
        {TABS.slice(0, 2).map(({ key, href, icon: Icon }) => (
          <Link key={key} href={href} className="ex-tabbar__item" aria-current={active === key ? "page" : undefined} aria-selected={active === key}>
            <Icon className="ex-ic" aria-hidden />
            {t.tabs[key]}
          </Link>
        ))}
        <span className="ex-tabbar__fab">
          {quickAdd ? (
            quickAdd
          ) : (
            <span className="ex-fab" aria-hidden>
              <Plus className="ex-ic" />
            </span>
          )}
        </span>
        {TABS.slice(2).map(({ key, href, icon: Icon }) => (
          <Link key={key} href={href} className="ex-tabbar__item" aria-current={active === key ? "page" : undefined} aria-selected={active === key}>
            <Icon className="ex-ic" aria-hidden />
            {t.tabs[key]}
          </Link>
        ))}
      </nav>
    </div>
  );
}
