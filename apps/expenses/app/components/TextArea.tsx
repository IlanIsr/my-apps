"use client";

/**
 * Expenses' multi-line text field — HeroUI's `TextArea` (via `@repo/ui`). Same
 * props as a native `<textarea>`. Free text: once something is typed its
 * direction follows its first letter (`autoDir`), so a Hebrew note reads RTL
 * in a French / English UI; empty, it keeps the page's direction (the caret
 * starts on the right in Hebrew).
 */

import {
  TextArea as HeroTextArea,
  type TextAreaProps,
} from "@repo/ui/text-area";

export function TextArea(props: TextAreaProps) {
  return <HeroTextArea fullWidth dir={autoDir(props.value)} {...props} />;
}

/**
 * `dir` for a free-text field, from its first letter: Hebrew (or Arabic) →
 * `"rtl"`, a Latin letter → `"ltr"`, none yet → inherited (the page's). Set
 * explicitly rather than `dir="auto"`, which some browsers (iOS Safari) don't
 * re-apply to a focused input as it's typed in.
 */
export function autoDir(value: unknown): "rtl" | "ltr" | undefined {
  if (typeof value !== "string") return undefined;
  const strong = /[\p{Script=Hebrew}\p{Script=Arabic}]|\p{L}/u.exec(value);
  if (!strong) return undefined;
  return /[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(strong[0])
    ? "rtl"
    : "ltr";
}
