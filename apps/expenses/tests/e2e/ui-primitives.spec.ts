/**
 * Phase 11 — the shared `@repo/ui` primitives, tested directly on their test
 * bench (`/dev/ui-harness`, only with EXPENSES_UI_HARNESS=1), desktop and
 * mobile (touch): one interaction = exactly one change; the control itself,
 * not only its label, is interactive (UI-001); keyboard; pending / disabled;
 * accessible names and states; the selected option is shown without colour
 * alone (UI-002 / UI-007); select values centred, truncated, one chevron
 * (UI-003 / UI-005); RTL.
 */
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { type Locator, type Page, expect, test } from "@playwright/test";

import { target } from "./env";

const out = (page: Page, id: string) => page.getByTestId(id);
const changes = async (l: Locator) => Number(await l.getAttribute("data-changes"));

test.beforeEach(async ({ page }) => {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
  await page.goto("/dev/ui-harness");
  await expect(page.getByRole("heading", { name: "UI harness" })).toBeVisible();
});

test("switch: track, thumb and label each toggle exactly once; keyboard; pending blocks; accessible state", async ({ page, isMobile }) => {
  const sw = page.getByRole("switch", { name: "Envoi automatique" });
  const o = out(page, "switch-out");
  await expect(sw).not.toBeChecked();
  const section = page.getByTestId("switch");
  const tap = (l: Locator) => (isMobile ? l.tap() : l.click());
  // the control itself (UI-001)
  await tap(section.locator('[data-slot="switch-control"]'));
  await expect(sw).toBeChecked();
  await expect(o).toHaveAttribute("data-changes", "1");
  await tap(section.locator('[data-slot="switch-thumb"]'));
  await expect(sw).not.toBeChecked();
  await expect(o).toHaveAttribute("data-changes", "2");
  await tap(section.getByText("Envoi automatique", { exact: true }));
  await expect(sw).toBeChecked();
  await expect(o).toHaveAttribute("data-changes", "3");
  if (!isMobile) {
    await sw.focus();
    await page.keyboard.press("Space");
    await expect(sw).not.toBeChecked();
    expect(await changes(o)).toBe(4);
  }
  // pending: disabled, busy, nothing changes
  const busy = page.getByRole("switch", { name: "En cours" });
  await expect(busy).toBeDisabled();
  await page.getByTestId("switch-disabled").locator('[data-slot="switch-control"]').click({ force: true });
  await expect(out(page, "switch-disabled-out")).toHaveAttribute("data-changes", "0");
  await expect(page.getByTestId("switch-disabled").locator('[aria-busy="true"]')).toHaveCount(1);
});

test("checkbox: the box and the label each toggle once", async ({ page, isMobile }) => {
  const cb = page.getByRole("checkbox", { name: "Joindre le PDF" });
  const section = page.getByTestId("checkbox");
  const tap = (l: Locator) => (isMobile ? l.tap() : l.click());
  await tap(section.locator('[data-slot="checkbox-control"]'));
  await expect(cb).toBeChecked();
  await tap(section.getByText("Joindre le PDF", { exact: true }));
  await expect(cb).not.toBeChecked();
  await expect(out(page, "checkbox-out")).toHaveAttribute("data-changes", "2");
});

