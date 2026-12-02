"use client";

/**
 * V1 controls: HeroUI components (through `@repo/ui`, the repo rule) dressed
 * in the approved design system's `ex-*` classes. Call sites stay DOM-like.
 */

import { type ReactNode, createContext, useContext, useId } from "react";

import { Button as HeroButton } from "@repo/ui/button";
import { Checkbox as HeroCheckbox } from "@repo/ui/checkbox";
import { ComboBox } from "@repo/ui/combo-box";
import { Input } from "@repo/ui/input";
import { ListBox } from "@repo/ui/list-box";
import { Select as HeroSelect } from "@repo/ui/select";
import { Switch as HeroSwitch } from "@repo/ui/switch";
import { ToggleButton } from "@repo/ui/toggle-button";
import { ToggleButtonGroup } from "@repo/ui/toggle-button-group";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "link";

export function Button({
  variant = "secondary",
  size,
  icon,
  iconOnly,
  label,
  onClick,
  disabled,
  type = "button",
  className = "",
  children,
}: {
  variant?: ButtonVariant;
  size?: "sm" | "lg";
  icon?: ReactNode;
  /** Icon-only button: `label` becomes its accessible name. */
  iconOnly?: boolean;
  label?: string;
  onClick?: () => void;
  disabled?: boolean;
  type?: "button" | "submit";
  className?: string;
  children?: ReactNode;
}) {
  const cls = ["ex-btn", `ex-btn--${variant}`, size ? `ex-btn--${size}` : "", iconOnly ? "ex-btn--icon" : "", className].join(" ");
  return (
    <HeroButton className={cls} onPress={onClick} isDisabled={disabled} type={type} aria-label={iconOnly ? label : undefined}>
      {icon}
      {iconOnly ? null : (children ?? label)}
    </HeroButton>
  );
}

/** The id of the enclosing Field's control: its label (and help / error) point at it. */
const FieldContext = createContext<{ id: string; describedBy?: string } | null>(null);

