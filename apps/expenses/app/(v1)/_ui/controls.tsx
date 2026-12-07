"use client";

/**
 * V1 controls: HeroUI components (through `@repo/ui`, the repo rule) dressed
 * in the approved design system's `ex-*` classes. Call sites stay DOM-like.
 */

import { type ReactNode, createContext, useContext, useId } from "react";

import { Button as HeroButton } from "@repo/ui/button";
import { CheckboxField } from "@repo/ui/checkbox-field";
import { ChoiceCards as SharedChoiceCards, type ChoiceCardOption } from "@repo/ui/choice-cards";
import { ComboBox } from "@repo/ui/combo-box";
import { Input } from "@repo/ui/input";
import { ListBox } from "@repo/ui/list-box";
import { Segmented as SharedSegmented } from "@repo/ui/segmented";
import { SelectField } from "@repo/ui/select-field";
import { SwitchField } from "@repo/ui/switch-field";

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
    <HeroButton className={cls} onPress={onClick} isDisabled={disabled} type={type} aria-label={iconOnly ? label : undefined} ref={iconOnly && label ? titleRef(label) : undefined}>
      {icon}
      {iconOnly ? null : (children ?? label)}
    </HeroButton>
  );
}

/**
 * Native tooltip of an icon-only action (its accessible name). React Aria's
 * Button does not forward `title`, so it is set on the DOM element.
 */
export function titleRef(title: string) {
  return (el: HTMLElement | null) => {
    if (el && el.getAttribute("title") !== title) el.setAttribute("title", title);
  };
}

/** The id of the enclosing Field's control: its label (and help / error) point at it. */
const FieldContext = createContext<{ id: string; describedBy?: string; invalid?: boolean } | null>(null);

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
      {/* UI-024: a field with an error marks its control invalid (same look for input, select and text area) */}
      <FieldContext.Provider value={{ id, describedBy: note, invalid: !!error }}>{children}</FieldContext.Provider>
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
  const isInvalid = invalid ?? field?.invalid;
  return (
    <Input
      id={id ?? field?.id}
      aria-describedby={field?.describedBy}
      className={`ex-input ${isInvalid ? "ex-input--invalid" : ""} ${className}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-invalid={isInvalid || undefined}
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

/** A select (shared `SelectField`: content centred, one chevron, ellipsis) dressed as a design field. */
export function Select({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
  className = "",
  size = "md",
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  options: Option[];
  "aria-label": string;
  className?: string;
  size?: "sm" | "md";
  placeholder?: string;
}) {
  const field = useContext(FieldContext);
  return (
    <SelectField
      value={value}
      onChange={onChange}
      options={options}
      aria-label={ariaLabel}
      aria-describedby={field?.describedBy}
      isInvalid={field?.invalid}
      placeholder={placeholder}
      size={size}
      className={className}
      triggerClassName={size === "sm" ? "ex-trigger ex-trigger--sm" : "ex-trigger"}
    />
  );
}

/** A checkbox (shared `CheckboxField`: the box and the label both toggle it). */
export function Checkbox({ checked, onChange, children, disabled, "aria-label": ariaLabel }: { checked: boolean; onChange: (v: boolean) => void; children?: ReactNode; disabled?: boolean; "aria-label"?: string }) {
  return (
    <CheckboxField className="ex-check" isSelected={checked} onChange={onChange} isDisabled={disabled} aria-label={ariaLabel}>
      {children}
    </CheckboxField>
  );
}

/**
 * A toggle for settings that apply immediately (shared `SwitchField`: track,
 * thumb and label all toggle it, once per press — UI-001). `pending` while
 * the change is being saved.
 */
export function Toggle({ checked, onChange, children, disabled, pending, description }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean; pending?: boolean; description?: ReactNode }) {
  return (
    <SwitchField className="ex-switch" isSelected={checked} onChange={onChange} isDisabled={disabled} isPending={pending} description={description}>
      {children}
    </SwitchField>
  );
}

/** Chips for one choice among a longer list (design: payment method chips) — shared `Segmented`, chips look. */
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
  return <SharedSegmented variant="chips" value={value} onChange={onChange} options={options} aria-label={ariaLabel} />;
}

/** Segmented control for 2–4 mutually exclusive options (design FormControls) — shared `Segmented`. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
  size,
  fullWidth,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  "aria-label": string;
  size?: "sm" | "md";
  fullWidth?: boolean;
}) {
  return <SharedSegmented value={value} onChange={onChange} options={options} aria-label={ariaLabel} size={size} fullWidth={fullWidth} />;
}

/** Choice cards for a setting with explanations (UI-002) — shared `ChoiceCards`. */
export function ChoiceCards<T extends string>(props: { value: T; onChange: (v: T) => void; options: ChoiceCardOption<T>[]; "aria-label": string; columns?: 1 | 2 | 3; disabled?: boolean }) {
  return <SharedChoiceCards value={props.value} onChange={props.onChange} options={props.options} aria-label={props["aria-label"]} columns={props.columns} isDisabled={props.disabled} />;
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
