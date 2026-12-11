"use client";

/**
 * Settings › Projections (O-004, D-010): horizon, scenario, historical
 * method, one-off exclusion, history minimum and partial months, and the
 * scenario percentages (variable expenses, unconfirmed income). The single
 * source the engine reads (`preferences.projection`); a calculation setting:
 * transactions, declared balances, budgets and closings never change.
 */

import { useState } from "react";

import { parseShekels, toShekelsString } from "@/domain/money";
import { type ProjectionSettings, SCENARIOS } from "@/domain/projection-settings";

import { Button, Field, Segmented, Select, TextInput, Toggle } from "../../_ui/controls";
import { Alert } from "../../_ui/feedback";
import { Section } from "../../_ui/Section";
import { useStatsTexts } from "../../_ui/stats-texts";
import { saveProjectionSettingsAction } from "../../statistics/actions";
import { useRun } from "../../statistics/finances/_components/kit";
import type { CommonTexts } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";

const PCT = /^-?\d{1,2}$/;

export function ProjectionSettingsView({ config, c, nav, kinds }: { config: ProjectionSettings; c: CommonTexts; nav: SettingsNavTexts; kinds: Record<ChangeKind, ChangeKindTexts> }) {
  const all = useStatsTexts();
  const t = all.projections;
  const { run, pending, error } = useRun(c);
  const [cfg, setCfg] = useState(config);
  const [threshold, setThreshold] = useState(toShekelsString(config.oneOffThreshold));
  const [pcts, setPcts] = useState({
    variable: Object.fromEntries(SCENARIOS.map((s) => [s, String(config.variable[s])])) as Record<(typeof SCENARIOS)[number], string>,
    incomeGrowth: Object.fromEntries(SCENARIOS.map((s) => [s, String(config.incomeGrowth[s])])) as Record<(typeof SCENARIOS)[number], string>,
  });
  const pctOk = SCENARIOS.every((s) => PCT.test(pcts.variable[s].replace("−", "-")) && PCT.test(pcts.incomeGrowth[s].replace("−", "-")));
  const amount = parseShekels(threshold);
  const minOk = Number.isInteger(cfg.history.minMonths) && cfg.history.minMonths >= 1 && cfg.history.minMonths <= 24;
  const valid = pctOk && amount !== null && amount >= 0 && minOk;
  const num = (v: string) => Number(v.replace("−", "-"));
  const pctRow = (key: "variable" | "incomeGrowth") => (
    <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
      {SCENARIOS.map((s) => (
        <Field key={s} label={t.scenarios[s]}>
          <TextInput value={pcts[key][s]} onChange={(v) => setPcts({ ...pcts, [key]: { ...pcts[key], [s]: v } })} inputMode="numeric" maxLength={3} invalid={!PCT.test(pcts[key][s].replace("−", "-"))} />
        </Field>
      ))}
    </div>
  );
  return (
    <div>
      <StHead page="projections" nav={nav} kinds={kinds} sub={t.set.sub} />
      <Section id="set:proj-main" title={all.projections.title}>
        <div className="ex-stack" style={{ gap: 14 }}>
          <Field label={t.horizon}>
            <Segmented aria-label={t.horizon} value={String(cfg.horizon) as "3" | "6" | "12"} onChange={(v) => setCfg({ ...cfg, horizon: Number(v) as 3 | 6 | 12 })} options={(["3", "6", "12"] as const).map((h) => ({ value: h, label: t.months(Number(h)) }))} />
          </Field>
          <Field label={t.scenario}>
            <Segmented aria-label={t.scenario} value={cfg.scenario} onChange={(v) => setCfg({ ...cfg, scenario: v })} options={SCENARIOS.map((s) => ({ value: s, label: t.scenarios[s] }))} />
          </Field>
          <Field label={t.set.method}>
            <Select aria-label={t.set.method} value={cfg.method} onChange={(v) => setCfg({ ...cfg, method: v as ProjectionSettings["method"] })} options={(["avg3", "avg6", "med3"] as const).map((m) => ({ key: m, label: t.assumptions.methods[m] }))} />
          </Field>
          <Toggle checked={cfg.excludeOneOff} onChange={(v) => setCfg({ ...cfg, excludeOneOff: v })}>
            {t.set.excludeOneOff}
          </Toggle>
          <Field label={t.set.threshold}>
            <TextInput value={threshold} onChange={setThreshold} inputMode="decimal" invalid={amount === null} />
          </Field>
          <Field label={t.set.minMonths}>
            <TextInput value={String(cfg.history.minMonths)} onChange={(v) => setCfg({ ...cfg, history: { ...cfg.history, minMonths: Number(v) } })} inputMode="numeric" maxLength={2} invalid={!minOk} />
          </Field>
          <Field label={t.set.partial}>
            <Segmented aria-label={t.set.partial} value={cfg.history.partial} onChange={(v) => setCfg({ ...cfg, history: { ...cfg.history, partial: v } })} options={(["exclude", "prorata"] as const).map((p) => ({ value: p, label: t.set.partials[p] }))} />
          </Field>
        </div>
      </Section>
      <Section id="set:proj-scn" title={t.scenario}>
        <div className="ex-stack" style={{ gap: 12 }}>
          <b style={{ fontSize: 13 }}>{t.set.variable}</b>
          {pctRow("variable")}
          <b style={{ fontSize: 13 }}>{t.set.income}</b>
          {pctRow("incomeGrowth")}
          <span className="ex-help">{t.set.pctHelp}</span>
          <span className="ex-help">{t.assumptions.fixed}</span>
        </div>
      </Section>
      {!pctOk ? <Alert severity="warning">{t.set.invalid}</Alert> : null}
      {error ? <Alert severity="danger">{error}</Alert> : null}
      <div className="ex-row" style={{ gap: 10, alignItems: "center", marginTop: 12 }}>
        <span className="ex-subtle" style={{ flex: 1, fontSize: 12 }}>
          {t.set.calcNote}
        </span>
        <Button
          variant="primary"
          disabled={!valid || pending}
          onClick={() =>
            void run(
              () =>
                saveProjectionSettingsAction({
                  ...cfg,
                  oneOffThreshold: amount!,
                  variable: Object.fromEntries(SCENARIOS.map((s) => [s, num(pcts.variable[s])])) as ProjectionSettings["variable"],
                  incomeGrowth: Object.fromEntries(SCENARIOS.map((s) => [s, num(pcts.incomeGrowth[s])])) as ProjectionSettings["incomeGrowth"],
                }),
              t.set.saved,
            )
          }
        >
          {c.save}
        </Button>
      </div>
    </div>
  );
}
