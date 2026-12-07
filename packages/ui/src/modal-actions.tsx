/**
 * The actions row of a dialog (UI-006, UI-019, UI-042), the same in every
 * modal:
 *
 * - `start`: secondary content that is not an action (a « save as favourite »
 *   checkbox, a hint), at the start edge;
 * - `cancel`: the dismissing button, next to the actions on a wide screen,
 *   beside `start` on a narrow one (always reachable, never a row of its own);
 * - `children`: the other buttons, **primary last**, at the end edge.
 *
 * One line when there is room (start … cancel · secondary · primary). On a
 * narrow screen, two compact rows: `start` and `cancel`, then the actions
 * side by side at equal width — never a tall stack eating the space a form
 * needs when the keyboard is open. Wrapping is intentional (a whole group
 * moves, a button is never left alone), above the bottom safe area; RTL
 * mirrors through logical properties.
 */

import type { ReactNode } from "react";

export function ModalActions({ start, cancel, children, className = "" }: { start?: ReactNode; cancel?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={`modal-actions flex w-full flex-wrap items-center gap-x-3 gap-y-2 pb-[env(safe-area-inset-bottom,0px)] sm:pb-0 ${className}`}>
      {start ? <div className="min-w-0 flex-[1_1_12rem]">{start}</div> : null}
      {cancel ? <div className={`shrink-0 ${start ? "" : "me-auto sm:me-0"} sm:ms-auto [&>*]:w-full`}>{cancel}</div> : null}
      <div className={`grid min-w-0 basis-full auto-cols-fr grid-flow-col gap-2 sm:flex sm:basis-auto sm:flex-nowrap sm:items-center sm:justify-end ${cancel ? "" : "sm:ms-auto"} [&>*]:min-w-0`}>{children}</div>
    </div>
  );
}
