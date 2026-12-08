"use client";

/**
 * Feedback and containers from the design system: ConfirmDialog (impact
 * preview), Collapsible (meaningful summary, warnings visible when folded,
 * state persisted), Alert, EmptyState, StatusBadge.
 */

import { CircleCheck, Info, OctagonAlert, TriangleAlert, ChevronDown } from "lucide-react";
import { type ReactNode, useState, useTransition } from "react";

import { ModalActions } from "@repo/ui/modal-actions";
import { SimpleModal } from "@repo/ui/modal";

import { Button } from "./controls";

export interface ImpactRow {
  label: ReactNode;
  from?: ReactNode;
  to?: ReactNode;
  /** A badge or emphasis instead of from → to. */
  note?: ReactNode;
}

/**
 * Confirmation with an impact preview, for sensitive operations (merges,
 * deletions, bulk edits, type changes, closed-month edits). The confirm
 * button names the action; `danger` only when data is removed or merged.
 */
export function ConfirmDialog({
  isOpen,
  onClose,
  title,
  description,
  impact,
  confirmLabel,
  cancelLabel,
  danger,
  onConfirm,
  confirmDisabled,
  children,
  error,
  size,
}: {
  /** A dialog with decisions to make (cards, tables) can be wider. */
  size?: "md" | "lg";
  isOpen: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  impact?: ImpactRow[];
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
  confirmDisabled?: boolean;
  children?: ReactNode;
  error?: string | null;
}) {
  const [pending, start] = useTransition();
  return (
    <SimpleModal
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      size={size}
      isDismissable={!pending}
      footer={
        <ModalActions>
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            {cancelLabel}
          </Button>
          <Button
            variant={danger ? "danger" : "primary"}
            onClick={() => start(async () => void (await onConfirm()))}
            disabled={pending || confirmDisabled}
          >
            {confirmLabel}
          </Button>
        </ModalActions>
      }
    >
      <div className="ex-stack">
        {description ? <div>{description}</div> : null}
        {impact && impact.length > 0 ? (
          <div className="ex-impact">
            {impact.map((row, i) => (
              <div className="ex-impact__row" key={i}>
                <span>{row.label}</span>
                {row.from !== undefined ? <span className="ex-impact__from">{row.from}</span> : null}
                {row.to !== undefined ? <b>{row.to}</b> : null}
                {row.note ?? null}
              </div>
            ))}
          </div>
        ) : null}
        {children}
        {error ? <Alert severity="danger">{error}</Alert> : null}
      </div>
    </SimpleModal>
  );
}

/**
 * A folding section (native details/summary). `end` holds the most severe
 * badge, visible open or folded. `onToggle` persists the state.
 */
export function Collapsible({
  title,
  summary,
  end,
  defaultOpen,
  onToggle,
  children,
}: {
  title: ReactNode;
  summary?: ReactNode;
  end?: ReactNode;
  defaultOpen?: boolean;
  onToggle?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <details className="ex-coll" open={defaultOpen} onToggle={(e) => onToggle?.((e.currentTarget as HTMLDetailsElement).open)}>
      <summary className="ex-coll__summary">
        <ChevronDown className="ex-ic ex-ic--sm ex-coll__chev" aria-hidden />
        <span className="ex-coll__title">{title}</span>
        {summary ? <span className="ex-muted body-sm">{summary}</span> : null}
        {end ? <span className="ex-coll__end">{end}</span> : null}
      </summary>
      <div className="ex-coll__body">{children}</div>
    </details>
  );
}

const SEVERITY_ICON = {
  danger: OctagonAlert,
  warning: TriangleAlert,
  info: Info,
  success: CircleCheck,
} as const;

export function Alert({
  severity,
  title,
  children,
  actions,
  quiet,
  "data-testid": testId,
}: {
  severity: keyof typeof SEVERITY_ICON;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  /** A notice present from the start whose text may change as the user types: not a live region (A11Y-001 — never re-announced on each keystroke). */
  quiet?: boolean;
  "data-testid"?: string;
}) {
  const Icon = SEVERITY_ICON[severity];
  return (
    <div className={`ex-alert ex-alert--${severity}`} role={quiet ? "note" : severity === "danger" ? "alert" : "status"} data-testid={testId}>
      <Icon className="ex-ic" aria-hidden />
      <div className="ex-alert__body">
        {title ? <div className="ex-alert__title">{title}</div> : null}
        {children ? <div>{children}</div> : null}
        {actions ? <div className="ex-alert__actions">{actions}</div> : null}
      </div>
    </div>
  );
}

export function EmptyState({ icon, title, children, actions }: { icon: ReactNode; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="ex-empty">
      <div className="ex-empty__art">{icon}</div>
      <div className="ex-empty__title">{title}</div>
      {children ? <div className="ex-empty__text">{children}</div> : null}
      {actions ? <div className="ex-empty__actions">{actions}</div> : null}
    </div>
  );
}

export function Badge({ tone, icon, children }: { tone: "neutral" | "brand" | "danger" | "warning" | "info" | "success" | "outline"; icon?: ReactNode; children: ReactNode }) {
  return (
    <span className={tone === "neutral" ? "ex-badge" : `ex-badge ex-badge--${tone}`}>
      {icon}
      {children}
    </span>
  );
}

/** Small hook: a busy flag + last error for inline forms. */
export function useAction() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return { pending, error, setError, start };
}
