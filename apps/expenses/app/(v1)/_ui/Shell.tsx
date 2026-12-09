"use client";

/**
 * The V1 frame (design AppShell): header with the three main tabs, the
 * persistent À vérifier count, the privacy eye (toggles masking at the eye
 * level; its menu switches the level), the settings gear and quick add;
 * below 720px a compact top bar and the bottom tab bar with the quick-add
 * FAB. Settings is never a tab.
 *
 * Single-key shortcuts (design `SHORTCUTS`, `domain/shortcuts.ts`): n = quick
 * add, / = register search, h = privacy, g then t = transactions. Never
 * while typing, in a dialog, sheet or menu, during IME composition or with
 * a modifier key.
 */

import { ChartPie, ChevronDown, Eye, EyeOff, Inbox, LayoutGrid, Plus, ReceiptText, Settings, Store } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, createContext, useContext, useEffect, useRef, useState } from "react";

import { Button } from "@repo/ui/button";
import { Dropdown, MenuPopover } from "@repo/ui/dropdown";

import { OVERLAY_SELECTOR, resolveShortcut, TYPING_SELECTOR } from "@/domain/shortcuts";

import { NavigationProgress } from "./NavigationProgress";
import { titleRef } from "./controls";
import { usePrivacy } from "./privacy";
import { useAppRouter } from "./navigation";

export interface ShellTexts {
  hub: string;
  tabs: { statistics: string; transactions: string; commerce: string };
  review: string;
  settings: string;
  add: string;
  mainNav: string;
  /** Status text while a page is being prepared (loading states). */
  loading: string;
  /** TX-15: a filtered page opened from another module says where from, and goes back there. */
  origin: { text: string; back: string };
  /** Error and not-found states of a module (Phase 11). */
  error: { title: string; body: string; retry: string; home: string; code: string };
  notFound: { title: string; body: string; home: string };
  /** Scroll buttons of a row wider than the screen (sub-navigation, closing steps). */
  scroll: { previous: string; next: string };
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

const ShellTextsContext = createContext<ShellTexts | null>(null);
/** The frame's texts, for components rendered inside it (loading states). */
export function useShellTexts(): ShellTexts | null {
  return useContext(ShellTextsContext);
}

/** Session key of the previous page (TX-15). */
export const ORIGIN_KEY = "expenses:origin";

/** Window event the quick-add form listens to (shortcut n, buttons, detail panel). */
export const QUICK_ADD_EVENT = "expenses:quick-add";
const openAdd = () => window.dispatchEvent(new CustomEvent(QUICK_ADD_EVENT, { detail: {} }));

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
        // (an icon-only action: the native tooltip names it on hover)
        ref={titleRef(masked ? t.privacy.show : t.privacy.hide)}
      >
        <Icon className="ex-ic" aria-hidden />
      </Button>
      {level === "strict" ? <span className="ex-priv-level">{t.privacy.strictBadge}</span> : null}
      <Dropdown>
        <Dropdown.Trigger className="ex-btn ex-btn--ghost ex-btn--icon ex-btn--sm" aria-label={t.privacy.level} ref={titleRef(t.privacy.level)}>
          <ChevronDown className="ex-ic ex-ic--sm" aria-hidden />
        </Dropdown.Trigger>
        <MenuPopover>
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
        </MenuPopover>
      </Dropdown>
    </span>
  );
}

