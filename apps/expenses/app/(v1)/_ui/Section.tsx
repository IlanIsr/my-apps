"use client";

/**
 * Collapsible section (design `csect`) — the one convention for every content section of V1 (REAL-038): a card whose
 * whole head is the toggle (title, count and chevron; `aria-expanded`), folding it at once on the client to its title,
 * its count and a one-line summary. Several can be open; the state is remembered per section in the user's
 * preferences (saved in the background: folding never navigates). With the "collapse on mobile" preference, sections
 * start folded on small screens. `tools` (filters, actions) sit beside the toggle, never inside it.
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

/**
 * The head toggle of a collapsible block — the whole title area, one implementation for `Section` and for the
 * headers that carry more than a section does (dashboard widgets).
 */
export function SectionToggle({ closed, onToggle, labels, controls, children }: { closed: boolean; onToggle: () => void; labels: { expand: string; collapse: string }; controls?: string; children: React.ReactNode }) {
  return (
    <Button className="cm-sect__toggle" onPress={onToggle} aria-expanded={!closed} aria-controls={controls}>
      <ChevronDown className={`ex-ic ex-ic--sm ex-coll__chev ${closed ? "ov-closed" : ""}`} aria-hidden />
      {children}
      <span className="ex-sr">{closed ? labels.expand : labels.collapse}</span>
    </Button>
  );
}

export function Section({
  id,
  title,
  icon: Icon,
  iconNode,
  summary,
  count,
  defaultClosed,
  tools,
  flush,
  className = "",
  style,
  "data-testid": testId,
  children,
}: {
  /** Stable key, e.g. "set:g-lang". */
  id: string;
  title: React.ReactNode;
  icon?: LucideIcon;
  /** The icon already rendered (from a server component, where a component function cannot be passed). */
  iconNode?: React.ReactNode;
  summary?: React.ReactNode;
  /** A count (or short status) that stays visible folded or not, e.g. « 12 » or « 4 sur 250 ». */
  count?: React.ReactNode;
  defaultClosed?: boolean;
  tools?: React.ReactNode;
  flush?: boolean;
  className?: string;
  /** Layout of the card itself in its page (a grid span, a margin) — never its inner spacing. */
  style?: React.CSSProperties;
  "data-testid"?: string;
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
  const dom = id.replace(/[^a-z0-9-]/gi, "-");
  return (
    <section className={`ex-card cm-sect ${closed ? "cm-sect--closed" : ""} ${className}`} id={dom} style={style} data-testid={testId}>
      <div className="ex-card__head cm-sect__head">
        <SectionToggle closed={closed} onToggle={toggle} labels={labels} controls={`${dom}-body`}>
          <span className="ex-card__title">
            {Icon ? <Icon className="ex-ic ex-ic--sm" aria-hidden /> : (iconNode ?? null)} {title}
          </span>
          {count !== undefined && count !== null ? <span className="cm-sect__count">{count}</span> : null}
          {closed && summary ? <span className="ov-sum">{summary}</span> : null}
        </SectionToggle>
        {!closed && tools ? <span className="cm-sect__tools">{tools}</span> : null}
      </div>
      {closed ? null : (
        <div className={`ex-card__body ${flush ? "cm-flush" : ""}`} id={`${dom}-body`}>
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
