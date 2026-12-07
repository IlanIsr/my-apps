/**
 * P7-07 — text tokens keep a contrast ratio ≥ 4.5:1 (WCAG AA, normal text)
 * on every background they are used on, in the light and dark themes — read
 * from the design tokens themselves; plus the Phase 11 selected states
 * (accent text on the 12 % / 8 % accent tint of the shared Segmented and
 * ChoiceCards).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "../../app/(v1)/ex/tokens.css"), "utf8");

function block(selector: string): Record<string, string> {
  const i = css.indexOf(selector);
  const body = css.slice(css.indexOf("{", i) + 1, css.indexOf("}", i));
  return Object.fromEntries([...body.matchAll(/--([\w-]+)\s*:\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1]!, m[2]!]));
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (c: [number, number, number]) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const ratio = (a: [number, number, number], b: [number, number, number]) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};
/** sRGB mix (close to the oklab mix the components use, conservative for these tints). */
const mix = (a: [number, number, number], b: [number, number, number], t: number) => a.map((v, i) => v * t + b[i]! * (1 - t)) as [number, number, number];

const themes = { light: block('html.ex-app, html.ex-app[data-theme="light"]'), dark: block('html.ex-app[data-theme="dark"]') };

describe("contrast of the design tokens (WCAG AA ≥ 4.5:1)", () => {
  for (const [name, t] of Object.entries(themes)) {
    it(`${name}: text tokens on backgrounds, status colours, brand pairs, selected states`, () => {
      const bad: string[] = [];
      const check = (fg: string, bg: string, min = 4.5) => {
        const r = ratio(rgb(t[fg]!), rgb(t[bg]!));
        if (r < min) bad.push(`${fg} on ${bg}: ${r.toFixed(2)}`);
      };
      for (const fg of ["ink", "ink-muted", "ink-subtle"]) for (const bg of ["bg", "surface", "surface-sunken"]) check(fg, bg);
      for (const fg of ["danger", "warning", "success", "brand"]) check(fg, "surface");
      check("on-brand", "brand");
      // non-text (WCAG 1.4.11, ≥ 3:1): the off switch track and the field / checkbox borders against the surface
      check("border-strong", "surface", 3);
      check("brand-ink", "brand-soft");
      // shared selected states: accent (= brand) text on its tint over the surface
      for (const tint of [0.12, 0.08]) {
        const r = ratio(rgb(t.brand!), mix(rgb(t.brand!), rgb(t.surface!), tint));
        if (r < 4.5) bad.push(`brand on ${tint * 100}% tint: ${r.toFixed(2)}`);
      }
      expect(bad).toEqual([]);
    });
  }
});
