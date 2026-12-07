"use client";

/**
 * One choice among a few options (HeroUI `ToggleButtonGroup`, single
 * selection, never empty). Two looks, one behaviour:
 *
 * - `variant="segmented"` (default): a compact bar of 2–4 options;
 * - `variant="chips"`: wrapping chips for a longer list.
 *
 * The selected option is distinguishable without colour (UI-002 / UI-007): a
 * check mark, a heavier weight and an accent border, plus a subtle accent
 * background; unselected options stay neutral. Colours come from the HeroUI
 * variables each app maps to its tokens (`--accent`, `--segment`,
 * `--default`, `--muted`, `--field-border`), so light / dark themes follow.
 * Arrow keys move between options, Space / Enter select; RTL mirrors the
 * order (React Aria). The mark is decorative; the state is exposed by
 * `aria-checked` on each option (radio semantics).
 */

import type { ReactNode } from "react";

import { ToggleButton } from "@heroui/react/toggle-button";
import { ToggleButtonGroup } from "@heroui/react/toggle-button-group";

/** The check mark of a selected option: selection is never shown by colour alone. */
function SelectionMark() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden="true"
      focusable="false"
      className="shrink-0"
    >
      <path
        d="M3.5 8.5 6.5 11.5 12.5 4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  /** Accessible text when `label` is not plain text. */
  textValue?: string;
  icon?: ReactNode;
  isDisabled?: boolean;
}

export interface SegmentedProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: readonly SegmentedOption<T>[];
  "aria-label": string;
  variant?: "segmented" | "chips";
  size?: "sm" | "md";
  isDisabled?: boolean;
  /** Stretch the options to the full width (segmented only). */
  fullWidth?: boolean;
  className?: string;
}

const SELECTED =
  "data-[selected=true]:border-[var(--accent)] data-[selected=true]:bg-[color-mix(in_oklab,var(--accent)_12%,var(--segment,var(--background)))] data-[selected=true]:font-semibold data-[selected=true]:text-[var(--accent)]";
const OPTION =
  "inline-flex cursor-[var(--cursor-interactive,pointer)] items-center justify-center gap-1.5 whitespace-nowrap border text-[var(--muted)] outline-none transition-colors motion-reduce:transition-none data-[hovered=true]:text-[var(--foreground)] data-[focus-visible=true]:outline-2 data-[focus-visible=true]:outline-offset-2 data-[focus-visible=true]:outline-[var(--focus,var(--accent))] data-[disabled=true]:cursor-not-allowed data-[disabled=true]:opacity-50";

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
  variant = "segmented",
  size = "md",
  isDisabled,
  fullWidth,
  className = "",
}: SegmentedProps<T>) {
  const chips = variant === "chips";
  const height =
    size === "sm" ? "min-h-7 px-2.5 text-xs" : "min-h-8 px-3 text-sm";
  return (
    <ToggleButtonGroup
      aria-label={ariaLabel}
      selectionMode="single"
      disallowEmptySelection
      isDisabled={isDisabled}
      selectedKeys={[value]}
      onSelectionChange={(keys: Set<string | number>) => {
        const [k] = keys;
        // (re-pressing the selected option is not a change)
        if (k !== undefined && String(k) !== value) onChange(String(k) as T);
      }}
      data-variant={variant}
      className={
        chips
          ? `segmented segmented--chips flex flex-wrap justify-start gap-1.5 ${className}`
          : `segmented inline-flex max-w-full flex-wrap items-stretch gap-0.5 rounded-[var(--field-radius,8px)] border border-[var(--field-border)] bg-[var(--default)] p-0.5 ${fullWidth ? "w-full" : ""} ${className}`
      }
    >
      {/* (too narrow for one line: the options wrap and each fills its row — never a lone option floating mid-row) */}
      {options.map((o) => (
        <ToggleButton
          key={o.value}
          id={o.value}
          aria-label={o.textValue}
          isDisabled={o.isDisabled}
          className={`${OPTION} ${SELECTED} ${height} ${
            chips
              ? "rounded-full border-[var(--field-border)] bg-[var(--segment,var(--background))] font-medium"
              : `rounded-[calc(var(--field-radius,8px)-2px)] border-transparent bg-transparent font-medium ${fullWidth ? "flex-1" : "flex-auto"}`
          }`}
        >
          {({ isSelected }: { isSelected: boolean }) => (
            <>
              {isSelected ? <SelectionMark /> : o.icon}
              <span className="min-w-0 truncate">{o.label}</span>
            </>
          )}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}
