"use client";

/**
 * Statistiques › Analyse (O-002, ST-CA-01…04): one dimension × one measure
 * on a relative or fixed period, a perspective and filters; the visual
 * follows the compatibility rule (line only over time, donut only for
 * shares). Saved analyses: open, edit, duplicate, delete (its widget too,
 * transactions untouched), pin to the dashboard. The groups are computed on
 * the server; nothing of the ledger is sent to the browser.
 */

import { Copy, Pin, Plus, Trash2 } from "lucide-react";
import { useState, useTransition } from "react";

import { type AnalysisResult, DIMENSIONS, MEASURES, VISUALS, effectiveVisual, visualAllowed } from "@/domain/stats/analysis";
import { formatDay } from "@/domain/format";
import { PERSPECTIVES } from "@/domain/stats/periods";
import type { AnalysisConfigStored } from "@/server/analyses";

import { Button, Checkbox, Field, Select, Segmented, TextInput } from "../../_ui/controls";
import { Alert, Badge, Collapsible, ConfirmDialog } from "../../_ui/feedback";
import { Amount, Sensitive, usePrivacy } from "../../_ui/privacy";
import { useStatsTexts } from "../../_ui/stats-texts";
import { deleteAnalysisAction, duplicateAnalysisAction, pinAnalysisAction, runAnalysisAction, saveAnalysisAction } from "../actions";
import { AnalysisChart } from "./AnalysisChart";
import { useAppRouter } from "../../_ui/navigation";

type Figure = { masked: string; unknown: string };
type Saved = { id: string; name: string; pinned: boolean; config: AnalysisConfigStored };
const RANGES = ["cur", "last30", "w12", "fixed"] as const;