export function Shell({
  t,
  reviewCount: initialCount,
  quickAdd,
  shortcuts,
  children,
}: {
  t: ShellTexts;
  /** Unresolved À vérifier items (critical + warnings) known at render; refreshed from `/api/review/count`. */
  reviewCount: number;
  /** Quick add (global form mounted by the layout) is available. */
  quickAdd: boolean;
  shortcuts: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useAppRouter();
  const { toggle } = usePrivacy();
  const rootRef = useRef<HTMLDivElement>(null);
  const active = TABS.find((tab) => pathname.startsWith(tab.href))?.key;
  // TX-15: remember the page the user comes from (same session), so a filtered destination can explain its context and go back
  const here = useRef<string | null>(null);
  useEffect(() => {
    const now = `${window.location.pathname}${window.location.search}`;
    const prev = here.current;
    here.current = now;
    if (prev && prev.split("?")[0] !== window.location.pathname) {
      try {
        sessionStorage.setItem(ORIGIN_KEY, prev);
      } catch {
        // storage unavailable: no origin banner
      }
    }
  }, [pathname]);

  // the À vérifier count is computed apart (it reads the whole month's data): after each navigation, never blocking the page
  const [reviewCount, setReviewCount] = useState(initialCount);
  useEffect(() => {
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      fetch("/api/review/count", { signal: ctl.signal, cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { count?: number } | null) => {
          if (d && typeof d.count === "number") setReviewCount(d.count);
        })
        .catch(() => undefined);
    }, 400);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [pathname]);

  useEffect(() => {
    if (!shortcuts) return;
    let pendingG: number | null = null;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const r = resolveShortcut({
        key: e.key,
        modifiers: e.ctrlKey || e.metaKey || e.altKey,
        composing: e.isComposing,
        typing: !!target?.closest(TYPING_SELECTOR) || (target instanceof HTMLElement && target.isContentEditable),
        overlayOpen: !!document.querySelector(OVERLAY_SELECTOR),
        enabled: shortcuts,
        desktop: !window.matchMedia("(max-width: 719px)").matches,
        pendingG,
        now: Date.now(),
      });
      pendingG = r.pendingG;
      if (!r.action) return;
      e.preventDefault();
      if (r.action === "privacy") toggle();
      else if (r.action === "goTransactions") router.push("/transactions");
      else if (r.action === "quickAdd") openAdd();
      else {
        const search = document.querySelector<HTMLElement>("[data-shortcut-search]");
        if (search) search.focus();
        else router.push("/transactions?focus=search");
      }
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
    // P7-03: the height the on-screen keyboard covers (visual viewport vs layout viewport), so the
    // sticky save bar sits just above the keyboard instead of under it
    const vv = window.visualViewport;
    const inset = () => {
      if (!vv) return;
      const covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      root.style.setProperty("--kb-inset", `${covered}px`);
    };
    inset();
    vv?.addEventListener("resize", inset);
    vv?.addEventListener("scroll", inset);
    return () => {
      root.removeEventListener("focusin", on);
      root.removeEventListener("focusout", off);
      vv?.removeEventListener("resize", inset);
      vv?.removeEventListener("scroll", inset);
    };
  }, []);

  const reviewLabel = `${t.review}${reviewCount > 0 ? ` (${reviewCount})` : ""}`;
  const onSettings = pathname.startsWith("/settings");
  const title = onSettings ? t.settings : active ? t.tabs[active] : pathname.startsWith("/review") ? t.review : "Expenses";
  return (
    <div className="ex-root min-h-dvh" ref={rootRef}>
      <NavigationProgress label={t.loading} />
      <header className="m-top v1-mobile-only">
        <span className="ex-mark" aria-hidden>
          E
        </span>
        <b style={{ flex: 1 }}>{title}</b>
        <Link href="/review" className="ex-btn ex-btn--ghost ex-btn--icon" aria-label={reviewLabel} title={reviewLabel} aria-current={pathname.startsWith("/review") ? "page" : undefined}>
          <Inbox className="ex-ic" aria-hidden />
          {reviewCount > 0 ? <span className="mb-dot">{reviewCount}</span> : null}
        </Link>
        <PrivacyControls t={t} compact />
        <Link href="/settings" className="ex-btn ex-btn--ghost ex-btn--icon" aria-label={t.settings} title={t.settings} aria-current={onSettings ? "page" : undefined}>
          <Settings className="ex-ic" aria-hidden />
        </Link>
      </header>
      <header className="ex-header v1-desktop-only">
        <div className="ex-header__hub">
          <a className="ex-btn ex-btn--ghost ex-btn--icon ex-btn--sm" href="https://myappshub.dev" aria-label={t.hub} title={t.hub}>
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
          <Link href="/review" className="ex-btn ex-btn--ghost ex-btn--sm" aria-label={reviewLabel} aria-current={pathname.startsWith("/review") ? "page" : undefined}>
            <Inbox className="ex-ic ex-ic--sm" aria-hidden />
            <span>{t.review}</span>
            {reviewCount > 0 ? <span className="ex-btn__count">{reviewCount}</span> : null}
          </Link>
          <PrivacyControls t={t} />
          <Link href="/settings" className="ex-btn ex-btn--ghost ex-btn--icon" aria-label={t.settings} title={t.settings} aria-current={onSettings ? "page" : undefined}>
            <Settings className="ex-ic" aria-hidden />
          </Link>
          {quickAdd ? (
            <Button className="ex-btn ex-btn--primary ex-btn--sm" onPress={openAdd}>
              <Plus className="ex-ic ex-ic--sm" aria-hidden />
              {t.add}
            </Button>
          ) : null}
        </div>
      </header>
      <main className="ov-main">
        <ShellTextsContext value={t}>{children}</ShellTextsContext>
      </main>
      {/* UI-013: four equal positions — the three destinations, then Add (an action, not a destination: round accent icon, never elevated) */}
      <nav className="ex-tabbar ex-tabbar--4 m-tabbar v1-mobile-only" aria-label={t.mainNav}>
        {TABS.map(({ key, href, icon: Icon }) => (
          <Link key={key} href={href} className="ex-tabbar__item" aria-current={active === key ? "page" : undefined} aria-selected={active === key}>
            <Icon className="ex-ic" aria-hidden />
            {t.tabs[key]}
          </Link>
        ))}
        {quickAdd ? (
          <Button className="ex-tabbar__item ex-tabbar__add" onPress={openAdd}>
            <span className="ex-tabbar__addicon" aria-hidden>
              <Plus className="ex-ic" />
            </span>
            {t.add}
          </Button>
        ) : null}
      </nav>
    </div>
  );
}
