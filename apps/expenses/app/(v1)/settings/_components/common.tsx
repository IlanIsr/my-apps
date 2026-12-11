"use client";

/** Shared settings texts, the editor's save / cancel bar and the unsaved-change guard. */

import { CircleDot } from "lucide-react";
import { useEffect, useState } from "react";

import type { ActionCode, ActionResult } from "@/lib/v1/action";

import { Button } from "../../_ui/controls";
import { ConfirmDialog } from "../../_ui/feedback";
import type { FigureTexts } from "../../_ui/privacy";
import type { ChangeKind } from "./registry";
import type { ChangeKindTexts } from "./StHead";
import { useAppRouter } from "../../_ui/navigation";

export type { ChangeKind };

export interface CommonTexts {
  save: string;
  create: string;
  cancel: string;
  saved: string;
  edit: string;
  add: string;
  archive: string;
  reactivate: string;
  archived: string;
  merge: string;
  move: string;
  close: string;
  optional: string;
  defaults: string;
  unsaved: string;
  leave: { title: string; body: string; stay: string; confirm: string };
  sections: { expand: string; collapse: string };
  changeKinds: Record<ChangeKind, ChangeKindTexts>;
  errors: Record<ActionCode, string>;
  figures: FigureTexts;
  /** Built-in payment sources. */
  payments: { cash: string; cibus: string };
}

/** Wording of an action error (stable code → sentence). */
export function errorText(t: CommonTexts, r: ActionResult<unknown>): string | null {
  return r.ok ? null : t.errors[r.error];
}

/**
 * Warns before leaving a modified editor (design `unsaved` dialog): links
 * inside the app ask first; closing the tab triggers the browser's warning.
 */
export function useUnsavedGuard(dirty: boolean, c: CommonTexts) {
  const router = useAppRouter();
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    const intercept = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      e.preventDefault();
      e.stopPropagation();
      setPending(url.pathname + url.search);
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", intercept, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", intercept, true);
    };
  }, [dirty]);
  const dialog = (
    <ConfirmDialog
      isOpen={!!pending}
      onClose={() => setPending(null)}
      title={c.leave.title}
      description={c.leave.body}
      cancelLabel={c.leave.stay}
      confirmLabel={c.leave.confirm}
      danger
      onConfirm={() => {
        const to = pending;
        setPending(null);
        if (to) router.push(to);
      }}
    />
  );
  return dialog;
}

/** Sticky save / cancel bar of every settings editor (design `sFoot`). */
export function SaveBar({
  dirty,
  onSave,
  onCancel,
  saveLabel,
  disabled,
  left,
  c,
}: {
  dirty: boolean;
  onSave: () => void;
  onCancel: () => void;
  saveLabel?: string;
  disabled?: boolean;
  left?: React.ReactNode;
  c: CommonTexts;
}) {
  return (
    <div className="st-foot">
      {left}
      <span style={{ flex: 1 }} />
      {dirty ? (
        <span className="ex-subtle" style={{ fontSize: 12 }}>
          <CircleDot className="ex-ic ex-ic--sm" aria-hidden /> {c.unsaved}
        </span>
      ) : null}
      <Button variant="ghost" onClick={onCancel}>
        {c.cancel}
      </Button>
      <Button variant="primary" onClick={onSave} disabled={disabled}>
        {saveLabel ?? c.save}
      </Button>
    </div>
  );
}
