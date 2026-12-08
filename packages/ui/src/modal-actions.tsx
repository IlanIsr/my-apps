/**
 * The actions row of a dialog (UI-006, UI-019, UI-042), the same in every
 * modal:
 *
 * - `start`: secondary content that is not an action (a « save as favourite »
 *   checkbox, a hint), at the start edge;
 * - `cancel`: the dismissing button, next to the actions;
 * - `children`: the other buttons, **primary last**, at the end edge.
 *
 * One line when there is room (start … cancel · secondary · primary). On a
 * narrow screen, two compact rows: `start`, then cancel and the actions side
 * by side (the actions sharing the width, a long label wrapping inside its
 * button) — never a tall stack eating the space a form needs when the
 * keyboard is open. Wrapping is intentional (a whole group moves, a button is
 * never left alone), above the bottom safe area; RTL mirrors through logical
 * properties.
 */

import type { ReactNode } from "react";

export function ModalActions({ start, cancel, children, className = "" }: { start?: ReactNode; cancel?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={`modal-actions flex w-full flex-wrap items-center gap-x-3 gap-y-2 pb-[env(safe-area-inset-bottom,0px)] sm:pb-0 ${className}`}>
      {start ? <div className="min-w-0 basis-full sm:basis-auto sm:flex-[1_1_12rem]">{start}</div> : null}
      <div className="flex w-full min-w-0 items-stretch gap-2 sm:ms-auto sm:w-auto sm:items-center [&>*]:min-w-0 [&>*]:flex-1 sm:[&>*]:flex-none">
        {cancel ? <div className="flex-none! [&>*]:h-full">{cancel}</div> : null}
        {children}
      </div>
    </div>
  );
}
