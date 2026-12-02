"use client";

/**
 * Building blocks of the financial workflow pages (design `fHead`,
 * `kpiTile`, `fsect`, amount fields, freshness and reliability badges).
 */

import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";

import type { FreshnessStatus } from "@/domain/balances";
import { parseShekels } from "@/domain/money";
import type { ActionResult } from "@/lib/v1/action";

import { Badge } from "../../../_ui/feedback";
import { useToast } from "../../../_ui/Toast";
import type { CommonTexts } from "../../../settings/_components/common";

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

/** An amount typed in shekels (« 1 234,50 »); `signed` allows a leading minus (overdrawn balances). */
export function MoneyInput({
  value,
  onChange,
  invalid,
  label,
  placeholder = "0,00",
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  invalid?: boolean;
  label: string;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  return (
    <div className={`ex-amount-input ${invalid ? "ex-input--invalid" : ""}`} style={{ height: 44 }}>
      <input
        className="ex-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        inputMode="decimal"
        placeholder={placeholder}
        aria-label={label}
        aria-invalid={invalid || undefined}
        autoFocus={autoFocus}
        dir="ltr"
      />
      <span className="ex-amount-input__cur">₪</span>
    </div>
  );
}

/** Shekels typed → agorot; `allowNegative` for balances. null when empty or invalid. */
export function agorotOf(input: string, allowNegative = false): number | null {
  const s = input.trim();
  if (!s) return null;
  const neg = allowNegative && /^[-−]/.test(s);
  const v = parseShekels(neg ? s.replace(/^[-−]\s*/, "") : s);
  return v === null ? null : neg ? -v : v;
}

export interface FreshnessTexts {
  recent: string;
  attention: string;
  old: string;
  never: string;
  days: (n: number) => string;
}

export function FreshnessBadge({ status, ageDays, t }: { status: FreshnessStatus; ageDays: number | null; t: FreshnessTexts }) {
  const tone = status === "recent" ? "success" : status === "old" ? "danger" : "warning";
  return (
    <Badge tone={tone}>
      {t[status]}
      {status !== "recent" && ageDays !== null ? ` · ${t.days(ageDays)}` : ""}
    </Badge>
  );
}

/** Runs a server action from a dialog: shows the error, or toasts, refreshes the page and closes. */
export function useRun(c: CommonTexts) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = <T,>(fn: () => Promise<ActionResult<T>>, done: string, after?: (data: T) => void) =>
    new Promise<boolean>((resolve) =>
      start(async () => {
        setError(null);
        const r = await fn();
        if (!r.ok) {
          setError(c.errors[r.error]);
          resolve(false);
          return;
        }
        toast(done);
        router.refresh();
        after?.(r.data);
        resolve(true);
      }),
    );
  return { run, pending, error, setError };
}

export const todayInput = (today: string) => today;