export function AnalysisView({
  analyses,
  openId,
  initial,
  labels,
  categories,
  payments,
  today,
  figure,
}: {
  analyses: Saved[];
  openId: string | null;
  initial: { config: AnalysisConfigStored; from: string; to: string; result: AnalysisResult };
  labels: Record<string, string>;
  categories: { id: string; label: string }[];
  payments: { key: string; label: string }[];
  today: string;
  figure: Figure;
}) {
  const t = useStatsTexts();
  const { locale } = usePrivacy();
  const router = useAppRouter();
  const [pending, start] = useTransition();
  const [current, setCurrent] = useState<string | null>(openId);
  const [cfg, setCfg] = useState<AnalysisConfigStored>(initial.config);
  const [saved, setSaved] = useState<AnalysisConfigStored>(initial.config);
  const [run, setRun] = useState({ from: initial.from, to: initial.to, result: initial.result });
  const [replaced, setReplaced] = useState(false);
  const [saving, setSaving] = useState<null | { asNew: boolean }>(null);
  const [name, setName] = useState("");
  const [pinOnSave, setPinOnSave] = useState(true);
  const [deleting, setDeleting] = useState<Saved | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(cfg) !== JSON.stringify(saved);
  const openSaved = current ? analyses.find((a) => a.id === current) : undefined;

  const refresh = (next: AnalysisConfigStored) =>
    start(async () => {
      if (next.range === "fixed" && (!next.from || !next.to || next.from > next.to)) return;
      const r = await runAnalysisAction(next);
      if (r.ok) setRun(r.data);
    });
  const update = (patch: Partial<AnalysisConfigStored>) => {
    const merged = { ...cfg, ...patch };
    const v = effectiveVisual(merged.dimension, merged.measure, merged.visual);
    setReplaced(v.replaced);
    const next = { ...merged, visual: v.visual };
    setCfg(next);
    refresh(next);
  };
  const open = (a: Saved | null) => {
    const c = a?.config ?? { ...initial.config, range: "cur" as const, from: null, to: null, dimension: "category" as const, measure: "sum" as const, visual: "bar" as const, filters: { categories: [], payments: [] } };
    setCurrent(a?.id ?? null);
    setCfg(c);
    setSaved(c);
    setReplaced(false);
    refresh(c);
  };
  const day = (d: string) => formatDay(d, locale, { today, year: true });
  return (
    <div className="ex-stack" style={{ gap: 16 }}>
      <section className="ex-card">
        <div className="ex-card__head">
          <span className="ex-card__title" style={{ flex: 1 }}>
            {t.analysis.saved}
          </span>
          <Button size="sm" variant="secondary" icon={<Plus className="ex-ic ex-ic--sm" />} onClick={() => open(null)}>
            {t.analysis.newOne}
          </Button>
        </div>
        <div className="ex-card__body">
          {analyses.length ? (
            <div className="ca-list">
              {analyses.map((a) => (
                <div key={a.id} className="ex-card" style={{ padding: 12, outline: a.id === current ? "2px solid var(--brand)" : undefined }}>
                  <div className="ex-row" style={{ justifyContent: "space-between", gap: 6, alignItems: "center" }}>
                    <b style={{ fontSize: 14 }}>{a.name}</b>
                    {a.pinned ? <Badge tone="brand" icon={<Pin className="ex-ic ex-ic--sm" />}>{t.analysis.pinned}</Badge> : null}
                  </div>
                  <div className="ex-subtle" style={{ fontSize: 12, margin: "4px 0 8px" }}>
                    {t.analysis.dims[a.config.dimension]} · {t.analysis.measures[a.config.measure]} · {t.analysis.ranges[a.config.range]}
                  </div>
                  <div className="ex-row" style={{ gap: 4, flexWrap: "wrap" }}>
                    <Button size="sm" variant="secondary" onClick={() => open(a)}>
                      {t.analysis.open}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon={<Pin className="ex-ic ex-ic--sm" />}
                      label={a.pinned ? t.analysis.unpin : t.analysis.pin}
                      disabled={pending}
                      onClick={() =>
                        start(async () => {
                          await pinAnalysisAction(a.id, !a.pinned);
                          router.refresh();
                        })
                      }
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon={<Copy className="ex-ic ex-ic--sm" />}
                      label={t.analysis.duplicate}
                      disabled={pending}
                      onClick={() =>
                        start(async () => {
                          await duplicateAnalysisAction(a.id, t.analysis.copy);
                          router.refresh();
                        })
                      }
                    />
                    <Button size="sm" variant="ghost" iconOnly icon={<Trash2 className="ex-ic ex-ic--sm" />} label={t.analysis.delete} disabled={pending} onClick={() => setDeleting(a)} />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="ex-subtle">{t.analysis.none}</p>
          )}
        </div>
      </section>

      <div className="ca-grid">
        <section className="ex-card ca-cfg">
          <div className="ex-card__head">
            <span className="ex-card__title" style={{ flex: 1 }}>
              {openSaved?.name ?? t.analysis.newOne}
            </span>
            {dirty ? <Badge tone="warning">{t.analysis.unsaved}</Badge> : null}
          </div>
          <div className="ex-card__body ex-stack" style={{ gap: 12 }}>
            <span className="ex-help">{t.analysis.intro}</span>
            <Field label={t.analysis.range} help={cfg.range === "fixed" ? t.analysis.fixedHelp : t.analysis.relativeHelp}>
              <Select aria-label={t.analysis.range} value={cfg.range} onChange={(v) => update({ range: v as AnalysisConfigStored["range"], ...(v === "fixed" ? { from: cfg.from ?? run.from, to: cfg.to ?? run.to } : {}) })} options={RANGES.map((r) => ({ key: r, label: t.analysis.ranges[r] }))} />
            </Field>
            {cfg.range === "fixed" ? (
              <div className="ex-row" style={{ gap: 8 }}>
                <TextInput type="date" aria-label={t.bar.from} value={cfg.from ?? ""} onChange={(v) => update({ from: v || null })} />
                <TextInput type="date" aria-label={t.bar.to} value={cfg.to ?? ""} onChange={(v) => update({ to: v || null })} />
              </div>
            ) : null}
            <Field label={t.analysis.perspective}>
              <Segmented aria-label={t.analysis.perspective} value={cfg.perspective} onChange={(v) => update({ perspective: v })} options={PERSPECTIVES.map((p) => ({ value: p, label: t.bar.perspectives[p] }))} />
            </Field>
            <Collapsible title={t.analysis.categories} summary={cfg.filters.categories.length ? String(cfg.filters.categories.length) : t.analysis.all}>
              <div className="ex-stack" style={{ gap: 2, maxHeight: 200, overflowY: "auto" }}>
                {categories.map((c) => (
                  <Checkbox key={c.id} checked={cfg.filters.categories.includes(c.id)} onChange={(v) => update({ filters: { ...cfg.filters, categories: v ? [...cfg.filters.categories, c.id] : cfg.filters.categories.filter((x) => x !== c.id) } })}>
                    {c.label}
                  </Checkbox>
                ))}
              </div>
            </Collapsible>
            <Collapsible title={t.analysis.payments} summary={cfg.filters.payments.length ? String(cfg.filters.payments.length) : t.analysis.all}>
              <div className="ex-stack" style={{ gap: 2 }}>
                {[{ key: "cash", label: t.groups.cash }, { key: "cibus", label: t.groups.cibus }, { key: "bank", label: t.groups.bank }, ...payments].map((p) => (
                  <Checkbox key={p.key} checked={cfg.filters.payments.includes(p.key)} onChange={(v) => update({ filters: { ...cfg.filters, payments: v ? [...cfg.filters.payments, p.key] : cfg.filters.payments.filter((x) => x !== p.key) } })}>
                    {p.label}
                  </Checkbox>
                ))}
              </div>
            </Collapsible>
            <Field label={t.analysis.dimension}>
              <Select aria-label={t.analysis.dimension} value={cfg.dimension} onChange={(v) => update({ dimension: v as AnalysisConfigStored["dimension"] })} options={DIMENSIONS.map((d) => ({ key: d, label: t.analysis.dims[d] }))} />
            </Field>
            <Field label={t.analysis.measure} help={cfg.measure === "evo" ? t.analysis.evoHelp : undefined}>
              <Select aria-label={t.analysis.measure} value={cfg.measure} onChange={(v) => update({ measure: v as AnalysisConfigStored["measure"], ...(v === "evo" ? { visual: "line" as const } : {}) })} options={MEASURES.map((m) => ({ key: m, label: t.analysis.measures[m] }))} />
            </Field>
            <Field label={t.analysis.visual}>
              <div className="ex-row" style={{ gap: 4, flexWrap: "wrap" }}>
                {VISUALS.map((v) => {
                  const ok = visualAllowed(cfg.dimension, cfg.measure, v);
                  return (
                    <span key={v} title={ok ? undefined : t.analysis.notSuited}>
                      <Button size="sm" variant={cfg.visual === v ? "primary" : "secondary"} disabled={!ok} onClick={() => update({ visual: v })}>
                        {t.analysis.visuals[v]}
                      </Button>
                    </span>
                  );
                })}
              </div>
            </Field>
            {replaced ? <Alert severity="info">{t.analysis.replaced}</Alert> : null}
            <div className="ex-row" style={{ gap: 6, flexWrap: "wrap" }}>
              {openSaved ? (
                <Button
                  variant="primary"
                  disabled={pending || !dirty}
                  onClick={() =>
                    start(async () => {
                      const r = await saveAnalysisAction({ id: openSaved.id, name: openSaved.name, config: cfg, pin: openSaved.pinned });
                      if (r.ok) {
                        setSaved(cfg);
                        router.refresh();
                      }
                    })
                  }
                >
                  {t.analysis.update}
                </Button>
              ) : null}
              <Button
                variant={openSaved ? "secondary" : "primary"}
                disabled={pending}
                onClick={() => {
                  setName(t.analysis.defaultName(t.analysis.dims[cfg.dimension]));
                  setPinOnSave(true);
                  setError(null);
                  setSaving({ asNew: true });
                }}
              >
                {openSaved ? t.analysis.saveAs : t.analysis.save}
              </Button>
            </div>
          </div>
        </section>

        <section className="ex-card">
          <div className="ex-card__head">
            <span className="ex-card__title" style={{ flex: 1 }}>
              {t.analysis.dims[run.result.dimension]} · {t.analysis.measures[cfg.measure]}
            </span>
            <span className="ex-subtle" style={{ fontSize: 12 }}>
              {t.bar.range(day(run.from), day(run.to))}
            </span>
          </div>
          <div className="ex-card__body ex-stack" style={{ gap: 8 }} aria-busy={pending}>
            <AnalysisChart result={run.result} config={cfg} labels={labels} figure={figure} from={run.from} to={run.to} />
            <div className="ex-row" style={{ justifyContent: "space-between", fontSize: 13 }}>
              <span className="ex-subtle">
                {t.analysis.total} · <Sensitive t={figure}>{t.analysis.transactions(run.result.transactions)}</Sensitive>
              </span>
              <Amount value={run.result.total} t={figure} whole />
            </div>
          </div>
        </section>
      </div>

      <ConfirmDialog
        isOpen={!!saving}
        title={t.analysis.save}
        confirmLabel={t.analysis.save}
        cancelLabel={t.cancel}
        onClose={() => setSaving(null)}
        confirmDisabled={!name.trim()}
        error={error}
        onConfirm={async () => {
          const r = await saveAnalysisAction({ id: null, name: name.trim(), config: cfg, pin: pinOnSave });
          if (!r.ok) {
            setError(r.error === "conflict" ? `${t.analysis.name} ✕` : r.error);
            return;
          }
          setSaving(null);
          setCurrent(r.data.id);
          setSaved(cfg);
          router.refresh();
        }}
      >
        <div className="ex-stack" style={{ gap: 10 }}>
          <Field label={t.analysis.name}>
            <TextInput value={name} onChange={setName} maxLength={60} autoFocus />
          </Field>
          <Checkbox checked={pinOnSave} onChange={setPinOnSave}>
            {t.analysis.pinOnSave}
          </Checkbox>
          <span className="ex-help">{cfg.range === "fixed" ? t.analysis.savedFixed : t.analysis.savedRelative}</span>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={!!deleting}
        title={t.analysis.deleteTitle}
        confirmLabel={t.analysis.delete}
        cancelLabel={t.cancel}
        danger
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          await deleteAnalysisAction(deleting.id);
          if (deleting.id === current) open(null);
          setDeleting(null);
          router.refresh();
        }}
      >
        {t.analysis.deleteText}
      </ConfirmDialog>
    </div>
  );
}