test("segmented and chips: one change per choice, arrows, selection shown by a mark and weight, not colour alone", async ({ page, isMobile }) => {
  const group = page.getByRole("radiogroup", { name: "Type" });
  const income = group.getByRole("radio", { name: "Revenu" });
  await (isMobile ? income.tap() : income.click());
  await expect(income).toHaveAttribute("aria-checked", "true");
  await expect(out(page, "segmented-out")).toHaveAttribute("data-value", "income");
  await expect(out(page, "segmented-out")).toHaveAttribute("data-changes", "1");
  // selecting the selected option again changes nothing
  await income.click();
  await expect(out(page, "segmented-out")).toHaveAttribute("data-changes", "1");
  // the mark and the weight (not only colour)
  await expect(income.locator("svg")).toHaveCount(1);
  await expect(group.getByRole("radio", { name: "Dépense" }).locator("svg")).toHaveCount(0);
  const weight = (l: Locator) => l.evaluate((e) => Number(getComputedStyle(e).fontWeight));
  expect(await weight(income)).toBeGreaterThan(await weight(group.getByRole("radio", { name: "Dépense" })));
  expect(await income.evaluate((e) => getComputedStyle(e).borderTopColor)).not.toBe(await group.getByRole("radio", { name: "Dépense" }).evaluate((e) => getComputedStyle(e).borderTopColor));
  if (!isMobile) {
    await income.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect(out(page, "segmented-out")).toHaveAttribute("data-value", "transfer");
  }
  const card = page.getByRole("radiogroup", { name: "Moyen" }).getByRole("radio", { name: "Carte" });
  await card.click();
  await expect(card).toHaveAttribute("aria-checked", "true");
  await expect(out(page, "chips-out")).toHaveAttribute("data-changes", "1");
});

test("choice cards: the whole card selects, once; mark, border and subtitle; arrows", async ({ page, isMobile }) => {
  const group = page.getByRole("radiogroup", { name: "Contenu de l’e-mail" });
  const att = group.getByRole("radio", { name: /PDF en pièce jointe/ });
  await expect(group.getByRole("radio", { name: /Lien sécurisé/ })).toBeChecked();
  await (isMobile ? page.getByText("Le PDF voyage dans l’e-mail.").tap() : page.getByText("Le PDF voyage dans l’e-mail.").click());
  await expect(att).toBeChecked();
  await expect(out(page, "cards-out")).toHaveAttribute("data-changes", "1");
  const content = page.getByTestId("cards").locator('[data-slot="radio-content"]');
  await expect(content.nth(1).locator("svg")).toBeVisible();
  await expect(content.nth(0).locator("svg")).toBeHidden();
  if (!isMobile) {
    await att.focus();
    await page.keyboard.press("ArrowUp");
    await expect(out(page, "cards-out")).toHaveAttribute("data-value", "link");
  }
});

/** Vertical centre of the value inside its trigger (UI-003 / UI-005). */
async function offCentre(trigger: Locator) {
  return trigger.evaluate((t) => {
    const v = t.querySelector('[data-slot="select-value"]') ?? t.querySelector(".select__value");
    const a = t.getBoundingClientRect();
    const b = (v as HTMLElement).getBoundingClientRect();
    return Math.abs(a.top + a.height / 2 - (b.top + b.height / 2));
  });
}

