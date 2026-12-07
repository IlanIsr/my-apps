"use client";

/**
 * An on/off switch with its label — HeroUI's `Switch` composed the way its
 * anatomy requires: `Switch.Content` is the clickable `SwitchButton` and
 * **wraps** the control, so the track, the thumb and the label all toggle it
 * (one press = one change). A `Switch.Control` placed beside `Switch.Content`
 * is outside the button and does nothing when clicked — the defect this
 * component exists to prevent (UI-001).
 *
 * - `isPending`: an asynchronous save is running — the switch is disabled and
 *   `aria-busy`, so a second press cannot fire before the first one settles.
 * - Without visible text, pass `aria-label`.
 * - Keyboard (Space), touch and screen readers come from React Aria
 *   (`role="switch"`, `aria-checked` on the hidden input).
 */

import type { ReactNode } from "react";

import { Description } from "@heroui/react/description";
import { Switch } from "@heroui/react/switch";

export interface SwitchFieldProps {
  isSelected: boolean;
  onChange: (isSelected: boolean) => void;
  children?: ReactNode;
  description?: ReactNode;
  isDisabled?: boolean;
  isPending?: boolean;
  className?: string;
  /** Classes of the clickable row (track + label); default: one row, centred, gap 2. */
  contentClassName?: string;
  "aria-label"?: string;
}

export function SwitchField({
  isSelected,
  onChange,
  children,
  description,
  isDisabled,
  isPending,
  className = "",
  contentClassName,
  "aria-label": ariaLabel,
}: SwitchFieldProps) {
  const field = (
    <Switch
      isSelected={isSelected}
      onChange={onChange}
      isDisabled={isDisabled || isPending}
      aria-label={ariaLabel}
      className={isPending === undefined ? className : undefined}
    >
      <Switch.Content
        className={contentClassName ?? "flex flex-row items-center gap-2"}
      >
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
        {children}
      </Switch.Content>
      {description ? <Description>{description}</Description> : null}
    </Switch>
  );
  // React Aria does not forward aria-busy: a component that can be pending gets a wrapper carrying it
  if (isPending === undefined) return field;
  return (
    <div
      className={className}
      aria-busy={isPending || undefined}
      data-pending={isPending || undefined}
    >
      {field}
    </div>
  );
}
