"use client";

/**
 * SET-06 — the budget and envelope decisions of a category merge, inside the
 * merge preview. A budget conflict (both categories budgeted) and an envelope
 * difference are never decided for the user: no option is preselected, the
 * resulting budget, the versions not carried, the budgeted total of the month
 * and the closed months to revalidate are shown before confirmation.
 */

import type { BudgetVersion } from "@/domain/budgets";
import type { BudgetChoice, EnvelopeChoice } from "@/domain/budget-merge";
import { formatMonth, plural } from "@/domain/format";
import { parseShekels } from "@/domain/money";
import { useState } from "react";

import { ChoiceCards, Field, TextInput } from "../../_ui/controls";
import { Alert } from "../../_ui/feedback";
import { Amount, type FigureTexts, usePrivacy } from "../../_ui/privacy";

export interface MergeDecisionTexts {
  budgetTitle: string;
  intro: string;
  historyKept: string;
  none: string;
  targetOnly: string;
  sourceOnly: string;
  sourceEnds: string;
  conflict: string;
  options: Record<"combine" | "keep_target" | "custom", string>;
  optionHelp: Record<"combine" | "keep_target" | "custom", string>;
  amount: string;
  result: string;
  perMonth: string;
  ended: string;
  notApplied: string;
  stillScheduled: string;
  total: string;
  totalPending: string;
  nested: string;
  envelopeTitle: string;
  envelopeHelp: string;
  envSame: string;
  envTargetOnly: string;
  envNone: string;
  envChoose: string;
  envOptions: Record<EnvelopeChoice, string>;
  closedDirect: string;
  closedDependent: string;
  /** QA11-07: why every closed month is re-checked (a sub-category changes parent). */
  closedStructural: string;
  closedNone: string;
  pending: string;
}

type Pair = {
  sourceId: string;
  targetId: string;
  budget: {
    situation: "none" | "target_only" | "source_only" | "conflict";
    source: BudgetVersion[];
    target: BudgetVersion[];
    historyKept: number;
    result: { versions: BudgetVersion[]; notApplied: BudgetVersion[]; stillScheduled: BudgetVersion[] } | null;
    options: { combine: { versions: BudgetVersion[] }; keep_target: { versions: BudgetVersion[] } } | null;
  };
  envelope: {
    situation: "none" | "same" | "target_only" | "source_only" | "conflict";
    source: { id: string; name: string } | null;
    target: { id: string; name: string } | null;
    choices: EnvelopeChoice[];
    result: { id: string; name: string } | null | undefined;
  };
};

export interface MergePreviewData {
  month: string;
  pairs: Pair[];
  budgeted: { before: number; after: number | null };
  nested: { categoryId: string; amount: number }[];
  closed: { direct: string[]; dependent: string[]; structural: boolean };
  pending: string[];
}

export interface MergeChoicesState {
  budgets: Record<string, BudgetChoice>;
  envelopes: Record<string, EnvelopeChoice>;
}

