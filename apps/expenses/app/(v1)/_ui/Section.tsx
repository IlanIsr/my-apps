"use client";

/**
 * Collapsible section (design `csect`): a card whose head folds it to its
 * title and a one-line summary; several can be open; the state is
 * remembered per section in the user's preferences. With the "collapse on
 * mobile" preference, sections start folded on small screens.
 */

import { ChevronDown, type LucideIcon } from "lucide-react";
import { createContext, useContext, useState, useTransition } from "react";

import { Button } from "@repo/ui/button";

import { setSectionCollapsedAction } from "../actions";
import { useIsMobile } from "./media";

interface SectionsState {
  collapsed: Record<string, boolean>;
  mode: "remember" | "mobile";
  labels: { expand: string; collapse: string };
}

const SectionsContext = createContext<SectionsState>({ collapsed: {}, mode: "remember", labels: { expand: "", collapse: "" } });

export function SectionsProvider({ value, children }: { value: SectionsState; children: React.ReactNode }) {
  return <SectionsContext.Provider value={value}>{children}</SectionsContext.Provider>;
}

export function Section({
  id,
  title,
  icon: Icon,
  iconNode,
  summary,
  defaultClosed,
  tools,
  flush,
  className = "",
  children,
}: {
  /** Stable key, e.g. "set:g-lang". */
  id: string;
  title: React.ReactNode;
  icon?: LucideIcon;
  /** The icon already rendered (from a server component, where a component function cannot be passed). */
  iconNode?: React.ReactNode;
  summary?: React.ReactNode;
  defaultClosed?: boolean;
  tools?: React.ReactNode;
  flush?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const { collapsed, mode, labels } = useContext(SectionsContext);
  const stored = collapsed[id];
  const mobile = useIsMobile();
  // the user's toggle wins; else the remembered state; else (mobile mode, small screen) folded; else the section default
  const [toggled, setToggled] = useState<boolean | null>(null);
  const closed = toggled ?? stored ?? ((mode === "mobile" && mobile) || !!defaultClosed);
  const [, start] = useTransition();
  const toggle = () => {
    const next = !closed;
    setToggled(next);
    start(async () => void (await setSectionCollapsedAction(id, next)));
  };
  return (
    <section className={`ex-card cm-sect ${className}`} id={id.replace(/[^a-z0-9-]/gi, "-")}>
      <div className="ex-card__head">
        <Button className="ov-colbtn" onPress={toggle} aria-expanded={!closed} aria-label={closed ? labels.expand : labels.collapse}>
          <ChevronDown className={`ex-ic ex-ic--sm ex-coll__chev ${closed ? "ov-closed" : ""}`} aria-hidden />
        </Button>
        <span className="ex-card__title">
          {Icon ? <Icon className="ex-ic ex-ic--sm" aria-hidden /> : (iconNode ?? null)} {title}
          {closed && summary ? <span className="ov-sum">{summary}</span> : null}
        </span>
        {!closed && tools ? <span className="cm-sect__tools">{tools}</span> : null}
      </div>
      {closed ? null : (
        <div className="ex-card__body" style={flush ? { padding: 0 } : undefined}>
          {children}
        </div>
      )}
    </section>
  );
}

/** The remembered folded state of any collapsible block (dashboard widgets): same storage as `Section`. */
export function useCollapsed(id: string): [boolean, () => void, { expand: string; collapse: string }] {
  const { collapsed, mode, labels } = useContext(SectionsContext);
  const mobile = useIsMobile();
  const [toggled, setToggled] = useState<boolean | null>(null);
  const closed = toggled ?? collapsed[id] ?? (mode === "mobile" && mobile);
  const [, start] = useTransition();
  return [
    closed,
    () => {
      const next = !closed;
      setToggled(next);
      start(async () => void (await setSectionCollapsedAction(id, next)));
    },
    labels,
  ];
}
