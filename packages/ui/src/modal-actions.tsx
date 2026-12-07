/**
 * The actions row of a dialog (UI-006), the same in every modal:
 *
 * - `start`: secondary content that is not an action (a « save as favourite »
 *   checkbox, a hint) — its own row, at the start edge, so it never pushes
 *   the buttons onto another line;
 * - `children`: the buttons, **primary last** — aligned at the end edge on
 *   one row from the `sm` breakpoint; below it, full width and stacked with
 *   the primary on top (thumb reach), above the bottom safe area.
 *
 * Wrapping is therefore intentional, never accidental: a button is never
 * left alone at the start of a second line. RTL mirrors through logical
 * properties.
 */

import type { ReactNode } from "react";

export function ModalActions({ start, children, className = "" }: { start?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={`modal-actions flex w-full flex-col gap-3 pb-[env(safe-area-inset-bottom,0px)] sm:pb-0 ${className}`}>
      {start ? <div className="min-w-0 self-start">{start}</div> : null}
      <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:flex-nowrap sm:items-center sm:justify-end [&>*]:w-full sm:[&>*]:w-auto">{children}</div>
    </div>
  );
}
