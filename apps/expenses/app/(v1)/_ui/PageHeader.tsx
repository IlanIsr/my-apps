/**
 * The head of a V1 page (UI-011, UI-020): one navigation line — the back
 * arrow and the breadcrumb side by side —, then the title with its badges
 * and actions, then a description. One layout and one spacing scale (design
 * tokens) everywhere instead of per-page margins; `band` keeps the design's
 * page band (`ov-pagehead`: surface background and bottom border). The back
 * arrow is a real link with an accessible name (« Retour : … »); in Hebrew
 * the arrow and the trail mirror.
 */

import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

export interface PageBack {
  href: string;
  /** Where it goes back to (accessible name and tooltip). */
  label: string;
}

export function PageHeader({
  back,
  backLabel,
  crumbs,
  crumbsLabel,
  title,
  titleIcon,
  badges,
  actions,
  description,
  band = true,
}: {
  back?: PageBack;
  /** « Retour : {label} » — the sentence around the destination. */
  backLabel?: (label: string) => string;
  crumbs?: ReactNode;
  crumbsLabel?: string;
  title: ReactNode;
  titleIcon?: ReactNode;
  badges?: ReactNode;
  actions?: ReactNode;
  description?: ReactNode;
  band?: boolean;
}) {
  return (
    <header className={`ex-page-head${band ? " ov-pagehead" : ""}`}>
      {back || crumbs ? (
        <div className="ex-page-head__nav">
          {back ? (
            <Link href={back.href} className="ex-page-head__back" aria-label={backLabel ? backLabel(back.label) : back.label} title={back.label} data-testid="page-back">
              <ChevronLeft className="ex-ic ex-ic--flip" aria-hidden />
            </Link>
          ) : null}
          {crumbs ? (
            <nav className="ex-page-head__crumbs ex-crumbs" aria-label={crumbsLabel}>
              {crumbs}
            </nav>
          ) : null}
        </div>
      ) : null}
      <div className="ex-page-head__row">
        <h1 className="title-lg ex-page-head__title">
          {titleIcon}
          <span>{title}</span>
        </h1>
        {badges}
        {actions ? <div className="ex-page-head__actions">{actions}</div> : null}
      </div>
      {description ? <div className="ex-page-head__desc">{description}</div> : null}
    </header>
  );
}
