"use client";

import type { ReactNode } from "react";

import { CheckboxField } from "@repo/ui/checkbox-field";

/**
 * A checkbox with its label — HeroUI's `Checkbox` (via `@repo/ui/checkbox`).
 * The shared `CheckboxField`: the whole row (box + `children`, styled by `className`) toggles it.
 */
export function Checkbox({
  checked,
  disabled,
  onChange,
  children,
  className,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <CheckboxField isSelected={checked} isDisabled={disabled} onChange={onChange} contentClassName={className ?? ""}>
      {children}
    </CheckboxField>
  );
}
