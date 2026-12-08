"use client";

/**
 * HeroUI's `ComboBox`, re-exported unchanged (see `select.tsx` for why
 * `@repo/ui` is the override seam), plus `ComboField`.
 *
 * `ComboField` — free text with suggestions (custom values allowed), the
 * everyday composition. UI-021 (follow-up): HeroUI positions the chevron
 * absolutely and reserves room for it with the input's end padding; an app
 * that sets its own field padding (any design field does) let the text or
 * the placeholder — longer in some languages — run under the chevron. Here
 * the end padding is reserved with priority over the app's field class, in
 * logical terms on the side of the chevron (the field follows the page's
 * direction, its text keeps its own), and suggestions wrap in the list.
 */

import { ComboBox } from "@heroui/react/combo-box";
import { Input } from "@heroui/react/input";
import { ListBox } from "@heroui/react/list-box";

export { ComboBox, type ComboBoxProps } from "@heroui/react/combo-box";

export interface ComboOption {
  key: string;
  label: string;
}

export function ComboField({
  value,
  onChange,
  options,
  onPick,
  placeholder,
  "aria-label": ariaLabel,
  "aria-describedby": describedBy,
  id,
  inputClassName = "",
  isInvalid,
}: {
  value: string;
  onChange: (text: string) => void;
  /** Suggestions already filtered by the caller. */
  options: readonly ComboOption[];
  onPick?: (key: string) => void;
  placeholder?: string;
  "aria-label": string;
  "aria-describedby"?: string;
  id?: string;
  /** App styling of the input box (border, height, radius) — never the chevron's room. */
  inputClassName?: string;
  isInvalid?: boolean;
}) {
  return (
    <ComboBox
      aria-label={ariaLabel}
      allowsCustomValue
      allowsEmptyCollection
      menuTrigger="input"
      inputValue={value}
      onInputChange={onChange}
      onSelectionChange={(key: string | number | null) => {
        if (key === null) return;
        const o = options.find((x) => x.key === String(key));
        if (o) onChange(o.label);
        onPick?.(String(key));
      }}
      items={options}
      isInvalid={isInvalid}
      className="combo-field min-w-0"
      fullWidth
    >
      <ComboBox.InputGroup>
        {/* the field takes the page's direction (the chevron's side) and the text its own (plaintext bidi): with dir="auto", a
            Latin text in a Hebrew page turned the field LTR and its reserved room moved to the side opposite the chevron */}
        <Input id={id} aria-describedby={describedBy} className={`${inputClassName} !pe-9 text-ellipsis [unicode-bidi:plaintext]`} placeholder={placeholder} />
        <ComboBox.Trigger />
      </ComboBox.InputGroup>
      <ComboBox.Popover className="max-w-[calc(100vw-24px)]">
        <ListBox>
          {(o: ComboOption) => (
            <ListBox.Item id={o.key} textValue={o.label} className="text-start break-words whitespace-normal">
              {o.label}
            </ListBox.Item>
          )}
        </ListBox>
      </ComboBox.Popover>
    </ComboBox>
  );
}
