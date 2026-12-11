import { describe, expect, it } from "vitest";

import { type KeyContext, SHORTCUT_SEQUENCE_MS, resolveShortcut } from "@/domain/shortcuts";

const base: KeyContext = { key: "h", modifiers: false, composing: false, typing: false, overlayOpen: false, enabled: true, desktop: true, pendingG: null, now: 10_000 };
const at = (over: Partial<KeyContext>) => resolveShortcut({ ...base, ...over });

describe("single-key shortcuts (design SHORTCUTS)", () => {
  it("n = quick add, / = search, h = privacy, g then t = transactions", () => {
    expect(at({ key: "n" })).toEqual({ action: "quickAdd", pendingG: null });
    expect(at({ key: "/" })).toEqual({ action: "search", pendingG: null });
    expect(at({ key: "h" })).toEqual({ action: "privacy", pendingG: null });
    const g = at({ key: "g" });
    expect(g).toEqual({ action: null, pendingG: 10_000 });
    expect(at({ key: "t", pendingG: g.pendingG, now: 10_500 })).toEqual({ action: "goTransactions", pendingG: null });
  });

  it("g then t only within the sequence delay; t alone does nothing", () => {
    expect(at({ key: "t" }).action).toBeNull();
    expect(at({ key: "t", pendingG: 10_000, now: 10_000 + SHORTCUT_SEQUENCE_MS + 1 }).action).toBeNull();
  });

  it("uppercase letters (caps lock) are the same keys", () => {
    expect(at({ key: "H" }).action).toBe("privacy");
  });

  it("never while typing, in a dialog / sheet / menu, during IME composition, with a modifier, on mobile, or when turned off", () => {
    for (const over of [{ typing: true }, { overlayOpen: true }, { composing: true }, { modifiers: true }, { desktop: false }, { enabled: false }, { key: "Process" }]) {
      for (const key of ["n", "/", "h", "g"]) expect(at({ ...over, key: over.key ?? key }).action).toBeNull();
    }
    // a blocked key also clears a pending g
    expect(at({ key: "t", pendingG: 10_000, typing: true })).toEqual({ action: null, pendingG: null });
  });

  it("other keys do nothing and clear the sequence", () => {
    expect(at({ key: "x", pendingG: 9_900 })).toEqual({ action: null, pendingG: null });
  });
});