export function MergeDecisions({
  pv,
  choices,
  onChoices,
  name,
  t,
  fig,
}: {
  pv: MergePreviewData;
  choices: MergeChoicesState;
  onChoices: (c: MergeChoicesState) => void;
  name: (categoryId: string) => string;
  t: MergeDecisionTexts;
  fig: FigureTexts;
}) {
  const { locale } = usePrivacy();
  const [custom, setCustom] = useState<Record<string, string>>({});
  const month = formatMonth(pv.month, locale);
  const versions = (vs: BudgetVersion[]) =>
    vs.length ? (
      <ul className="ex-plain" style={{ margin: 0, paddingInlineStart: 16 }}>
        {vs.map((v) => (
          <li key={v.effectiveMonth}>
            {formatMonth(v.effectiveMonth, locale)} · {v.amount === null ? t.ended : <><Amount value={v.amount} t={fig} /> {t.perMonth}</>}
          </li>
        ))}
      </ul>
    ) : (
      <span className="ex-subtle">{t.ended}</span>
    );
  const amountAt = (vs: BudgetVersion[] | undefined) => (vs?.[0] && vs[0].amount !== null ? <Amount value={vs[0].amount} t={fig} /> : <span>{t.ended}</span>);

  return (
    <div className="ex-stack" data-testid="merge-decisions">
      <div className="title-sm">{t.budgetTitle}</div>
      <div className="ex-subtle" style={{ fontSize: 13 }}>
        {plural(t.intro, { month }, locale)}
      </div>
      {pv.pairs.map((p) => {
        const vars = { source: name(p.sourceId), target: name(p.targetId), month };
        const b = p.budget;
        const choice = choices.budgets[p.sourceId];
        return (
          <div key={p.sourceId} className="ex-card" style={{ padding: 12 }} data-testid="merge-budget" data-situation={b.situation}>
            {pv.pairs.length > 1 ? <b style={{ fontWeight: 500 }}>{`${vars.source} → ${vars.target}`}</b> : null}
            {b.situation === "none" ? <div className="ex-subtle">{t.none}</div> : null}
            {b.situation === "target_only" ? <div>{plural(t.targetOnly, vars, locale)} {amountAt(b.target)}</div> : null}
            {b.situation === "source_only" ? (
              <div>
                {plural(t.sourceOnly, vars, locale)}
                {versions(b.result?.versions ?? [])}
              </div>
            ) : null}
            {b.situation === "conflict" && b.options ? (
              <div className="ex-stack">
                <div>{plural(t.conflict, vars, locale)}</div>
                <ChoiceCards
                  aria-label={t.budgetTitle}
                  columns={1}
                  // no preselection: "" matches no option until the user chooses
                  value={(choice?.kind ?? "") as "combine"}
                  onChange={(k) => {
                    if (k === "custom") {
                      const a = parseShekels(custom[p.sourceId] ?? "");
                      const pace = b.target[0]?.pace ?? "linear";
                      onChoices({ ...choices, budgets: { ...choices.budgets, [p.sourceId]: { kind: "custom", amount: a ?? 0, pace } } });
                    } else onChoices({ ...choices, budgets: { ...choices.budgets, [p.sourceId]: { kind: k } } });
                  }}
                  options={(["combine", "keep_target", "custom"] as const).map((k) => ({
                    value: k,
                    label: plural(t.options[k], vars, locale),
                    description: (
                      <>
                        {plural(t.optionHelp[k], vars, locale)}
                        {k !== "custom" ? <div style={{ marginTop: 4 }}>{amountAt(b.options![k].versions)}</div> : null}
                      </>
                    ),
                  }))}
                />
                {choice?.kind === "custom" ? (
                  <Field label={t.amount}>
                    <TextInput
                      inputMode="decimal"
                      value={custom[p.sourceId] ?? ""}
                      onChange={(v) => {
                        setCustom({ ...custom, [p.sourceId]: v });
                        const a = parseShekels(v);
                        if (a !== null && a >= 0) onChoices({ ...choices, budgets: { ...choices.budgets, [p.sourceId]: { kind: "custom", amount: a, pace: b.target[0]?.pace ?? "linear" } } });
                      }}
                    />
                  </Field>
                ) : null}
              </div>
            ) : null}
            {b.result && b.situation === "conflict" ? (
              <div style={{ marginTop: 8 }} data-testid="merge-budget-result">
                <b style={{ fontWeight: 500 }}>{plural(t.result, vars, locale)}</b>
                {versions(b.result.versions)}
                {b.result.notApplied.length ? (
                  <div className="ex-subtle" style={{ fontSize: 12 }}>
                    {plural(t.notApplied, vars, locale)}
                    {versions(b.result.notApplied)}
                  </div>
                ) : null}
                {b.result.stillScheduled.length ? (
                  <div className="ex-subtle" style={{ fontSize: 12 }}>
                    {plural(t.stillScheduled, vars, locale)}
                    {versions(b.result.stillScheduled)}
                  </div>
                ) : null}
              </div>
            ) : null}
            {b.situation === "source_only" || b.situation === "conflict" ? <div className="ex-subtle" style={{ fontSize: 12, marginTop: 6 }}>{plural(t.sourceEnds, vars, locale)}</div> : null}
            {b.historyKept ? <div className="ex-subtle" style={{ fontSize: 12 }}>{plural(t.historyKept, { ...vars, n: b.historyKept }, locale)}</div> : null}
          </div>
        );
      })}
      <div data-testid="merge-budget-total">
        {plural(t.total, { month }, locale)} : <Amount value={pv.budgeted.before} t={fig} /> → {pv.budgeted.after === null ? <span className="ex-subtle">{t.totalPending}</span> : <Amount value={pv.budgeted.after} t={fig} />}
      </div>
      {pv.nested.map((n) => (
        <div key={n.categoryId} className="ex-subtle" style={{ fontSize: 12 }}>
          {plural(t.nested, { name: name(n.categoryId), target: name(pv.pairs[0]!.targetId) }, locale)} (<Amount value={n.amount} t={fig} />)
        </div>
      ))}

      <div className="title-sm">{t.envelopeTitle}</div>
      <div className="ex-subtle" style={{ fontSize: 13 }}>
        {t.envelopeHelp}
      </div>
      {pv.pairs.map((p) => {
        const e = p.envelope;
        const vars = { source: name(p.sourceId), target: name(p.targetId) };
        return (
          <div key={p.sourceId} data-testid="merge-envelope" data-situation={e.situation}>
            {e.situation === "none" ? <span className="ex-subtle">{t.envNone}</span> : null}
            {e.situation === "same" ? plural(t.envSame, { ...vars, name: e.target!.name }, locale) : null}
            {e.situation === "target_only" ? plural(t.envTargetOnly, { ...vars, name: e.target!.name }, locale) : null}
            {e.choices.length ? (
              <div className="ex-stack">
                <div>{plural(t.envChoose, vars, locale)}</div>
                <ChoiceCards
                  aria-label={t.envelopeTitle}
                  columns={1}
                  value={(choices.envelopes[p.sourceId] ?? "") as EnvelopeChoice}
                  onChange={(k) => onChoices({ ...choices, envelopes: { ...choices.envelopes, [p.sourceId]: k } })}
                  options={e.choices.map((k) => ({ value: k, label: plural(t.envOptions[k], { name: k === "use_source" ? e.source!.name : (e.target?.name ?? "") }, locale) }))}
                />
              </div>
            ) : null}
          </div>
        );
      })}

      <div data-testid="merge-closed">
        {pv.closed.direct.length || pv.closed.dependent.length ? (
          <>
            {pv.closed.direct.length ? <div>{plural(t.closedDirect, { list: pv.closed.direct.map((m) => formatMonth(m, locale)).join(", "), n: pv.closed.direct.length }, locale)}</div> : null}
            {pv.closed.dependent.length ? <div className="ex-subtle">{plural(t.closedDependent, { list: pv.closed.dependent.map((m) => formatMonth(m, locale)).join(", "), n: pv.closed.dependent.length }, locale)}</div> : null}
            {pv.closed.structural ? <div className="ex-subtle" style={{ fontSize: 12 }}>{t.closedStructural}</div> : null}
          </>
        ) : (
          <span className="ex-subtle">{t.closedNone}</span>
        )}
      </div>
      {pv.pending.length ? <Alert severity="warning">{t.pending}</Alert> : null}
    </div>
  );
}
