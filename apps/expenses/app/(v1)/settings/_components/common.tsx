"use client";

import type { ActionCode, ActionResult } from "@/lib/v1/action";

import type { FigureTexts } from "../../_ui/privacy";

export type ChangeKind = "configuration" | "calculation" | "reference" | "sensitive";

export interface CommonTexts {
  save: string;
  cancel: string;
  saved: string;
  edit: string;
  add: string;
  archive: string;
  unarchive: string;
  archived: string;
  merged: string;
  merge: string;
  move: string;
  close: string;
  optional: string;
  unsaved: string;
  loading: string;
  changeKinds: Record<ChangeKind, string>;
  errors: Record<ActionCode, string>;
  figures: FigureTexts;
}

/** Wording of an action error (stable code → sentence). */
export function errorText(t: CommonTexts, r: ActionResult<unknown>): string | null {
  return r.ok ? null : t.errors[r.error];
}

export function ChangeKindTag({ kind, t }: { kind: ChangeKind; t: CommonTexts }) {
  const tone = kind === "sensitive" ? "warning" : kind === "reference" ? "info" : "outline";
  return <span className={`ex-badge ex-badge--${tone}`}>{t.changeKinds[kind]}</span>;
}

export function PageHead({ title, description, kind, t }: { title: string; description?: string; kind: ChangeKind; t: CommonTexts }) {
  return (
    <div className="mb-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="title-lg">{title}</h1>
        <ChangeKindTag kind={kind} t={t} />
      </div>
      {description ? <p className="ex-muted body-sm mt-1">{description}</p> : null}
    </div>
  );
}
