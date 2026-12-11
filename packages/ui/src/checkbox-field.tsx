"use client";

/**
 * A checkbox with its label — HeroUI's `Checkbox` with `Checkbox.Content`
 * (the clickable `CheckboxButton`) wrapping the box, so the box and the
 * label both toggle it, once per press (same anatomy rule as `SwitchField`).
 * Without visible text, pass `aria-label`.
 */

import type { ReactNode } from "react";

import { Checkbox } from "@heroui/react/checkbox";

export interface CheckboxFieldProps {
  isSelected: boolean;
  onChange: (isSelected: boolean) => void;
  children?: ReactNode;
  isDisabled?: boolean;
  isIndeterminate?: boolean;
  className?: string;
  /** Classes of the clickable row (box + label); default: one row, centred, gap 2. */
  contentClassName?: string;
  "aria-label"?: string;
}

export function CheckboxField({
  isSelected,
  onChange,
  children,
  isDisabled,
  isIndeterminate,
  className,
  contentClassName,
  "aria-label": ariaLabel,
}: CheckboxFieldProps) {
  return (
    <Checkbox
      isSelected={isSelected}
      onChange={onChange}
      isDisabled={isDisabled}
      isIndeterminate={isIndeterminate}
      aria-label={ariaLabel}
      className={className}
    >
      <Checkbox.Content
        className={contentClassName ?? "flex flex-row items-center gap-2"}
      >
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
        {children}
      </Checkbox.Content>
    </Checkbox>
  );
}
