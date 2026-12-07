/**
 * The head of a V1 page (UI-011): breadcrumb, title with its badges and
 * actions, then a description — one layout and one spacing scale (design
 * tokens) everywhere instead of per-page margins. `band` keeps the design's
 * page band (`ov-pagehead`: surface background and bottom border).
 */

import type { ReactNode } from "react";

export function PageHeader({ crumbs, crumbsLabel, title, badges, actions, description, band = true }: { crumbs?: ReactNode; crumbsLabel?: string; title: ReactNode; badges?: ReactNode; actions?: ReactNode; description?: ReactNode; band?: boolean }) {
  return (
    <header className={`ex-page-head${band ? " ov-pagehead" : ""}`}>
      {crumbs ? (
        <nav className="ex-page-head__crumbs" aria-label={crumbsLabel}>
          {crumbs}
        </nav>
      ) : null}
      <div className="ex-page-head__row">
        <h1 className="title-lg ex-page-head__title">{title}</h1>
        {badges}
        {actions ? <div className="ex-page-head__actions">{actions}</div> : null}
      </div>
      {description ? <p className="ex-page-head__desc">{description}</p> : null}
    </header>
  );
}
