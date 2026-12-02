"use client";

/** Settings › Règles d'import (spec §21): explicit rules, the switch, and dismissed suggestions reset. */

import { useImportTexts } from "../../_ui/import-texts";
import { Button, Toggle } from "../../_ui/controls";
import { Alert, Badge } from "../../_ui/feedback";
import { Section } from "../../_ui/Section";
import { deleteImportRuleAction, resetRejectionsAction, setImportLearningAction, setImportRuleEnabledAction } from "../../transactions/imports/actions";
import { useRun } from "../../statistics/finances/_components/kit";
import type { CommonTexts } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";

export interface RuleRow {
  id: string;
  pattern: string;
  sourceKind: "bank" | "card" | null;
  kind: string | null;
  category: string | null;
  merchant: string | null;
  enabled: boolean;
  hits: number;
}

export function ImportRulesView({ rules, learning, rejections, c, nav, kinds }: { rules: RuleRow[]; learning: boolean; rejections: number; c: CommonTexts; nav: SettingsNavTexts; kinds: Record<ChangeKind, ChangeKindTexts> }) {
  const t = useImportTexts();
  const r = t.rules;
  const { run, pending, error } = useRun(c);
  return (
    <div>
      <StHead page="importRules" nav={nav} kinds={kinds} sub={r.sub} />
      <Section id="set:imp-rules" title={r.title} flush>
        <div className="ex-stack" style={{ padding: "8px 16px" }}>
          <Toggle checked={learning} disabled={pending} onChange={(v) => void run(() => setImportLearningAction(v), r.saved)}>
            {r.toggle}
          </Toggle>
          <span className="ex-help">{r.toggleHelp}</span>
        </div>
        {rules.length === 0 ? (
          <p className="ex-subtle" style={{ padding: "0 16px 16px" }}>
            {r.none}
          </p>
        ) : (
          <table className="ex-table" data-testid="import-rules">
            <thead>
              <tr>
                <th>{r.cols.pattern}</th>
                <th>{r.cols.source}</th>
                <th>{r.cols.effect}</th>
                <th className="num">{r.cols.hits}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rules.map((x) => (
                <tr key={x.id}>
                  <td className="cm-raw">
                    {x.pattern} {!x.enabled ? <Badge tone="neutral">{r.disable}</Badge> : null}
                  </td>
                  <td>{x.sourceKind === "bank" ? t.source.bank : x.sourceKind === "card" ? t.source.card : r.any}</td>
                  <td>{[x.kind ? (t.kinds[x.kind as keyof typeof t.kinds] ?? x.kind) : null, x.category, x.merchant].filter(Boolean).join(" · ")}</td>
                  <td className="num">{x.hits}</td>
                  <td className="ex-row" style={{ gap: 4, justifyContent: "flex-end" }}>
                    <Button size="sm" variant="ghost" disabled={pending} onClick={() => void run(() => setImportRuleEnabledAction(x.id, !x.enabled), r.saved)}>
                      {x.enabled ? r.disable : r.enable}
                    </Button>
                    <Button size="sm" variant="ghost" disabled={pending} onClick={() => void run(() => deleteImportRuleAction(x.id), r.saved)}>
                      {r.remove}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      <Section id="set:imp-rejections" title={r.resetRejections}>
        <Button variant="secondary" disabled={pending || rejections === 0} onClick={() => void run(() => resetRejectionsAction(), r.resetDone)}>
          {`${r.resetRejections} · ${rejections}`}
        </Button>
      </Section>
      {error ? <Alert severity="danger">{error}</Alert> : null}
    </div>
  );
}
