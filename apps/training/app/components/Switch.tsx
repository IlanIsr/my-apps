"use client";

import type { ReactNode } from "react";

import { SwitchField } from "@repo/ui/switch-field";

/** An on/off toggle with its label — the shared `SwitchField` (`@repo/ui`): the whole row (track + `children`) toggles it. */
export function Switch({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <SwitchField isSelected={checked} onChange={onChange} contentClassName="gap-2.5 text-sm font-medium">
      {children}
    </SwitchField>
  );
}
