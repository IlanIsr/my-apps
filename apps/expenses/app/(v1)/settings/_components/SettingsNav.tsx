"use client";

/**
 * Settings navigation (design §6): groups with their pages, searchable by
 * title, description and keywords. Only pages that exist are listed — a
 * group appears once one of its pages is built.
 */

import { Search } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMemo, useState } from "react";

import { TextInput } from "../../_ui/controls";

export const SETTINGS_PAGES = [
  { group: "general", key: "general", href: "/settings/general" },
  { group: "references", key: "categories", href: "/settings/categories" },
  { group: "references", key: "merchants", href: "/settings/merchants" },
  { group: "references", key: "accounts", href: "/settings/accounts" },
] as const;

export type SettingsGroup = (typeof SETTINGS_PAGES)[number]["group"];
export type SettingsPage = (typeof SETTINGS_PAGES)[number]["key"];

export interface SettingsNavTexts {
  title: string;
  search: string;
  noResults: string;
  groups: Record<SettingsGroup, string>;
  pages: Record<SettingsPage, { title: string; description: string; keywords: string }>;
}

function norm(s: string) {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function SettingsNav({ t }: { t: SettingsNavTexts }) {
  const pathname = usePathname();
  const [query, setQuery] = useState("");
  const pages = useMemo(() => {
    const q = norm(query.trim());
    return SETTINGS_PAGES.filter((p) => {
      if (!q) return true;
      const text = t.pages[p.key];
      return norm(`${text.title} ${text.description} ${text.keywords} ${t.groups[p.group]}`).includes(q);
    });
  }, [query, t]);
  const groups = [...new Set(pages.map((p) => p.group))];
  return (
    <nav aria-label={t.title} className="ex-stack">
      <h2 className="title-md">{t.title}</h2>
      <div className="ex-search">
        <Search className="ex-ic ex-ic--sm" aria-hidden />
        <TextInput value={query} onChange={setQuery} placeholder={t.search} aria-label={t.search} inputMode="search" />
      </div>
      {groups.length === 0 ? <p className="ex-muted body-sm">{t.noResults}</p> : null}
      {groups.map((g) => (
        <div key={g}>
          <div className="label ex-subtle mb-1">{t.groups[g]}</div>
          <ul className="ex-stack" style={{ gap: "var(--space-1)" }}>
            {pages
              .filter((p) => p.group === g)
              .map((p) => {
                const active = pathname.startsWith(p.href);
                return (
                  <li key={p.key}>
                    <Link
                      href={p.href}
                      aria-current={active ? "page" : undefined}
                      className={`block rounded-[var(--radius-sm)] px-3 py-2 ${active ? "bg-[var(--brand-soft)] text-[var(--brand-ink)]" : "hover:bg-[var(--surface-hover)]"}`}
                    >
                      <div className="body-strong">{t.pages[p.key].title}</div>
                      <div className="caption ex-subtle">{t.pages[p.key].description}</div>
                    </Link>
                  </li>
                );
              })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
