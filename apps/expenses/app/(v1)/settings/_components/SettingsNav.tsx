"use client";

/**
 * Settings navigation (design `sNav`): searchable (titles, descriptions,
 * keywords, group names), groups collapsible with their pages; the current
 * page's group is open.
 */

import { ChevronDown, Search } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMemo, useState } from "react";

import { Button } from "@repo/ui/button";
import { Input } from "@repo/ui/input";

import { SETTINGS_GROUPS, SETTINGS_PAGES, type SettingsGroup, type SettingsPage } from "./registry";

export interface SettingsNavTexts {
  title: string;
  search: string;
  noResults: string;
  back: string;
  groups: Record<SettingsGroup, string>;
  pages: Record<SettingsPage, { title: string; description: string; keywords: string }>;
}

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function SettingsNav({ t }: { t: SettingsNavTexts }) {
  const pathname = usePathname();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Partial<Record<SettingsGroup, boolean>>>({});
  const current = SETTINGS_PAGES.find((p) => pathname.startsWith(p.href));
  const hits = useMemo(() => {
    const q = norm(query.trim());
    if (!q) return null;
    return SETTINGS_PAGES.filter((p) => {
      const x = t.pages[p.key];
      return norm(`${x.title} ${x.description} ${x.keywords} ${t.groups[p.group]}`).includes(q);
    });
  }, [query, t]);
  const groups = SETTINGS_GROUPS.filter((g) => SETTINGS_PAGES.some((p) => p.group === g.key));

  return (
    <nav className="ov-setnav st-nav" aria-label={t.title}>
      <label className="ex-search" style={{ marginBottom: 10, minWidth: 0 }}>
        <Search className="ex-ic ex-ic--sm" aria-hidden />
        <Input className="st-q" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.search} aria-label={t.search} />
      </label>
      {hits ? (
        hits.length ? (
          <div className="st-hits">
            {hits.map((p) => (
              <Link key={p.key} href={p.href} className="ov-setnav__i" onClick={() => setQuery("")}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "block" }}>{t.pages[p.key].title}</span>
                  <span className="ex-subtle" style={{ fontSize: 11 }}>
                    {t.groups[p.group]}
                  </span>
                </span>
              </Link>
            ))}
          </div>
        ) : (
          <div className="ex-subtle" style={{ fontSize: 13, padding: 8 }}>
            {t.noResults.replace("{q}", query)}
          </div>
        )
      ) : (
        groups.map(({ key, icon: Icon }) => {
          const isOpen = open[key] ?? (current ? current.group === key : key === "general");
          return (
            <div className="st-navgrp" key={key}>
              <Button className="ov-setnav__i" aria-expanded={isOpen} onPress={() => setOpen({ ...open, [key]: !isOpen })}>
                <Icon className="ex-ic ex-ic--sm" aria-hidden />
                <span style={{ flex: 1 }}>{t.groups[key]}</span>
                <ChevronDown className="ex-ic ex-ic--sm st-chev" aria-hidden />
              </Button>
              {isOpen ? (
                <div className="st-navsub">
                  {SETTINGS_PAGES.filter((p) => p.group === key).map((p) => (
                    <Link key={p.key} href={p.href} className="st-navlink" aria-current={current?.key === p.key ? "page" : "false"}>
                      {t.pages[p.key].title}
                    </Link>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })
      )}
    </nav>
  );
}
