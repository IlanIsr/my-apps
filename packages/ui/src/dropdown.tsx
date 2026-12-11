"use client";

/**
 * HeroUI's `Dropdown`, re-exported unchanged (see `select.tsx`: `@repo/ui` is the
 * override seam — apps never import `@heroui/react` directly), plus
 * `MenuPopover`.
 *
 * UI-023: HeroUI caps a dropdown's popover at 48 % of the viewport width — on
 * a 360 px phone a 172 px column where every item with a description wraps
 * into a very tall list. `MenuPopover` uses the width the screen offers: up to
 * 28 rem, never wider than the screen minus a margin (on a phone, nearly the
 * full width), scrolling inside when taller than the screen, items wrapping
 * instead of widening the page. Position and collisions stay React Aria's.
 */

import type { ComponentProps } from "react";

import { Dropdown } from "@heroui/react/dropdown";

export * from "@heroui/react/dropdown";

export function MenuPopover({ className = "", ...props }: ComponentProps<typeof Dropdown.Popover>) {
  return (
    <Dropdown.Popover
      {...props}
      className={`max-h-[min(70svh,32rem)] w-max max-w-[min(28rem,calc(100vw-24px))] overflow-y-auto max-sm:w-[calc(100vw-24px)] [&_[role=menuitem]]:whitespace-normal [&_[role=menuitemradio]]:whitespace-normal ${typeof className === "string" ? className : ""}`}
    />
  );
}
