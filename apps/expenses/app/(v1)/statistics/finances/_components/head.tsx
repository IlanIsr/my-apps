/** Page head and KPI tile of the financial pages (design `fHead`, `kpiTile`); server-compatible. */

import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

export function PageHead({
  back,
  crumbs,
  title,
  icon: Icon,
  badges,
  sub,
  actions,
}: {
  back: { href: string; label: string };
  crumbs: string[];
  title: ReactNode;
  icon?: LucideIcon;
  badges?: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="cm-pagehead">
      <Link href={back.href} className="ex-btn ex-btn--ghost ex-btn--sm">
        <ChevronLeft className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />
        {back.label}
      </Link>
      <nav className="ex-crumbs" style={{ fontSize: 12 }} aria-label="breadcrumb">
        {crumbs.map((c, i) => (
          <span key={i} className="ex-row" style={{ gap: 4, display: "inline-flex" }}>
            {i > 0 ? <ChevronRight className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden /> : null}
            {c}
          </span>
        ))}
      </nav>
      <div className="cm-titlerow">
        <div style={{ minWidth: 0, flex: 1 }}>
          <h1 className="title-lg cm-title">
            {Icon ? (
              <span className="cm-avatar">
                <Icon className="ex-ic" aria-hidden />
              </span>
            ) : null}
            <span>{title}</span>
            {badges}
          </h1>
          {sub ? <div className="ex-subtle" style={{ fontSize: 13, marginTop: 2 }}>{sub}</div> : null}
        </div>
        {actions ? <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>{actions}</div> : null}
      </div>
    </div>
  );
}

export function Kpi({ label, value, meta }: { label: ReactNode; value: ReactNode; meta?: ReactNode }) {
  return (
    <div className="ex-kpi">
      <span className="ex-kpi__label">{label}</span>
      <span className="ex-kpi__value">{value}</span>
      {meta ? <span className="ex-kpi__meta">{meta}</span> : null}
    </div>
  );
}