test("select: value and placeholder centred at every size, one chevron, long labels truncated, one change per pick", async ({ page }) => {
  const trigger = page.getByTestId("select").locator(".ex-trigger");
  expect(await offCentre(trigger)).toBeLessThanOrEqual(1.5);
  expect(await offCentre(page.getByTestId("select-sm").locator(".ex-trigger"))).toBeLessThanOrEqual(1.5);
  expect(await offCentre(page.getByTestId("select-placeholder").locator(".ex-trigger"))).toBeLessThanOrEqual(1.5);
  await expect(page.getByTestId("select-placeholder")).toContainText("Choisir un magasin");
  // one chevron: no background image drawn by the app
  expect(await trigger.evaluate((t) => getComputedStyle(t).backgroundImage)).toBe("none");
  // long label: ellipsis, no overflow of the trigger
  const longValue = page.getByTestId("select-sm").locator(".ex-trigger").locator("span").filter({ hasText: "Un libellé" }).first();
  expect(await longValue.evaluate((e) => getComputedStyle(e).textOverflow)).toBe("ellipsis");
  expect(await longValue.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
  // UI-021: the truncated value stops before the chevron (no overlap), the chevron stays inside the trigger
  const chevron = page.getByTestId("select-sm").locator(".select__indicator");
  const [v, ch, box] = [await longValue.boundingBox(), await chevron.boundingBox(), await page.getByTestId("select-sm").locator(".ex-trigger").boundingBox()];
  expect(v!.x + v!.width).toBeLessThanOrEqual(ch!.x + 0.5);
  expect(ch!.x + ch!.width).toBeLessThanOrEqual(box!.x + box!.width + 0.5);
  // the open list shows the full label (wrapped, never cut)
  await page.getByTestId("select-sm").locator(".ex-trigger").click();
  const opt = page.getByRole("option", { name: "Un libellé de magasin vraiment très long pour tester la troncature" });
  await expect(opt).toBeVisible();
  expect(await opt.evaluate((e) => [...e.querySelectorAll("span")].every((x) => x.scrollWidth <= x.clientWidth + 1))).toBe(true);
  const listBox = await page.getByRole("listbox").boundingBox();
  expect(listBox!.x).toBeGreaterThanOrEqual(0);
  expect(listBox!.x + listBox!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.keyboard.press("Escape");
  // UI-024: an invalid select has the invalid input's border, and says so to assistive technology
  const bad = page.getByTestId("select-invalid");
  // (a light text with no extra wording: the error message is the description)
  const inputBorder = await bad.locator("input").evaluate((e) => getComputedStyle(e).borderTopColor);
  const selectTrigger = bad.locator(".ex-trigger");
  expect(await selectTrigger.evaluate((e) => getComputedStyle(e).borderTopColor)).toBe(inputBorder);
  await expect(selectTrigger).toHaveAttribute("data-invalid", "true");
  await expect(selectTrigger).toHaveAttribute("aria-describedby", /select-invalid-error/);
  await expect(selectTrigger).toHaveAccessibleDescription("Choisissez une catégorie");
  await trigger.click();
  await page.getByRole("option", { name: "English" }).click();
  await expect(out(page, "select-out")).toHaveAttribute("data-value", "en");
  await expect(out(page, "select-out")).toHaveAttribute("data-changes", "1");
});

test("RTL and dark theme: the same controls mirror and stay legible", async ({ page }) => {
  await page.evaluate(() => {
    document.documentElement.setAttribute("dir", "rtl");
    document.documentElement.setAttribute("data-theme", "dark");
  });
  const group = page.getByRole("radiogroup", { name: "Type" });
  const first = await group.getByRole("radio", { name: "Dépense" }).boundingBox();
  const second = await group.getByRole("radio", { name: "Revenu" }).boundingBox();
  expect(first!.x).toBeGreaterThan(second!.x);
  expect(await offCentre(page.getByTestId("select").locator(".ex-trigger"))).toBeLessThanOrEqual(1.5);
  // UI-021 in RTL: the chevron at the start (left), the truncated value ends after it
  const value = page.getByTestId("select-sm").locator(".ex-trigger span").filter({ hasText: "Un libellé" }).first();
  const [rv, rch] = [await value.boundingBox(), await page.getByTestId("select-sm").locator(".select__indicator").boundingBox()];
  expect(rv!.x).toBeGreaterThanOrEqual(rch!.x + rch!.width - 0.5);
  const sw = page.getByRole("switch", { name: "Envoi automatique" });
  await page.getByTestId("switch").locator('[data-slot="switch-control"]').click();
  await expect(sw).toBeChecked();
});

/** Every label inside its own option; no two options overlap; nothing clipped inside an option. */
async function segmentProblems(page: Page, testId: string, optionSelector: string): Promise<string[]> {
  return page.getByTestId(testId).evaluate((root, sel) => {
    const out: string[] = [];
    const opts = [...root.querySelectorAll(sel)] as HTMLElement[];
    const boxes = opts.map((o) => o.getBoundingClientRect());
    opts.forEach((o, i) => {
      const b = boxes[i]!;
      // the glyphs themselves (one rect per line of text, plus the mark / icon boxes), not the label span's box
      const range = document.createRange();
      range.selectNodeContents(o);
      for (const r of range.getClientRects()) {
        if (r.width === 0) continue;
        if (r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5) out.push(`« ${o.textContent} »: content outside its option`);
      }
      for (const span of o.querySelectorAll("span")) if (span.scrollWidth > span.clientWidth + 1) out.push(`« ${o.textContent} »: label cut`);
      if (o.scrollWidth > o.clientWidth + 1) out.push(`« ${o.textContent} »: clipped`);
      for (let j = i + 1; j < opts.length; j++) {
        const c = boxes[j]!;
        if (b.left < c.right - 0.5 && c.left < b.right - 0.5 && b.top < c.bottom - 0.5 && c.top < b.bottom - 0.5) out.push(`« ${o.textContent} » overlaps « ${opts[j]!.textContent} »`);
      }
    });
    return [...new Set(out)];
  }, optionSelector);
}

test("UI-046 — long labels with counters stay inside their own segment (toggle and link segments), selected and not, LTR and RTL", async ({ page }) => {
  for (const dir of ["ltr", "rtl"]) {
    await page.evaluate((d) => document.documentElement.setAttribute("dir", d), dir);
    expect(await segmentProblems(page, "segmented-long", '[role="radio"], button')).toEqual([]);
    expect(await segmentProblems(page, "segmented-links-long", "a")).toEqual([]);
    // squeezed into equal shares on one row by a toolbar: the labels wrap inside their own option
    expect(await segmentProblems(page, "segmented-squeezed", '[role="radio"], button')).toEqual([]);
    expect(await segmentProblems(page, "segmented-links-squeezed", "a")).toEqual([]);
    // the selected option keeps its mark inside it
    await expect(page.getByTestId("segmented-long").getByRole("radio", { name: /Groupes équivalents/ })).toBeChecked();
    await expect(page.getByTestId("segmented-links-long").getByRole("link", { name: /Commerçants et magasins/ })).toHaveAttribute("aria-current", "page");
  }
  // a choice still works and moves the selection, once
  await page.getByTestId("segmented-long").getByRole("radio", { name: /Doublons/ }).click();
  await expect(page.getByTestId("segmented-long").getByRole("radio", { name: /Doublons/ })).toBeChecked();
  expect(await segmentProblems(page, "segmented-long", '[role="radio"], button')).toEqual([]);
});

test("UI-021 follow-up — a combo field's text and placeholder never run under its chevron, LTR and RTL", async ({ page }) => {
  for (const dir of ["ltr", "rtl"]) {
    await page.evaluate((d) => document.documentElement.setAttribute("dir", d), dir);
    const r = await page.getByTestId("combo-long").evaluate((root) => {
      const input = root.querySelector("input")!;
      const trig = root.querySelector('[data-slot="combo-box-trigger"], .combo-box__trigger, button')!;
      const ib = input.getBoundingClientRect();
      const tb = trig.getBoundingClientRect();
      const cs = getComputedStyle(input);
      const rtl = getComputedStyle(root).direction === "rtl";
      // the text area of the input (content box) vs the chevron
      const contentStart = ib.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft);
      const contentEnd = ib.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
      return { rtl, overlap: rtl ? contentStart < tb.right - 0.5 : contentEnd > tb.left + 0.5 };
    });
    expect(r.rtl).toBe(dir === "rtl");
    expect(r.overlap).toBe(false);
  }
});

test("UI-045 — header counters centred, one or two digits", async ({ page }) => {
  for (const id of ["count-1", "count-2", "count-3"]) {
    const d = await page.getByTestId(id).evaluate((e) => {
      const range = document.createRange();
      range.selectNodeContents(e);
      const t = range.getBoundingClientRect();
      const b = e.getBoundingClientRect();
      return { dx: Math.abs(t.left + t.width / 2 - (b.left + b.width / 2)), dy: Math.abs(t.top + t.height / 2 - (b.top + b.height / 2)) };
    });
    expect(d.dx, id).toBeLessThanOrEqual(1);
    expect(d.dy, id).toBeLessThanOrEqual(1.5);
  }
});
