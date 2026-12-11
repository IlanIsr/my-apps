/**
 * Single-key shortcuts (design `SHORTCUTS`, DEC-07): n = new transaction,
 * / = search the register, h = hide / show amounts, g then t = go to the
 * transactions. Pure decision: the shell feeds it the key and context.
 * Never while typing (field, editable content or form), while a dialog,
 * sheet or menu is open, during IME composition, with a modifier key, on
 * mobile, or when the user turned shortcuts off.
 */

export type ShortcutAction = "quickAdd" | "search" | "privacy" | "goTransactions";

/** Delay allowed between g and t. */
export const SHORTCUT_SEQUENCE_MS = 1200;

export interface KeyContext {
  key: string;
  /** Ctrl, Meta or Alt held (Shift alone is allowed: "/" may need it). */
  modifiers: boolean;
  composing: boolean;
  typing: boolean;
  overlayOpen: boolean;
  enabled: boolean;
  desktop: boolean;
  /** When g was pressed, if a sequence is pending. */
  pendingG: number | null;
  now: number;
}

export function resolveShortcut(c: KeyContext): { action: ShortcutAction | null; pendingG: number | null } {
  const none = { action: null, pendingG: null };
  if (!c.enabled || !c.desktop || c.modifiers || c.composing || c.key === "Process" || c.key === "Dead" || c.typing || c.overlayOpen) return none;
  const key = c.key.length === 1 ? c.key.toLowerCase() : c.key;
  if (key === "t" && c.pendingG !== null && c.now - c.pendingG <= SHORTCUT_SEQUENCE_MS) return { action: "goTransactions", pendingG: null };
  if (key === "g") return { action: null, pendingG: c.now };
  if (key === "n") return { action: "quickAdd", pendingG: null };
  if (key === "/") return { action: "search", pendingG: null };
  if (key === "h") return { action: "privacy", pendingG: null };
  return none;
}

/** Text-entry targets: fields, editable content and anything inside a form. */
export const TYPING_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"], form';
/** Open overlays that own the keyboard. */
export const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
