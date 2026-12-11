"use client";

import type { ReactNode } from "react";

import { CheckboxField } from "@repo/ui/checkbox-field";

/** A checkbox with its label — the shared `CheckboxField` (`@repo/ui`): the box and the label both toggle it. */
export function Checkbox({
  checked,
  onChange,
  children,
  className,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <CheckboxField isSelected={checked} onChange={onChange} contentClassName={className ?? ""}>
      {children}
    </CheckboxField>
  );
}
