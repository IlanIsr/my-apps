"use client";

/**
 * A single-choice select (HeroUI `Select` + `ListBox`) whose trigger centres
 * its content (UI-003 / UI-005): HeroUI's trigger is an `inline-flex` that
 * relies on its own vertical padding — an app class that changes the height
 * or the padding left the value at the top. Here the trigger aligns its
 * items itself, the value truncates with an ellipsis (full text in the
 * list), and the chevron is HeroUI's indicator only (never a second one
 * drawn by the app). Sizes `sm` / `md` / `lg`; optional leading icon;
 * placeholder when nothing is chosen; RTL and themes from React Aria and the
 * HeroUI variables.
 *
 * UI-021: HeroUI positions its chevron absolutely and reserves room for it
 * with the trigger's end padding — an app that sets its own padding (any
 * design field does) let a long, truncated value run under the chevron. The
 * chevron is part of the flex row here, so the value always stops before it
 * whatever the app's padding. In the list, long options wrap (full label);
 * the list never exceeds the viewport width.
 *
 * UI-024: `isInvalid` marks the trigger (`data-invalid`; React Aria keeps the
 * invalid state on its hidden native select) and draws the danger border with
 * priority over an app's own field border; the error text is tied to the
 * trigger itself with `aria-describedby`, so it is read with the field.
 */

import type { ReactNode } from "react";

import { ListBox } from "@heroui/react/list-box";
import { Select } from "@heroui/react/select";

export interface SelectOption {
  key: string;
  label: string;
  isDisabled?: boolean;
}

export interface SelectFieldProps {
  value: string | null;
  onChange: (key: string) => void;
  options: readonly SelectOption[];
  "aria-label"?: string;
  "aria-labelledby"?: string;
  /** The ids of the help / error text describing the field. */
  "aria-describedby"?: string;
  id?: string;
  placeholder?: string;
  size?: "sm" | "md" | "lg";
  startContent?: ReactNode;
  isDisabled?: boolean;
  isInvalid?: boolean;
  className?: string;
  /** App styling of the trigger box (height, border, radius) — never its alignment. */
  triggerClassName?: string;
}

const SIZE = {
  sm: "min-h-8 py-1 text-[13px]",
  md: "min-h-9 py-1.5 text-sm",
  lg: "min-h-11 py-2 text-base",
} as const;

export function SelectField({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
  "aria-labelledby": labelledBy,
  "aria-describedby": describedBy,
  id,
  placeholder,
  size = "md",
  startContent,
  isDisabled,
  isInvalid,
  className = "",
  triggerClassName = "",
}: SelectFieldProps) {
  return (
    <Select
      value={value}
      onChange={(k: string | number | null) =>
        k !== null && onChange(String(k))
      }
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      id={id}
      placeholder={placeholder}
      isDisabled={isDisabled}
      isInvalid={isInvalid}
      className={`select-field min-w-0 ${className}`}
    >
      <Select.Trigger
        data-invalid={isInvalid || undefined}
        aria-describedby={describedBy}
        className={`${SIZE[size]} ${triggerClassName} flex w-full items-center gap-2 pe-2 ${isInvalid ? "!border-[var(--danger)] !shadow-[0_0_0_1px_var(--danger)]" : ""}`}
      >
        {startContent ? (
          <span className="inline-flex shrink-0 items-center text-[var(--muted)]">
            {startContent}
          </span>
        ) : null}
        <Select.Value className="min-w-0 flex-1 truncate text-start leading-5" />
        {/* in the flex row (not absolute): the value always stops before it */}
        <Select.Indicator className="static my-0 shrink-0" />
      </Select.Trigger>
      <Select.Popover className="max-w-[calc(100vw-24px)]">
        <ListBox>
          {options.map((o) => (
            <ListBox.Item
              key={o.key}
              id={o.key}
              textValue={o.label}
              isDisabled={o.isDisabled}
              // (the wrapping is the item's own: the trigger shows the label truncated, never a wrapped copy)
              className="pe-10 text-start break-words whitespace-normal"
            >
              {o.label}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  );
}
