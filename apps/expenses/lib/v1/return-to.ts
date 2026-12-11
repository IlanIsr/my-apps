/**
 * UI-018 — where a page opened from another one comes back to: only a page of
 * the register or the statistics of this app (a relative path), never another
 * site (`//host`, a scheme, a backslash) — an open redirect is impossible.
 */
export function safeReturn(from: string | undefined | null): string | null {
  if (!from || from.length > 1000 || from.startsWith("//") || from.includes("\\")) return null;
  return /^\/(transactions|statistics)(\/|\?|$)/.test(from) ? from : null;
}
