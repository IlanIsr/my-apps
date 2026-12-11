/** Page head and KPI tile of the financial pages (design `fHead`, `kpiTile`); server-compatible. */

import { ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { PageHeader } from "../../../_ui/PageHeader";

/**
 * Financial and commerce pages: the shared page head (UI-020: the back arrow
 * and the breadcrumb on one line, the title below) with the page's icon.
 */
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
    <PageHeader
      band={false}
      back={back}
      crumbsLabel="breadcrumb"
      crumbs={crumbs.map((c, i) => (
        <span key={i} className="ex-row" style={{ gap: 4, display: "inline-flex" }}>
          {i > 0 ? <ChevronRight className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden /> : null}
          {i === 0 || i < crumbs.length - 1 ? c : <span>{c}</span>}
        </span>
      ))}
      titleIcon={
        Icon ? (
          <span className="cm-avatar">
            <Icon className="ex-ic" aria-hidden />
          </span>
        ) : null
      }
      title={title}
      badges={badges}
      actions={actions}
      description={sub}
    />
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

