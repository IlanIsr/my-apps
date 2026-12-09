"use client";

/**
 * Building blocks of the financial workflow pages (design `fHead`,
 * `kpiTile`, `fsect`, amount fields, freshness and reliability badges).
 */

import { useState, useTransition } from "react";

import type { FreshnessStatus } from "@/domain/balances";
import { parseShekels } from "@/domain/money";
import type { ActionResult } from "@/lib/v1/action";

import { Badge } from "../../../_ui/feedback";
import { usePlanningTexts } from "../../../_ui/planning-texts";
import { useToast } from "../../../_ui/Toast";
import type { CommonTexts } from "../../../settings/_components/common";
import { useAppRouter } from "../../../_ui/navigation";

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

export function FreshnessBadge({ status, ageDays }: { status: FreshnessStatus; ageDays: number | null }) {
  const t = usePlanningTexts().finance.freshness;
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
  const router = useAppRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = <T,>(fn: () => Promise<ActionResult<T>>, done: string | ((data: T) => string), after?: (data: T) => void) =>
    new Promise<boolean>((resolve) =>
      start(async () => {
        setError(null);
        const r = await fn();
        if (!r.ok) {
          setError(c.errors[r.error]);
          resolve(false);
          return;
        }
        toast(typeof done === "function" ? done(r.data) : done);
        router.refresh();
        after?.(r.data);
        resolve(true);
      }),
    );
  return { run, pending, error, setError };
}

export const todayInput = (today: string) => today;
