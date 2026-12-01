"use client";

/**
 * The V1 frame (design AppShell): header with the three main tabs, the
 * persistent À vérifier count, the privacy eye (toggles masking at the eye
 * level; its menu switches the level), the settings gear and quick add;
 * below 720px a compact top bar and the bottom tab bar with the quick-add
 * FAB. Settings is never a tab.
 *
 * Single-key shortcuts (design `SHORTCUTS`): h = privacy, g then t =
 * transactions (n and / arrive with the register). Never while typing, in
 * a dialog or sheet, during IME composition or with a modifier key.
 */

import { ChartPie, ChevronDown, Eye, EyeOff, Inbox, LayoutGrid, Plus, ReceiptText, Settings, Store } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef } from "react";

import { Button } from "@repo/ui/button";
import { Dropdown } from "@repo/ui/dropdown";

import { usePrivacy } from "./privacy";

export interface ShellTexts {
  hub: string;
  tabs: { statistics: string; transactions: string; commerce: string };
  review: string;
  settings: string;
  add: string;
  mainNav: string;
  notYet: { title: string; body: string };
  privacy: {
    hide: string;
    show: string;
    level: string;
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

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable || !!el.closest("form");
}

function PrivacyControls({ t, compact }: { t: ShellTexts; compact?: boolean }) {
  const { level, eyeLevel, toggle, setEyeLevel } = usePrivacy();
  const masked = level !== "visible";
  const Icon = masked ? EyeOff : Eye;
  return (
    <span className="inline-flex items-center">
      <Button
        className={`ex-btn ex-btn--ghost ex-btn--icon ${compact ? "ex-btn--sm" : ""}`}
        onPress={toggle}
        aria-pressed={masked}
        aria-label={masked ? t.privacy.show : t.privacy.hide}
      >
        <Icon className="ex-ic" aria-hidden />
      </Button>
      {level === "strict" ? <span className="ex-priv-level">{t.privacy.strictBadge}</span> : null}
      <Dropdown>
        <Dropdown.Trigger className="ex-btn ex-btn--ghost ex-btn--icon ex-btn--sm" aria-label={t.privacy.level}>
          <ChevronDown className="ex-ic ex-ic--sm" aria-hidden />
        </Dropdown.Trigger>
        <Dropdown.Popover>
          <Dropdown.Menu
            aria-label={t.privacy.level}
            selectionMode="single"
            selectedKeys={[eyeLevel]}
            onSelectionChange={(keys) => {
              const [k] = keys as Set<"standard" | "strict">;
              if (k) setEyeLevel(k);
            }}
          >
            {(["standard", "strict"] as const).map((l) => (
              <Dropdown.Item key={l} id={l} textValue={t.privacy[l]}>
                {t.privacy[l]}
                <Dropdown.ItemIndicator />
              </Dropdown.Item>
            ))}
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
    </span>
  );
}

export function Shell({
  t,
  reviewCount,
  quickAdd,
  shortcuts,
  children,
}: {
  t: ShellTexts;
  /** Unresolved À vérifier items (critical + warnings). */
  reviewCount: number;
  /** Quick-add trigger (available from Phase 3); null = not yet available. */
  quickAdd: ReactNode | null;
  shortcuts: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { toggle } = usePrivacy();
  const rootRef = useRef<HTMLDivElement>(null);
  const active = TABS.find((tab) => pathname.startsWith(tab.href))?.key;

  useEffect(() => {
    if (!shortcuts) return;
    let g = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.key === "Process") return;
      if (isTypingTarget(e.target) || document.querySelector('[role="dialog"]')) return;
      if (window.matchMedia("(max-width: 719px)").matches) return;
      if (e.key === "h") toggle();
      else if (e.key === "g") g = Date.now();
      else if (e.key === "t" && Date.now() - g < 1200) router.push("/transactions");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shortcuts, toggle, router]);

  // mobile: a focused text field means the keyboard is open — the bottom bar steps aside
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const on = (e: FocusEvent) => {
      const el = e.target as HTMLElement;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !/checkbox|radio/.test((el as HTMLInputElement).type)) root.classList.add("is-typing");
    };
    const off = () =>
      setTimeout(() => {
        const a = document.activeElement as HTMLElement | null;
        if (!a || !root.contains(a) || !/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) root.classList.remove("is-typing");
      }, 0);
    root.addEventListener("focusin", on);
    root.addEventListener("focusout", off);
    return () => {
      root.removeEventListener("focusin", on);
      root.removeEventListener("focusout", off);
    };
  }, []);

  const reviewLabel = `${t.review}${reviewCount > 0 ? ` (${reviewCount})` : ""}`;
  const onSettings = pathname.startsWith("/settings");
  const title = onSettings ? t.settings : active ? t.tabs[active] : pathname.startsWith("/review") ? t.review : "Expenses";
  return (
    <div className="ex-root min-h-dvh" ref={rootRef}>
      <header className="m-top v1-mobile-only">
        <span className="ex-mark" aria-hidden>
          E
        </span>
        <b style={{ flex: 1 }}>{title}</b>
        <Link href="/review" className="ex-btn ex-btn--ghost ex-btn--icon" aria-label={reviewLabel}>
          <Inbox className="ex-ic" aria-hidden />
          {reviewCount > 0 ? <span className="mb-dot">{reviewCount}</span> : null}
        </Link>
        <PrivacyControls t={t} compact />
        <Link href="/settings" className="ex-btn ex-btn--ghost ex-btn--icon" aria-label={t.settings} aria-current={onSettings ? "page" : undefined}>
          <Settings className="ex-ic" aria-hidden />
        </Link>
      </header>
      <header className="ex-header v1-desktop-only">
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
        <nav className="ex-header__nav" aria-label={t.mainNav}>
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
            <span>{t.review}</span>
            {reviewCount > 0 ? <span className="ex-btn__count">{reviewCount}</span> : null}
          </Link>
          <PrivacyControls t={t} />
          <Link
            href="/settings"
            className="ex-btn ex-btn--ghost ex-btn--icon"
            aria-label={t.settings}
            aria-current={onSettings ? "page" : undefined}
          >
            <Settings className="ex-ic" aria-hidden />
          </Link>
          {quickAdd}
        </div>
      </header>
      <main className="ov-main">{children}</main>
      <nav className="ex-tabbar m-tabbar v1-mobile-only" aria-label={t.mainNav}>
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
