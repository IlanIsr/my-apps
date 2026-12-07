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
      id={id}
      placeholder={placeholder}
      isDisabled={isDisabled}
      isInvalid={isInvalid}
      className={`select-field min-w-0 ${className}`}
    >
      <Select.Trigger
        className={`${SIZE[size]} ${triggerClassName} flex w-full items-center gap-2`}
      >
        {startContent ? (
          <span className="inline-flex shrink-0 items-center text-[var(--muted)]">
            {startContent}
          </span>
        ) : null}
        <Select.Value className="min-w-0 flex-1 truncate text-start leading-5" />
        <Select.Indicator className="shrink-0" />
      </Select.Trigger>
      <Select.Popover>
        <ListBox>
          {options.map((o) => (
            <ListBox.Item
              key={o.key}
              id={o.key}
              textValue={o.label}
              isDisabled={o.isDisabled}
              className="pe-10"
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