export function Field({
  label,
  optional,
  help,
  error,
  children,
  htmlFor,
}: {
  label: string;
  optional?: string;
  help?: ReactNode;
  error?: string | null;
  children: ReactNode;
  htmlFor?: string;
}) {
  const auto = useId();
  const id = htmlFor ?? auto;
  const note = error ? `${id}-error` : help ? `${id}-help` : undefined;
  return (
    <div className="ex-field">
      <label className="ex-label" htmlFor={id} id={`${id}-label`}>
        {label}
        {optional ? <span className="ex-label__opt"> {optional}</span> : null}
      </label>
      <FieldContext.Provider value={{ id, describedBy: note }}>{children}</FieldContext.Provider>
      {help && !error ? (
        <span className="ex-help" id={`${id}-help`}>
          {help}
        </span>
      ) : null}
      {error ? (
        <span className="ex-error" role="alert" id={`${id}-error`}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function TextInput({
  id,
  value,
  onChange,
  placeholder,
  invalid,
  maxLength,
  inputMode,
  autoFocus,
  dir,
  type,
  max,
  className = "",
  "aria-label": ariaLabel,
}: {
  id?: string;
  className?: string;
  type?: "text" | "date";
  max?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  invalid?: boolean;
  maxLength?: number;
  inputMode?: "text" | "decimal" | "numeric" | "search";
  autoFocus?: boolean;
  dir?: "auto" | "ltr" | "rtl";
  "aria-label"?: string;
}) {
  const field = useContext(FieldContext);
  return (
    <Input
      id={id ?? field?.id}
      aria-describedby={field?.describedBy}
      className={`ex-input ${invalid ? "ex-input--invalid" : ""} ${className}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-invalid={invalid || undefined}
      maxLength={maxLength}
      inputMode={inputMode}
      autoFocus={autoFocus}
      dir={type === "date" ? "ltr" : (dir ?? "auto")}
      type={type}
      max={max}
      aria-label={ariaLabel}
    />
  );
}

export interface Option {
  key: string;
  label: string;
}

export function Select({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
  className = "",
}: {
  value: string;
  onChange: (value: string) => void;
  options: Option[];
  "aria-label": string;
  className?: string;
}) {
  return (
    <HeroSelect value={value} onChange={(k) => k !== null && onChange(String(k))} aria-label={ariaLabel} className={`min-w-0 ${className}`}>
      <HeroSelect.Trigger className="ex-select">
        <HeroSelect.Value className="min-w-0 truncate" />
        <HeroSelect.Indicator />
      </HeroSelect.Trigger>
      <HeroSelect.Popover>
        <ListBox>
          {options.map((o) => (
            <ListBox.Item key={o.key} id={o.key} textValue={o.label} className="pe-10">
              {o.label}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </HeroSelect.Popover>
    </HeroSelect>
  );
}

export function Checkbox({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <HeroCheckbox className="ex-check" isSelected={checked} onChange={onChange}>
      <HeroCheckbox.Control>
        <HeroCheckbox.Indicator />
      </HeroCheckbox.Control>
      <HeroCheckbox.Content>{children}</HeroCheckbox.Content>
    </HeroCheckbox>
  );
}

/** A toggle for settings that apply immediately. */
export function Toggle({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean }) {
  return (
    <HeroSwitch className="ex-switch" isSelected={checked} onChange={onChange} isDisabled={disabled}>
      <HeroSwitch.Control>
        <HeroSwitch.Thumb />
      </HeroSwitch.Control>
      <HeroSwitch.Content>{children}</HeroSwitch.Content>
    </HeroSwitch>
  );
}

/** Chips for one choice among a longer list (design: payment method chips). */
export function Chips<T extends string>({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  "aria-label": string;
}) {
  return (
    <ToggleButtonGroup
      className="ex-chips"
      aria-label={ariaLabel}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[value]}
      onSelectionChange={(keys) => {
        const [k] = keys;
        if (k !== undefined) onChange(String(k) as T);
      }}
    >
      {options.map((o) => (
        <ToggleButton key={o.value} id={o.value} className="ex-chip">
          {o.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

/** Segmented control for 2–4 mutually exclusive options (design FormControls). */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  "aria-label": string;
}) {
  return (
    <ToggleButtonGroup
      className="ex-seg"
      aria-label={ariaLabel}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[value]}
      onSelectionChange={(keys) => {
        const [k] = keys;
        if (k !== undefined) onChange(String(k) as T);
      }}
    >
      {options.map((o) => (
        <ToggleButton key={o.value} id={o.value}>
          {o.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

/**
 * Free text with suggestions (HeroUI ComboBox, custom values allowed):
 * controlled by its text; `onPick` fires with the chosen suggestion's key.
 */
export function Combo({
  value,
  onChange,
  options,
  onPick,
  placeholder,
  "aria-label": ariaLabel,
}: {
  value: string;
  onChange: (text: string) => void;
  options: Option[];
  onPick?: (key: string) => void;
  placeholder?: string;
  "aria-label": string;
}) {
  const field = useContext(FieldContext);
  const q = value.trim().toLowerCase();
  const shown = (q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options).slice(0, 50);
  return (
    <ComboBox
      aria-label={ariaLabel}
      allowsCustomValue
      allowsEmptyCollection
      menuTrigger="input"
      inputValue={value}
      onInputChange={onChange}
      onSelectionChange={(key) => {
        if (key === null) return;
        const o = options.find((x) => x.key === String(key));
        if (o) onChange(o.label);
        onPick?.(String(key));
      }}
      items={shown}
      className="min-w-0"
      fullWidth
    >
      <ComboBox.InputGroup>
        <Input id={field?.id} className="ex-input" placeholder={placeholder} dir="auto" />
        <ComboBox.Trigger />
      </ComboBox.InputGroup>
      <ComboBox.Popover>
        <ListBox>
          {(o: Option) => (
            <ListBox.Item id={o.key} textValue={o.label}>
              {o.label}
            </ListBox.Item>
          )}
        </ListBox>
      </ComboBox.Popover>
    </ComboBox>
  );
}
