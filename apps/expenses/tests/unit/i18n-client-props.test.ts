/**
 * Texts a server page hands to a client component as props must be plain data: a function in them makes the page
 * fail to render (« Functions cannot be passed directly to Client Components »). The register page passes its
 * `register`, `quickAdd` and `common` texts that way — in every language they hold strings only (placeholders such
 * as `{date}` instead of functions).
 */
import { describe, expect, it } from "vitest";

import { v1Dictionary } from "@/i18n/v1";

const functionsIn = (value: unknown, path: string): string[] =>
  typeof value === "function" ? [path] : value && typeof value === "object" ? Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => functionsIn(v, `${path}.${k}`)) : [];

describe("texts passed from a server page to a client component", () => {
  it.each(["fr", "en", "he"] as const)("%s: the register, quick-add and common texts are plain strings", (locale) => {
    const t = v1Dictionary(locale);
    expect(functionsIn(t.register, "register")).toEqual([]);
    expect(functionsIn(t.quickAdd, "quickAdd")).toEqual([]);
    expect(functionsIn(t.common, "common")).toEqual([]);
  });
});
