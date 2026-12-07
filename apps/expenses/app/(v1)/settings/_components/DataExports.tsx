"use client";

/**
 * Settings › Données et exports (spec §38): the full JSON export and the
 * register as CSV / XLSX for a period. Every download is an explicit action
 * behind a confirmation — a file always holds unmasked amounts.
 */

import { Download } from "lucide-react";
import { useState } from "react";

import { useClosingTexts } from "../../_ui/closing-texts";
import { Button, Checkbox, Field, Segmented, Select, TextInput } from "../../_ui/controls";
import { ConfirmDialog } from "../../_ui/feedback";
import { Section } from "../../_ui/Section";
import type { CommonTexts } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function DataExportsView({ today, c, nav, kinds, analyses = [] }: { today: string; c: CommonTexts; nav: SettingsNavTexts; kinds: Record<ChangeKind, ChangeKindTexts>; analyses?: { id: string; name: string }[] }) {
  const t = useClosingTexts().data;
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const [format, setFormat] = useState<"csv" | "xlsx">("xlsx");
  const [ask, setAsk] = useState<string | null>(null);
  // UI-040: nothing chosen at first — the export action waits for an explicit choice
  const [analysis, setAnalysis] = useState("");
  const [ok, setOk] = useState(false);
  const period = DATE.test(from) && DATE.test(to) && from <= to;
  const open = (url: string) => {
    setOk(false);
    setAsk(url);
  };
  return (
    <div>
      <StHead page="data" nav={nav} kinds={kinds} sub={t.sub} />
      <Section id="set:data-json" title={t.full}>
        <div className="ex-stack" style={{ gap: 8 }}>
          <span className="ex-help">{t.fullHelp}</span>
          <Button variant="secondary" icon={<Download className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => open("/api/exports?kind=json&confirm=1")}>
            {t.download}
          </Button>
        </div>
      </Section>
      <Section id="set:data-register" title={t.register}>
        <div className="ex-stack" style={{ gap: 10 }}>
          <span className="ex-help">{t.registerHelp}</span>
          <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <Field label={t.from}>
              <TextInput type="date" value={from} onChange={setFrom} invalid={!DATE.test(from)} />
            </Field>
            <Field label={t.to}>
              <TextInput type="date" value={to} onChange={setTo} invalid={!DATE.test(to) || from > to} />
            </Field>
          </div>
          <Field label={t.format}>
            <Segmented aria-label={t.format} value={format} onChange={setFormat} options={[{ value: "xlsx", label: "XLSX" }, { value: "csv", label: "CSV" }]} />
          </Field>
          <Button variant="secondary" disabled={!period} icon={<Download className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => open(`/api/exports?kind=${format}&from=${from}&to=${to}&confirm=1`)}>
            {t.download}
          </Button>
          <span className="ex-help">{t.formulaNote}</span>
        </div>
      </Section>
      <Section id="set:data-more" title={t.more}>
        <div className="ex-stack" style={{ gap: "var(--space-4)" }}>
          <span className="ex-help">{t.moreHelp}</span>
          {/* UI-040: three separate groups; the analysis select and its export action read as one field and its action */}
          <div className="st-export-group" role="group" aria-labelledby="exp-analysis">
            <div className="title-sm" id="exp-analysis">
              {t.analysis}
            </div>
            {analyses.length ? (
              <div className="st-export-row">
                <div className="st-export-field">
                  <Field label={t.analysisPick}>
                    <Select aria-label={t.analysisPick} value={analysis} onChange={setAnalysis} placeholder={t.analysisPlaceholder} options={analyses.map((a) => ({ key: a.id, label: a.name }))} />
                  </Field>
                </div>
                <Button variant="secondary" disabled={!analysis} icon={<Download className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => open(`/api/exports?kind=analysis&id=${analysis}&confirm=1`)}>
                  {t.downloadAnalysis}
                </Button>
              </div>
            ) : (
              <span className="ex-subtle">{t.noAnalysis}</span>
            )}
          </div>
          <div className="st-export-group" role="group" aria-labelledby="exp-products">
            <div className="title-sm" id="exp-products">
              {t.productsTitle}
            </div>
            <span className="ex-help">{t.productsHelp}</span>
            <div>
              <Button variant="secondary" icon={<Download className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => open("/api/exports?kind=products&confirm=1")}>
                {t.products}
              </Button>
            </div>
          </div>
          <div className="st-export-group" role="group" aria-labelledby="exp-prices">
            <div className="title-sm" id="exp-prices">
              {t.pricesTitle}
            </div>
            <span className="ex-help">{t.pricesHelp}</span>
            <div>
              <Button variant="secondary" icon={<Download className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => open("/api/exports?kind=prices&confirm=1")}>
                {t.prices}
              </Button>
            </div>
          </div>
        </div>
      </Section>
      <ConfirmDialog
        isOpen={!!ask}
        onClose={() => setAsk(null)}
        title={t.confirmTitle}
        description={t.confirmText}
        confirmLabel={t.confirmButton}
        cancelLabel={c.cancel}
        confirmDisabled={!ok}
        onConfirm={() => {
          if (ask) window.location.assign(ask);
          setAsk(null);
        }}
      >
        <Checkbox checked={ok} onChange={setOk}>
          {t.confirmCheck}
        </Checkbox>
      </ConfirmDialog>
    </div>
  );
}
