"use client";

/**
 * The comments of the page on screen, under the document — either the full
 * list, or one at a time (previous / next), docked at the bottom of the
 * screen so it stays visible while reading the page. The comment shown one
 * at a time is the selected one (clicking a highlight selects it).
 */

import type { KeyedFlag } from "@/lib/checks";

import { Button } from "./Button";
import { fill } from "./common";
import { FlagList, type FlagTexts } from "./FlagList";
import { Segmented } from "./Segmented";

export type CommentsMode = "one" | "all";

export type CommentsPanelTexts = {
  title: string;
  mode: string;
  one: string;
  all: string;
  of: string;
  prev: string;
  next: string;
  none: string;
};

export function CommentsPanel({
  flags,
  selected,
  onSelect,
  mode,
  onModeChange,
  t,
  flagTexts,
  ...list
}: Omit<Parameters<typeof FlagList>[0], "t"> & {
  mode: CommentsMode;
  onModeChange: (mode: CommentsMode) => void;
  t: CommentsPanelTexts;
  flagTexts: FlagTexts;
}) {
  const index = Math.max(
    0,
    flags.findIndex((f) => f.key === selected),
  );
  const current: KeyedFlag | undefined = flags[index];
  const shown = mode === "one" ? (current ? [current] : []) : flags;

  return (
    <section
      aria-label={t.title}
      className={`flex flex-col gap-2 rounded-b-[inherit] border-t border-line bg-surface p-4 ${
        mode === "one"
          ? "sticky bottom-0 z-10 max-h-[45dvh] overflow-auto shadow-[0_-6px_16px_-10px_rgb(0_0_0/0.35)]"
          : ""
      }`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="eyebrow">
          {t.title} · {flags.length}
        </span>
        {mode === "one" && flags.length > 1 && (
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="outline"
              isIconOnly
              aria-label={t.prev}
              disabled={index === 0}
              onClick={() => onSelect(flags[index - 1]?.key ?? null)}
            >
              <span aria-hidden className="inline-block rtl:-scale-x-100">
                ‹
              </span>
            </Button>
            <span className="px-1 text-xs text-muted tabular-nums">
              {fill(t.of, { n: index + 1, total: flags.length })}
            </span>
            <Button
              size="sm"
              variant="outline"
              isIconOnly
              aria-label={t.next}
              disabled={index >= flags.length - 1}
              onClick={() => onSelect(flags[index + 1]?.key ?? null)}
            >
              <span aria-hidden className="inline-block rtl:-scale-x-100">
                ›
              </span>
            </Button>
          </div>
        )}
        <span className="flex-1" />
        {flags.length > 0 && (
          <Segmented
            aria-label={t.mode}
            options={[
              { value: "one", label: t.one },
              { value: "all", label: t.all },
            ]}
            value={mode}
            onChange={onModeChange}
          />
        )}
      </div>
      {flags.length === 0 ? (
        <p className="text-sm text-muted">{t.none}</p>
      ) : (
        <FlagList
          {...list}
          t={flagTexts}
          flags={shown}
          selected={mode === "one" ? (current?.key ?? null) : selected}
          // One at a time, the comment stays open: its line doesn't toggle.
          onSelect={(key) =>
            mode === "one" ? onSelect(current?.key ?? null) : onSelect(key)
          }
        />
      )}
    </section>
  );
}
