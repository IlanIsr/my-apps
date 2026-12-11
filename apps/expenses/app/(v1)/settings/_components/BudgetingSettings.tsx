"use client";

/**
 * Settings › Budgets et objectifs (design SPAGES.budgets / envs / goals):
 * monthly budgets and envelopes changed from an effective month (current by
 * default, next, or a chosen month) with an impact preview — earlier months
 * keep their values, closed months concerned are listed — and goals.
 */

import { Archive, ArchiveRestore, History, Pencil, Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { type Pace, PACES } from "@/domain/budgets";
import { DEFICIT_POLICIES, type DeficitPolicy, SURPLUS_POLICIES, type SurplusPolicy } from "@/domain/envelopes";
import { type Locale, formatMonth } from "@/domain/format";

import { Button, Checkbox, Field, Segmented, Select, TextInput, Toggle } from "../../_ui/controls";
import { Alert, Badge, ConfirmDialog } from "../../_ui/feedback";
import { usePlanningTexts } from "../../_ui/planning-texts";
import { Amount, type FigureTexts } from "../../_ui/privacy";
import { Section } from "../../_ui/Section";
import { MoneyInput, agorotOf, useRun } from "../../statistics/finances/_components/kit";
import {
  archiveEnvelopeAction,
  archiveGoalAction,
  createEnvelopeAction,
  createGoalAction,
  previewBudgetAction,
  previewEnvelopeAction,
  setBudgetAction,
  setEnvelopeVersionAction,
  setGoalAmountAction,
  updateEnvelopeAction,
} from "../../statistics/budgets/actions";
import type { CommonTexts } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";
import { useAppRouter } from "../../_ui/navigation";

interface Chrome {
  c: CommonTexts;
  nav: SettingsNavTexts;
  kinds: Record<ChangeKind, ChangeKindTexts>;
}

type Effective = { mode: "current" } | { mode: "next" } | { mode: "custom"; month: string };

const fmtInput = (agorot: number) => (agorot / 100).toFixed(2).replace(".", ",");

/** Current month (default), next month, or a chosen month. */
function EffectivePicker({ value, onChange, current }: { value: Effective; onChange: (v: Effective) => void; current: string }) {
  const k = usePlanningTexts().budgeting.settings.budgets.editor;
  return (
    <Field label={k.effective}>
      <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
        <Segmented
          value={value.mode}
          onChange={(m) => onChange(m === "custom" ? { mode: "custom", month: value.mode === "custom" ? value.month : current } : { mode: m })}
          options={[
            { value: "current", label: k.current },
            { value: "next", label: k.nextMonth },
            { value: "custom", label: k.custom },
          ]}
          aria-label={k.effective}
        />
        {value.mode === "custom" ? (
          <div style={{ width: 150 }}>
            <input className="ex-input" type="month" value={value.month} onChange={(e) => onChange({ mode: "custom", month: e.target.value })} aria-label={k.custom} dir="ltr" />
          </div>
        ) : null}
      </div>
    </Field>
  );
}

// ───────────────────────────── budgets ─────────────────────────────

export interface BudgetRow {
  categoryId: string;
  label: string;
  parentId: string | null;
  amount: number | null;
  pace: Pace | null;
  since: string | null;
  next: { month: string; amount: number | null } | null;
  spent: number;
  versions: { effectiveMonth: string; amount: number | null; pace: Pace; reason: string | null }[];
}

export function BudgetsSettingsView({ rows, currentMonth, locale, fig, c, nav, kinds }: { rows: BudgetRow[]; currentMonth: string; locale: Locale; fig: FigureTexts } & Chrome) {
  const all = usePlanningTexts().budgeting;
  const t = all.settings.budgets;
  const [edit, setEdit] = useState<BudgetRow | null>(null);
  const budgeted = rows.filter((r) => r.amount !== null || r.versions.length);
  const free = rows.filter((r) => !r.versions.length);
  if (edit) return <BudgetEditor row={edit} currentMonth={currentMonth} locale={locale} fig={fig} onDone={() => setEdit(null)} c={c} nav={nav} kinds={kinds} />;
  return (
    <div>
      <StHead page="budgets" nav={nav} kinds={kinds} sub={t.sub} />
      <Section id="set:b-list" title={t.list(formatMonth(currentMonth, locale))} summary={<Amount value={budgeted.filter((r) => !r.parentId).reduce((s, r) => s + (r.amount ?? 0), 0)} t={fig} whole />} flush>
        {budgeted.length === 0 ? (
          <div className="ex-subtle" style={{ padding: 16 }}>
            {t.none}
          </div>
        ) : (
          <div className="ov-tablewrap">
            <table className="ex-table cm-table">
              <thead>
                <tr>
                  <th>{t.cols.category}</th>
                  <th className="ex-num">{t.cols.amount}</th>
                  <th>{t.cols.pace}</th>
                  <th>{t.cols.since}</th>
                  <th className="ex-num">{t.cols.spent(formatMonth(currentMonth, locale))}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {budgeted.map((r) => (
                  <tr key={r.categoryId} data-testid="budget-row">
                    <td style={{ paddingInlineStart: r.parentId ? 28 : undefined }}>{r.parentId ? r.label : <b style={{ fontWeight: 500 }}>{r.label}</b>}</td>
                    <td className="ex-num">{r.amount === null ? <span className="ex-subtle">—</span> : <Amount value={r.amount} t={fig} whole />}</td>
                    <td>{r.pace ? all.budgets.paces[r.pace] : ""}</td>
                    <td>
                      {r.since ? formatMonth(r.since, locale) : ""}
                      {r.next ? (
                        <div className="st-meta">
                          <Badge tone="info">{t.next(r.next.amount === null ? "—" : fmtInput(r.next.amount), formatMonth(r.next.month, locale))}</Badge>
                        </div>
                      ) : null}
                    </td>
                    <td className="ex-num">
                      <Amount value={r.spent} t={fig} whole />
                    </td>
                    <td>
                      <Button variant="ghost" size="sm" iconOnly label={t.editor.title(r.label)} icon={<Pencil className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setEdit(r)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      {free.length ? (
        <Section id="set:b-new" title={t.add} summary={String(free.length)}>
          <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <div style={{ width: 280 }}>
              <Select value="" onChange={(id) => setEdit(free.find((r) => r.categoryId === id) ?? null)} aria-label={t.addPlaceholder} options={[{ key: "", label: t.addPlaceholder }, ...free.map((r) => ({ key: r.categoryId, label: r.label }))]} />
            </div>
            <span className="ex-subtle" style={{ fontSize: 12 }}>
              {t.addHelp}
            </span>
          </div>
        </Section>
      ) : null}
    </div>
  );
}

function BudgetEditor({ row, currentMonth, locale, fig, onDone, c, nav, kinds }: { row: BudgetRow; currentMonth: string; locale: Locale; fig: FigureTexts; onDone: () => void } & Chrome) {
  const all = usePlanningTexts().budgeting;
  const k = all.settings.budgets.editor;
  const router = useAppRouter();
  const [amount, setAmount] = useState(row.amount === null ? "" : fmtInput(row.amount));
  const [pace, setPace] = useState<Pace>(row.pace ?? "linear");
  const [end, setEnd] = useState(false);
  const [eff, setEff] = useState<Effective>({ mode: "current" });
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [preview, setPreview] = useState<{ effectiveMonth: string; affectedPastMonths: string[]; closedAffected: string[]; previous: { amount: number | null } | null } | null>(null);
  const { run, error, pending } = useRun(c);
  const v = agorotOf(amount);
  const invalid = !end && (v === null || v < 0);
  useEffect(() => {
    let live = true;
    void previewBudgetAction({ categoryId: row.categoryId, amount: end ? null : (v ?? 0), pace, effectiveFrom: eff }).then((r) => {
      if (live && r.ok) setPreview(r.data);
    });
    return () => {
      live = false;
    };
  }, [row.categoryId, end, v, pace, eff]);
  const months = (ms: string[]) => ms.map((m) => formatMonth(m, locale)).join(", ");
  return (
    <div>
      <StHead page="budgets" nav={nav} kinds={kinds} record={row.label} title={k.title(row.label)} />
      <div className="ex-card">
        <div className="ex-card__body st-grid">
          <Field label={k.amount} error={tried && invalid ? k.invalid : null}>
            <MoneyInput value={amount} onChange={setAmount} label={k.amount} invalid={tried && invalid} />
          </Field>
          <Field label={k.pace} help={k.paceHelp}>
            <Select value={pace} onChange={(x) => setPace(x as Pace)} aria-label={k.pace} options={PACES.map((p) => ({ key: p, label: all.budgets.paces[p] }))} />
          </Field>
          {row.amount !== null ? (
            <Field label={k.end}>
              <Toggle checked={end} onChange={setEnd}>
                {k.end}
              </Toggle>
            </Field>
          ) : null}
          <div className="cm-wide">
            <EffectivePicker value={eff} onChange={setEff} current={currentMonth} />
          </div>
          <Field label={k.reason} optional={c.optional}>
            <TextInput value={reason} onChange={setReason} placeholder={k.reasonPlaceholder} maxLength={300} />
          </Field>
        </div>
      </div>
      <div className="title-sm" style={{ margin: "14px 0 6px" }}>
        {k.preview}
      </div>
      {preview ? (
        <div className="ex-impact" data-testid="budget-preview">
          <div className="ex-impact__row">
            <span>{k.from(formatMonth(preview.effectiveMonth, locale))}</span>
            <b>{preview.previous?.amount != null ? k.previous(fmtInput(preview.previous.amount)) : k.noPrevious}</b>
          </div>
          {preview.affectedPastMonths.length ? (
            <div className="ex-impact__row">
              <span>{k.pastRewritten(months(preview.affectedPastMonths))}</span>
            </div>
          ) : null}
          <div className="ex-impact__row">
            <span>{preview.closedAffected.length ? k.closed(months(preview.closedAffected)) : k.noClosed}</span>
          </div>
        </div>
      ) : null}
      {row.versions.length ? (
        <Section id="set:b-hist" title={k.history} icon={History} summary={String(row.versions.length)} defaultClosed>
          <div className="st-ver">
            {[...row.versions].reverse().map((x) => (
              <div className="st-ver__r" key={x.effectiveMonth}>
                <span style={{ width: 140, flex: "none" }}>{formatMonth(x.effectiveMonth, locale)}</span>
                <span style={{ flex: 1 }}>
                  {x.amount === null ? "—" : <Amount value={x.amount} t={fig} whole />} · {all.budgets.paces[x.pace]}
                </span>
                <span className="ex-subtle" style={{ fontSize: 12 }}>
                  {x.reason ?? ""}
                </span>
              </div>
            ))}
          </div>
        </Section>
      ) : null}
      {error ? <Alert severity="danger">{error}</Alert> : null}
      <div className="st-foot">
        <span style={{ flex: 1 }} />
        <Button variant="ghost" onClick={onDone}>
          {c.cancel}
        </Button>
        <Button
          variant="primary"
          disabled={pending}
          onClick={async () => {
            setTried(true);
            if (invalid) return;
            if (await run(() => setBudgetAction({ categoryId: row.categoryId, amount: end ? null : v, pace, effectiveFrom: eff, reason }), k.done(formatMonth(preview?.effectiveMonth ?? currentMonth, locale)))) {
              onDone();
              router.refresh();
            }
          }}
        >
          {k.save}
        </Button>
      </div>
    </div>
  );
}

// ───────────────────────────── envelopes ─────────────────────────────

export interface EnvelopeRow {
  id: string;
  name: string;
  archived: boolean;
  categoryIds: string[];
  current: { allocation: number; surplus: SurplusPolicy; deficit: DeficitPolicy; since: string } | null;
  versions: { effectiveMonth: string; allocation: number; surplus: SurplusPolicy; deficit: DeficitPolicy; reason: string | null }[];
}

export function EnvelopesSettingsView({
  rows,
  categories,
  currentMonth,
  locale,
  fig,
  c,
  nav,
  kinds,
}: { rows: EnvelopeRow[]; categories: { id: string; label: string; envelopeId: string | null }[]; currentMonth: string; locale: Locale; fig: FigureTexts } & Chrome) {
  const all = usePlanningTexts().budgeting;
  const t = all.settings.envelopes;
  const [edit, setEdit] = useState<EnvelopeRow | "new" | null>(null);
  const { run } = useRun(c);
  if (edit) return <EnvelopeEditor row={edit === "new" ? null : edit} categories={categories} currentMonth={currentMonth} locale={locale} fig={fig} onDone={() => setEdit(null)} c={c} nav={nav} kinds={kinds} />;
  return (
    <div>
      <StHead
        page="envelopes"
        nav={nav}
        kinds={kinds}
        sub={t.sub}
        actions={
          <Button variant="primary" size="sm" icon={<Plus className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setEdit("new")}>
            {t.newEnvelope}
          </Button>
        }
      />
      <Alert severity="info">{t.virtual}</Alert>
      <div style={{ height: 12 }} />
      <Section id="set:e-list" title={t.list} summary={String(rows.filter((r) => !r.archived).length)} flush>
        <div className="ov-tablewrap">
          <table className="ex-table cm-table">
            <thead>
              <tr>
                <th>{t.cols.name}</th>
                <th className="ex-num">{t.cols.allocation}</th>
                <th>{t.cols.surplus}</th>
                <th>{t.cols.deficit}</th>
                <th className="v1-desktop-only">{t.cols.categories}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={r.archived ? "fn-superseded" : ""} data-testid="envelope-row">
                  <td>
                    <b style={{ fontWeight: 500 }}>{r.name}</b> {r.archived ? <Badge tone="outline">{t.archived}</Badge> : null}
                    {r.current ? <div className="st-meta">{formatMonth(r.current.since, locale)}</div> : null}
                  </td>
                  <td className="ex-num">{r.current ? <Amount value={r.current.allocation} t={fig} whole /> : "—"}</td>
                  <td>{r.current ? all.envelopes.surplus[r.current.surplus] : ""}</td>
                  <td>{r.current ? all.envelopes.deficit[r.current.deficit] : ""}</td>
                  <td className="v1-desktop-only">{r.categoryIds.map((id) => categories.find((x) => x.id === id)?.label ?? "").join(", ")}</td>
                  <td>
                    <div className="ex-row" style={{ gap: 2, justifyContent: "flex-end" }}>
                      {r.archived ? null : <Button variant="ghost" size="sm" iconOnly label={t.editor.title(r.name)} icon={<Pencil className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setEdit(r)} />}
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        label={r.archived ? t.restore : t.archive}
                        icon={r.archived ? <ArchiveRestore className="ex-ic ex-ic--sm" aria-hidden /> : <Archive className="ex-ic ex-ic--sm" aria-hidden />}
                        onClick={() => void run(() => archiveEnvelopeAction(r.id, !r.archived), r.archived ? t.restore : t.archive)}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section id="set:e-pol" title={t.policies} defaultClosed>
        <div className="ex-stack">
          {SURPLUS_POLICIES.map((p) => (
            <div key={p}>
              <b style={{ fontWeight: 500 }}>{all.envelopes.surplus[p]}</b>
              <div className="ex-subtle" style={{ fontSize: 13 }}>
                {t.surplusHelp[p]}
              </div>
            </div>
          ))}
          {DEFICIT_POLICIES.map((p) => (
            <div key={p}>
              <b style={{ fontWeight: 500 }}>{all.envelopes.deficit[p]}</b>
              <div className="ex-subtle" style={{ fontSize: 13 }}>
                {t.deficitHelp[p]}
              </div>
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}

function EnvelopeEditor({
  row,
  categories,
  currentMonth,
  locale,
  fig,
  onDone,
  c,
  nav,
  kinds,
}: { row: EnvelopeRow | null; categories: { id: string; label: string; envelopeId: string | null }[]; currentMonth: string; locale: Locale; fig: FigureTexts; onDone: () => void } & Chrome) {
  const all = usePlanningTexts().budgeting;
  const k = all.settings.envelopes.editor;
  const router = useAppRouter();
  const [name, setName] = useState(row?.name ?? "");
  const [allocation, setAllocation] = useState(row?.current ? fmtInput(row.current.allocation) : "");
  const [surplus, setSurplus] = useState<SurplusPolicy>(row?.current?.surplus ?? "savings");
  const [deficit, setDeficit] = useState<DeficitPolicy>(row?.current?.deficit ?? "record_only");
  const [cats, setCats] = useState<string[]>(row?.categoryIds ?? []);
  const [eff, setEff] = useState<Effective>({ mode: "current" });
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [closed, setClosed] = useState<string[]>([]);
  const { run, error, pending } = useRun(c);
  const v = agorotOf(allocation);
  useEffect(() => {
    if (!row) return;
    let live = true;
    void previewEnvelopeAction(row.id, { allocation: v ?? 0, surplus, deficit, effectiveFrom: eff }).then((r) => {
      if (live && r.ok) setClosed(r.data.closedAffected);
    });
    return () => {
      live = false;
    };
  }, [row, v, surplus, deficit, eff]);
  const save = async () => {
    setTried(true);
    if (v === null || (!row && !name.trim())) return;
    const ok = row
      ? (await run(() => setEnvelopeVersionAction(row.id, { allocation: v, surplus, deficit, effectiveFrom: eff, reason }), k.saved)) &&
        (JSON.stringify([...cats].sort()) === JSON.stringify([...row.categoryIds].sort()) || (await run(() => updateEnvelopeAction(row.id, { categoryIds: cats }), k.saved)))
      : await run(() => createEnvelopeAction({ name: name.trim(), allocation: v, surplus, deficit, categoryIds: cats, effectiveFrom: eff }), k.created);
    if (ok) {
      onDone();
      router.refresh();
    }
  };
  return (
    <div>
      <StHead page="envelopes" nav={nav} kinds={kinds} record={row?.name ?? k.newTitle} title={row ? k.title(row.name) : k.newTitle} />
      <div className="ex-card">
        <div className="ex-card__body st-grid">
          {row ? null : (
            <Field label={k.name} error={tried && !name.trim() ? k.nameRequired : null}>
              <TextInput value={name} onChange={setName} placeholder={k.namePlaceholder} maxLength={60} invalid={tried && !name.trim()} />
            </Field>
          )}
          <Field label={k.allocation} error={tried && v === null ? k.invalid : null}>
            <MoneyInput value={allocation} onChange={setAllocation} label={k.allocation} invalid={tried && v === null} />
          </Field>
          <div className="cm-wide">
            <Field label={k.surplus}>
              <Segmented value={surplus} onChange={setSurplus} options={SURPLUS_POLICIES.map((p) => ({ value: p, label: all.envelopes.surplus[p] }))} aria-label={k.surplus} />
            </Field>
          </div>
          <div className="cm-wide">
            <Field label={k.deficit} help={all.settings.envelopes.deficitHelp[deficit]}>
              <Segmented value={deficit} onChange={setDeficit} options={DEFICIT_POLICIES.map((p) => ({ value: p, label: all.envelopes.deficit[p] }))} aria-label={k.deficit} />
            </Field>
          </div>
          <div className="cm-wide">
            <Field label={k.categories} help={k.categoriesHelp}>
              <div className="tx-checks">
                {categories
                  .filter((x) => !x.envelopeId || x.envelopeId === row?.id)
                  .map((x) => (
                    <Checkbox key={x.id} checked={cats.includes(x.id)} onChange={(on) => setCats(on ? [...cats, x.id] : cats.filter((y) => y !== x.id))}>
                      {x.label}
                    </Checkbox>
                  ))}
              </div>
            </Field>
          </div>
          <div className="cm-wide">
            <EffectivePicker value={eff} onChange={setEff} current={currentMonth} />
          </div>
          {row ? (
            <Field label={k.reason} optional={c.optional}>
              <TextInput value={reason} onChange={setReason} maxLength={300} />
            </Field>
          ) : null}
        </div>
      </div>
      {row ? (
        <>
          <div className="title-sm" style={{ margin: "14px 0 6px" }}>
            {k.preview}
          </div>
          <div className="ex-impact">
            <div className="ex-impact__row">
              <span>{closed.length ? k.closed(closed.map((m) => formatMonth(m, locale)).join(", ")) : k.noClosed}</span>
            </div>
          </div>
          <Section id="set:e-hist" title={k.history} icon={History} summary={String(row.versions.length)} defaultClosed>
            <div className="st-ver">
              {[...row.versions].reverse().map((x) => (
                <div className="st-ver__r" key={x.effectiveMonth}>
                  <span style={{ width: 140, flex: "none" }}>{formatMonth(x.effectiveMonth, locale)}</span>
                  <span style={{ flex: 1 }}>
                    <Amount value={x.allocation} t={fig} whole /> · {all.envelopes.surplus[x.surplus]} · {all.envelopes.deficit[x.deficit]}
                  </span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    {x.reason ?? ""}
                  </span>
                </div>
              ))}
            </div>
          </Section>
        </>
      ) : null}
      {error ? <Alert severity="danger">{error}</Alert> : null}
      <div className="st-foot">
        <span style={{ flex: 1 }} />
        <Button variant="ghost" onClick={onDone}>
          {c.cancel}
        </Button>
        <Button variant="primary" disabled={pending} onClick={() => void save()}>
          {row ? k.save : k.create}
        </Button>
      </div>
    </div>
  );
}

// ───────────────────────────── goals ─────────────────────────────

export interface GoalRow {
  id: string;
  name: string;
  kind: "spending" | "savings" | "debt" | "other";
  archived: boolean;
  scope: "total" | "method" | null;
  method: "cash" | "card" | "bank" | "cibus" | null;
  amount: number | null;
  targetAmount: number | null;
  targetDate: string | null;
  note: string | null;
}

export function GoalsSettingsView({
  rows,
  commitments,
  currentMonth,
  fig,
  c,
  nav,
  kinds,
}: { rows: GoalRow[]; commitments: { id: string; name: string }[]; currentMonth: string; fig: FigureTexts } & Chrome) {
  const all = usePlanningTexts().budgeting;
  const t = all.settings.goals;
  const [creating, setCreating] = useState(false);
  const [amountOf, setAmountOf] = useState<GoalRow | null>(null);
  const { run } = useRun(c);
  return (
    <div>
      <StHead
        page="goals"
        nav={nav}
        kinds={kinds}
        sub={t.sub}
        actions={
          <Button variant="primary" size="sm" icon={<Plus className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setCreating(true)}>
            {t.newGoal}
          </Button>
        }
      />
      <Section id="set:g-list" title={t.list} summary={String(rows.filter((r) => !r.archived).length)} flush>
        <div className="ov-tablewrap">
          <table className="ex-table cm-table">
            <thead>
              <tr>
                <th>{t.cols.goal}</th>
                <th>{t.cols.kind}</th>
                <th>{t.cols.target}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((g) => (
                <tr key={g.id} className={g.archived ? "fn-superseded" : ""} data-testid="goal-row">
                  <td>
                    <b style={{ fontWeight: 500 }}>{g.name}</b>
                  </td>
                  <td>
                    {all.goals.kinds[g.kind]}
                    {g.kind === "spending" ? ` · ${g.scope === "method" && g.method ? all.goals.scopes.method(all.goals.methods[g.method]) : all.goals.scopes.total}` : ""}
                  </td>
                  <td>{g.kind === "spending" ? g.amount === null ? "—" : <Amount value={g.amount} t={fig} whole /> : g.kind === "other" ? g.note : g.targetAmount !== null ? <Amount value={g.targetAmount} t={fig} whole /> : "—"}</td>
                  <td>
                    <div className="ex-row" style={{ gap: 2, justifyContent: "flex-end" }}>
                      {g.kind === "spending" && !g.archived ? <Button variant="ghost" size="sm" iconOnly label={all.goals.monthCap} icon={<Pencil className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setAmountOf(g)} /> : null}
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        label={g.archived ? t.restore : t.archive}
                        icon={g.archived ? <ArchiveRestore className="ex-ic ex-ic--sm" aria-hidden /> : <Archive className="ex-ic ex-ic--sm" aria-hidden />}
                        onClick={() => void run(() => archiveGoalAction(g.id, !g.archived), g.archived ? t.restore : t.archive)}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section id="set:g-sav" title={t.savingsTitle}>
        <span className="ex-subtle" style={{ fontSize: 13 }}>
          {t.savingsText}
        </span>
      </Section>
      {creating ? <GoalDialog commitments={commitments} onClose={() => setCreating(false)} c={c} /> : null}
      {amountOf ? <GoalAmountDialog goal={amountOf} currentMonth={currentMonth} onClose={() => setAmountOf(null)} c={c} /> : null}
    </div>
  );
}

function GoalDialog({ commitments, onClose, c }: { commitments: { id: string; name: string }[]; onClose: () => void; c: CommonTexts }) {
  const all = usePlanningTexts().budgeting;
  const k = all.settings.goals.editor;
  const [kind, setKind] = useState<GoalRow["kind"]>("spending");
  const [f, setF] = useState({ name: "", scope: "total" as "total" | "method", method: "cash" as "cash" | "card" | "bank" | "cibus", amount: "", date: "", commitment: commitments[0]?.id ?? "", note: "" });
  const [tried, setTried] = useState(false);
  const { run, error } = useRun(c);
  const v = agorotOf(f.amount);
  const valid = !!f.name.trim() && (kind === "other" ? !!f.note.trim() : kind === "debt" ? !!f.commitment && v !== null : v !== null && (kind !== "savings" || v > 0));
  return (
    <ConfirmDialog
      isOpen
      onClose={onClose}
      title={k.title}
      confirmLabel={k.create}
      cancelLabel={c.cancel}
      error={error}
      onConfirm={async () => {
        setTried(true);
        if (!valid) return;
        const input =
          kind === "spending"
            ? { kind, name: f.name.trim(), scope: f.scope, method: f.scope === "method" ? f.method : null, amount: v! }
            : kind === "savings"
              ? { kind, name: f.name.trim(), targetAmount: v!, targetDate: f.date || null }
              : kind === "debt"
                ? { kind, name: f.name.trim(), commitmentId: f.commitment, targetAmount: v!, targetDate: f.date || null }
                : { kind, name: f.name.trim(), note: f.note.trim() };
        if (await run(() => createGoalAction(input), k.done)) onClose();
      }}
    >
      <Field label={k.kind}>
        <Segmented value={kind} onChange={setKind} options={(["spending", "savings", "debt", "other"] as const).map((x) => ({ value: x, label: all.goals.kinds[x] }))} aria-label={k.kind} />
      </Field>
      <Field label={k.name} error={tried && !f.name.trim() ? k.invalid : null}>
        <TextInput value={f.name} onChange={(x) => setF({ ...f, name: x })} maxLength={80} />
      </Field>
      {kind === "spending" ? (
        <>
          <Field label={k.scope}>
            <Segmented
              value={f.scope}
              onChange={(x) => setF({ ...f, scope: x })}
              options={[
                { value: "total", label: all.goals.scopes.total },
                { value: "method", label: k.method },
              ]}
              aria-label={k.scope}
            />
          </Field>
          {f.scope === "method" ? (
            <Field label={k.method}>
              <Select value={f.method} onChange={(x) => setF({ ...f, method: x as typeof f.method })} aria-label={k.method} options={(["cash", "card", "bank", "cibus"] as const).map((m) => ({ key: m, label: all.goals.methods[m] }))} />
            </Field>
          ) : null}
        </>
      ) : null}
      {kind === "debt" ? (
        commitments.length ? (
          <Field label={k.commitment}>
            <Select value={f.commitment} onChange={(x) => setF({ ...f, commitment: x })} aria-label={k.commitment} options={commitments.map((x) => ({ key: x.id, label: x.name }))} />
          </Field>
        ) : (
          <Alert severity="warning">{k.noCommitment}</Alert>
        )
      ) : null}
      {kind === "other" ? (
        <Field label={k.note} error={tried && !f.note.trim() ? k.invalid : null}>
          <TextInput value={f.note} onChange={(x) => setF({ ...f, note: x })} maxLength={300} />
        </Field>
      ) : (
        <Field label={kind === "spending" ? k.amount : k.target} error={tried && v === null ? k.invalid : null}>
          <MoneyInput value={f.amount} onChange={(x) => setF({ ...f, amount: x })} label={kind === "spending" ? k.amount : k.target} invalid={tried && v === null} />
        </Field>
      )}
      {kind === "savings" || kind === "debt" ? (
        <Field label={k.date} optional={c.optional}>
          <TextInput type="date" value={f.date} onChange={(x) => setF({ ...f, date: x })} />
        </Field>
      ) : null}
    </ConfirmDialog>
  );
}

function GoalAmountDialog({ goal, currentMonth, onClose, c }: { goal: GoalRow; currentMonth: string; onClose: () => void; c: CommonTexts }) {
  const all = usePlanningTexts().budgeting;
  const [amount, setAmount] = useState(goal.amount === null ? "" : fmtInput(goal.amount));
  const [eff, setEff] = useState<Effective>({ mode: "current" });
  const { run, error } = useRun(c);
  const v = agorotOf(amount);
  return (
    <ConfirmDialog
      isOpen
      onClose={onClose}
      title={goal.name}
      confirmLabel={c.save}
      cancelLabel={c.cancel}
      error={error}
      onConfirm={async () => {
        if (await run(() => setGoalAmountAction(goal.id, { amount: amount.trim() ? v : null, effectiveFrom: eff }), all.settings.goals.editor.done)) onClose();
      }}
    >
      <Field label={all.goals.monthCap}>
        <MoneyInput value={amount} onChange={setAmount} label={all.goals.monthCap} />
      </Field>
      <EffectivePicker value={eff} onChange={setEff} current={currentMonth} />
    </ConfirmDialog>
  );
}
