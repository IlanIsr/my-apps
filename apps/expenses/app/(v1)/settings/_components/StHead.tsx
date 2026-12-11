/**
 * Settings page header (design `sHead`): breadcrumbs Paramètres › group ›
 * page (› record), title with its icon and change-kind tag, subtitle,
 * actions; on mobile a back link to the list (or to the page from a record).
 */

import { Calculator, ChevronLeft, ChevronRight, FilePen, type LucideIcon, SlidersHorizontal, TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { type ChangeKind, type SettingsPage, pageOf } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";

export interface ChangeKindTexts {
  label: string;
  definition: string;
}

const KIND_TONE: Record<ChangeKind, string> = { configuration: "", calculation: "info", reference: "warning", sensitive: "danger" };
const KIND_ICON: Record<ChangeKind, LucideIcon> = { configuration: SlidersHorizontal, calculation: Calculator, reference: FilePen, sensitive: TriangleAlert };

export function KindTag({ kind, t }: { kind: ChangeKind; t: Record<ChangeKind, ChangeKindTexts> }) {
  const Icon = KIND_ICON[kind];
  return (
    <span title={t[kind].definition} className={`ex-badge ${KIND_TONE[kind] ? `ex-badge--${KIND_TONE[kind]}` : ""}`} style={{ height: 20 }}>
      <Icon className="ex-ic ex-ic--sm" aria-hidden />
      {t[kind].label}
    </span>
  );
}

export function StHead({
  page,
  nav,
  kinds,
  record,
  title,
  sub,
  kind,
  actions,
}: {
  page: SettingsPage;
  nav: SettingsNavTexts;
  kinds: Record<ChangeKind, ChangeKindTexts>;
  /** Set on an editor: the record's name in the breadcrumb. */
  record?: string;
  title?: string;
  sub?: ReactNode;
  kind?: ChangeKind | null;
  actions?: ReactNode;
}) {
  const p = pageOf(page);
  const Icon = p.icon;
  const pageTitle = nav.pages[page].title;
  const shownKind = kind === undefined ? (record ? null : p.kind) : kind;
  return (
    <div className="st-head">
      <Link href={record ? p.href : "/settings"} className="ex-btn ex-btn--ghost ex-btn--sm v1-mobile-only">
        <ChevronLeft className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
        {record ? pageTitle : nav.title}
      </Link>
      <nav className="ex-crumbs" style={{ fontSize: 12 }} aria-label={nav.title}>
        <Link href="/settings">{nav.title}</Link>
        <ChevronRight className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
        <span>{nav.groups[p.group]}</span>
        <ChevronRight className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
        {record ? (
          <>
            <Link href={p.href}>{pageTitle}</Link>
            <ChevronRight className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
            <span aria-current="page">{record}</span>
          </>
        ) : (
          <span aria-current="page">{pageTitle}</span>
        )}
      </nav>
      <div className="cm-titlerow">
        <div style={{ minWidth: 0, flex: 1 }}>
          <h1 className="title-md st-title">
            <span className="cm-avatar">
              <Icon className="ex-ic" aria-hidden />
            </span>
            <span>{title ?? pageTitle}</span>
            {shownKind ? <KindTag kind={shownKind} t={kinds} /> : null}
          </h1>
          {sub || !record ? <div className="ex-subtle cm-titlesub">{sub ?? nav.pages[page].description}</div> : null}
        </div>
        {actions ? <div className="cm-actions">{actions}</div> : null}
      </div>
    </div>
  );
}
