"use client";

/**
 * Choice cards (UI-002): one option among a few, each a card with a title
 * and an optional explanatory subtitle — HeroUI `RadioGroup` + `Radio` (the
 * clickable `Radio.Content` wraps the whole card). Selected: accent border,
 * subtle accent background, a check mark and a heavier title; unselected:
 * neutral. Arrow keys move the selection (radio group), RTL mirrors, the
 * state is exposed by the radio input (`aria-checked`), never by colour
 * alone.
 */

import type { ReactNode } from "react";

import { Radio } from "@heroui/react/radio";
import { RadioGroup } from "@heroui/react/radio-group";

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

export interface ChoiceCardOption<T extends string> {
  value: T;
  label: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  isDisabled?: boolean;
}

export interface ChoiceCardsProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: readonly ChoiceCardOption<T>[];
  "aria-label": string;
  isDisabled?: boolean;
  /** Cards per row from the `sm` breakpoint (one per row below). */
  columns?: 1 | 2 | 3;
  className?: string;
}

export function ChoiceCards<T extends string>({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
  isDisabled,
  columns = 2,
  className = "",
}: ChoiceCardsProps<T>) {
  const cols =
    columns === 1 ? "" : columns === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2";
  return (
    <RadioGroup
      value={value}
      onChange={(v: string) => onChange(v as T)}
      aria-label={ariaLabel}
      isDisabled={isDisabled}
      className={`choice-cards grid grid-cols-1 gap-2 ${cols} ${className}`}
    >
      {options.map((o) => (
        <Radio
          key={o.value}
          value={o.value}
          isDisabled={o.isDisabled}
          className="min-w-0"
        >
          <Radio.Content
            className={
              "group flex h-full w-full cursor-[var(--cursor-interactive,pointer)] items-start gap-3 rounded-[var(--field-radius,8px)] border border-[var(--field-border)] bg-[var(--field-background,var(--background))] p-3 text-start outline-none transition-colors motion-reduce:transition-none " +
              "data-[hovered=true]:border-[var(--muted)] data-[focus-visible=true]:outline-2 data-[focus-visible=true]:outline-offset-2 data-[focus-visible=true]:outline-[var(--focus,var(--accent))] " +
              "data-[selected=true]:border-2 data-[selected=true]:border-[var(--accent)] data-[selected=true]:bg-[color-mix(in_oklab,var(--accent)_8%,var(--field-background,var(--background)))] data-[disabled=true]:cursor-not-allowed data-[disabled=true]:opacity-50"
            }
          >
            <Radio.Control className="mt-0.5 shrink-0">
              <Radio.Indicator />
            </Radio.Control>
            {o.icon ? (
              <span className="mt-0.5 shrink-0 text-[var(--muted)]">
                {o.icon}
              </span>
            ) : null}
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="font-medium text-[var(--foreground)] group-data-[selected=true]:font-semibold">
                {o.label}
              </span>
              {o.description ? (
                <span className="text-xs leading-snug text-[var(--muted)]">
                  {o.description}
                </span>
              ) : null}
            </span>
            <span className="hidden shrink-0 text-[var(--accent)] group-data-[selected=true]:inline-flex">
              <SelectionMark />
            </span>
          </Radio.Content>
        </Radio>
      ))}
    </RadioGroup>
  );
}
