"use client";

/**
 * Settings › Automatisation › Opérations récurrentes (design SPAGES.recur):
 * the rules (forecasts only, never transactions), their next occurrence,
 * versions and confirmed transactions; the editor adds a version from an
 * effective date and previews the next occurrences before → after.
 */

import { Archive, ArchiveRestore, CalendarCheck, CalendarCog, CircleCheck, Copy, Link2, Pause, Pencil, Play, Plus, Repeat } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { addDays, compareDates } from "@/domain/dates";
import { type Locale, formatDay } from "@/domain/format";
import { RECURRING_KINDS, type RecurringKind, type RuleVersion, listOccurrences } from "@/domain/occurrences";
import type { Frequency } from "@/domain/recurrence";

import { Button, Field, Segmented, Select, TextInput, Toggle } from "../../_ui/controls";
import { Alert, Badge, ConfirmDialog } from "../../_ui/feedback";
import { Amount, type FigureTexts } from "../../_ui/privacy";
import { usePlanningTexts } from "../../_ui/planning-texts";
import { Section } from "../../_ui/Section";
import { MoneyInput, agorotOf, useRun } from "../../statistics/finances/_components/kit";
import { createRuleAction, duplicateRuleAction, ruleStateAction, updateRuleAction } from "../../transactions/planned/actions";
import { frequencyLabel } from "../../transactions/planned/_components/labels";
import type { CommonTexts } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";
import { useAppRouter } from "../../_ui/navigation";

export interface RulesTexts {
  sub: string;
  toConfirm: string;
  newRule: string;
  four: { title: string; items: { title: string; text: string }[]; foot: string };
  showArchived: string;
  rules: string;
  summary: (active: number, paused: number) => string;
  cols: { name: string; amount: string; frequency: string; next: string; where: string };
  fixed: string;
  variable: string;
  active: string;
  paused: string;
  archived: string;
  ended: string;
  awaiting: string;
  adjusted: string;
  empty: string;
  actions: { edit: string; disable: string; enable: string; duplicate: string; archive: string; restore: string };
  done: { disable: string; enable: string; archive: string; restore: string; duplicate: string };
  copyOf: (name: string) => string;
  kinds: Record<RecurringKind, string>;
  detail: {
    sub: (freq: string, amountKind: string, since: string, until: string | null) => string;
    edit: string;
    next: string;
    nextCount: (n: number) => string;
    noNext: string;
    versions: string;
    from: (date: string) => string;
    confirmed: string;
    confirmedNote: string;
    noConfirmed: string;
    created: string;
    matched: string;
    planned: string;
  };
  editor: {
    newTitle: string;
    editTitle: (name: string) => string;
    name: string;
    namePlaceholder: string;
    kind: string;
    amount: string;
    amountKind: string;
    amountKindHelp: string;
    frequency: string;
    frequencies: Record<Frequency, string>;
    every: string;
    units: Record<"day" | "week" | "month", string>;
    day: string;
    dayHelp: string;
    start: string;
    startLocked: string;
    end: string;
    payment: string;
    category: string;
    none: string;
    merchant: string;
    commitment: string;
    effective: string;
    effectiveHelp: string;
    reason: string;
    reasonPlaceholder: string;
    preview: string;
    previewCols: { date: string; before: string; after: string };
    beforeEffective: string;
    noOccurrence: string;
    complete: string;
    info: string;
    infoEdit: (n: number) => string;
    create: string;
    saveVersion: string;
    created: string;
    saved: string;
    errors: { name: string; amount: string; every: string; day: string; start: string; end: string; effective: string; payment: string; commitment: string; category: string };
  };
}

export interface RuleRow {
  id: string;
  name: string;
  revision: number;
  endDate: string | null;
  disabled: boolean;
  archived: boolean;
  current: RuleVersion;
  versions: (RuleVersion & { reason: string | null; createdAt: string })[];
  next: { date: string; state: string; adjusted: boolean } | null;
  amountLabel: string;
  where: string;
  merchant: string | null;
}

interface Chrome {
  c: CommonTexts;
  nav: SettingsNavTexts;
  kinds: Record<ChangeKind, ChangeKindTexts>;
}

export function RulesView({
  rules,
  showArchived,
  today,
  locale,
  fig,
  c,
  nav,
  kinds,
}: { rules: RuleRow[]; showArchived: boolean; today: string; locale: Locale; fig: FigureTexts } & Chrome) {
  const texts = usePlanningTexts();
  const t = texts.rules;
  const ft = texts.planned.frequency;
  const router = useAppRouter();
  const { run, error } = useRun(c);
  const [dup, setDup] = useState<RuleRow | null>(null);
  const shown = rules.filter((r) => showArchived || !r.archived);
  const day = (d: string) => formatDay(d, locale, { today, year: true });
  return (
    <div>
      <StHead
        page="recurring"
        nav={nav}
        kinds={kinds}
        sub={t.sub}
        actions={
          <>
            <Link href="/transactions/planned" className="ex-btn ex-btn--ghost ex-btn--sm">
              <CalendarCheck className="ex-ic ex-ic--sm" aria-hidden />
              {t.toConfirm}
            </Link>
            <Link href="/settings/recurring/new" className="ex-btn ex-btn--primary ex-btn--sm">
              <Plus className="ex-ic ex-ic--sm" aria-hidden />
              {t.newRule}
            </Link>
          </>
        }
      />
      <div className="ex-card" style={{ marginBottom: 12 }}>
        <div className="ex-card__body">
          <div className="title-sm" style={{ marginBottom: 6 }}>
            {t.four.title}
          </div>
          <div className="st-grid">
            {t.four.items.map((it, i) => {
              const Icon = [Pencil, CalendarCog, CircleCheck, Link2][i]!;
              return (
                <div key={it.title} className="ex-row" style={{ gap: 8, alignItems: "flex-start" }}>
                  <Icon className="ex-ic ex-ic--sm" aria-hidden />
                  <div>
                    <b style={{ fontWeight: 500, fontSize: 13 }}>{it.title}</b>
                    <div className="ex-subtle" style={{ fontSize: 12 }}>
                      {it.text}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="ex-subtle" style={{ fontSize: 12, marginTop: 8 }}>
            {t.four.foot}
          </div>
        </div>
      </div>
      <div className="ex-row" style={{ justifyContent: "flex-end", marginBottom: 10 }}>
        <Toggle checked={showArchived} onChange={(v) => router.replace(v ? "/settings/recurring?archived=1" : "/settings/recurring")}>
          {t.showArchived}
        </Toggle>
      </div>
      {error ? <Alert severity="danger">{error}</Alert> : null}
      <Section id="set:r-list" title={t.rules} icon={Repeat} summary={t.summary(shown.filter((r) => !r.disabled && !r.archived).length, shown.filter((r) => r.disabled && !r.archived).length)} flush>
        {shown.length === 0 ? (
          <div className="ex-subtle" style={{ padding: 16 }}>
            {t.empty}
          </div>
        ) : (
          <div className="ov-tablewrap">
            <table className="ex-table cm-table">
              <thead>
                <tr>
                  <th>{t.cols.name}</th>
                  <th className="ex-num">{t.cols.amount}</th>
                  <th>{t.cols.frequency}</th>
                  <th>{t.cols.next}</th>
                  <th className="v1-desktop-only">{t.cols.where}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} className={r.disabled || r.archived ? "fn-superseded" : ""}>
                    <td>
                      <Link href={`/settings/recurring/${r.id}`} style={{ fontWeight: 500 }}>
                        {r.name}
                      </Link>
                      {r.merchant ? <div className="st-meta">{r.merchant}</div> : null}
                      <div style={{ marginTop: 2 }}>
                        {r.archived ? <Badge tone="outline">{t.archived}</Badge> : r.disabled ? <Badge tone="neutral">{t.paused}</Badge> : <Badge tone="success">{t.active}</Badge>}
                      </div>
                    </td>
                    <td className="ex-num">
                      <Amount value={r.current.amount} t={fig} estimated={!r.current.amountKnown} />
                      <div className="st-meta">{r.current.amountKnown ? t.fixed : t.variable}</div>
                    </td>
                    <td>{frequencyLabel(r.current, ft)}</td>
                    <td>
                      {r.disabled || r.archived ? (
                        "—"
                      ) : r.next ? (
                        <>
                          {day(r.next.date)} {r.next.state === "awaiting" ? <Badge tone="warning">{t.awaiting}</Badge> : null}
                          {r.next.adjusted ? <Badge tone="warning">{t.adjusted}</Badge> : null}
                        </>
                      ) : (
                        <span className="ex-subtle">{t.ended}</span>
                      )}
                    </td>
                    <td className="v1-desktop-only">
                      {r.where}
                      <div className="st-meta">{r.amountLabel}</div>
                    </td>
                    <td>
                      <div className="ex-row" style={{ gap: 2, justifyContent: "flex-end" }}>
                        {r.archived ? (
                          <Button variant="ghost" size="sm" icon={<ArchiveRestore className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => void run(() => ruleStateAction(r.id, "restore"), t.done.restore)}>
                            {t.actions.restore}
                          </Button>
                        ) : (
                          <>
                            <Button variant="ghost" size="sm" iconOnly label={t.actions.edit} icon={<Pencil className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => router.push(`/settings/recurring/${r.id}/edit`)} />
                            <Button
                              variant="ghost"
                              size="sm"
                              iconOnly
                              label={r.disabled ? t.actions.enable : t.actions.disable}
                              icon={r.disabled ? <Play className="ex-ic ex-ic--sm" aria-hidden /> : <Pause className="ex-ic ex-ic--sm" aria-hidden />}
                              onClick={() => void run(() => ruleStateAction(r.id, r.disabled ? "enable" : "disable"), r.disabled ? t.done.enable : t.done.disable)}
                            />
                            <Button variant="ghost" size="sm" iconOnly label={t.actions.duplicate} icon={<Copy className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setDup(r)} />
                            <Button variant="ghost" size="sm" iconOnly label={t.actions.archive} icon={<Archive className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => void run(() => ruleStateAction(r.id, "archive"), t.done.archive)} />
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      {dup ? <DuplicateDialog rule={dup} onClose={() => setDup(null)} t={t} c={c} /> : null}
    </div>
  );
}

function DuplicateDialog({ rule, onClose, t, c }: { rule: RuleRow; onClose: () => void; t: RulesTexts; c: CommonTexts }) {
  const [name, setName] = useState(t.copyOf(rule.name).slice(0, 80));
  const { run, error } = useRun(c);
  return (
    <ConfirmDialog
      isOpen
      onClose={onClose}
      title={t.actions.duplicate}
      confirmLabel={t.actions.duplicate}
      cancelLabel={c.cancel}
      confirmDisabled={!name.trim()}
      error={error}
      onConfirm={async () => {
        if (await run(() => duplicateRuleAction(rule.id, name.trim()), t.done.duplicate)) onClose();
      }}
    >
      <Field label={t.editor.name}>
        <TextInput value={name} onChange={setName} maxLength={80} autoFocus />
      </Field>
    </ConfirmDialog>
  );
}

// ── editor ──────────────────────────────────────────────────────────────────

export interface EditorOptions {
  categories: { id: string; label: string; kind: "expense" | "income" }[];
  merchants: { id: string; name: string }[];
  accounts: { id: string; name: string; type: string }[];
  cards: { id: string; label: string }[];
  methods: { id: string; name: string }[];
  commitments: { id: string; type: "loan" | "debt" | "receivable"; name: string }[];
}

const MONTH_BASED = (f: Frequency, unit: string) => ["m1", "m2", "m3", "y1"].includes(f) || (f === "custom" && unit === "month");
const fmtInput = (agorot: number) => (agorot / 100).toFixed(2).replace(".", ",");

export function RuleEditor({
  rule,
  opts,
  confirmedCount,
  today,
  locale,
  fig,
  c,
  nav,
  kinds,
}: { rule: RuleRow | null; opts: EditorOptions; confirmedCount: number; today: string; locale: Locale; fig: FigureTexts } & Chrome) {
  const t = usePlanningTexts().rules;
  const k = t.editor;
  const router = useAppRouter();
  const cur = rule?.current;
  const payKey = (v: RuleVersion) =>
    v.payment.kind === "card" ? `card:${v.payment.cardId}` : v.payment.kind === "pm" ? `pm:${v.payment.methodId}` : v.payment.kind === "account" ? `account:${v.payment.accountId ?? ""}` : v.payment.kind;
  const [f, setF] = useState({
    name: rule?.name ?? "",
    kind: (cur?.kind ?? "expense") as RecurringKind,
    amount: cur ? fmtInput(cur.amount) : "",
    known: cur?.amountKnown ?? true,
    frequency: (cur?.frequency ?? "m1") as Frequency,
    every: String(cur?.every ?? 1),
    unit: (cur?.unit ?? "month") as "day" | "week" | "month",
    day: String(cur?.day ?? Number((cur?.anchor ?? today).slice(8))),
    start: rule ? rule.versions.reduce((a, v) => (compareDates(v.effectiveDate, a) < 0 ? v.effectiveDate : a), rule.versions[0]!.effectiveDate) : today,
    end: rule?.endDate ?? "",
    pay: cur ? payKey(cur) : `account:${opts.accounts.find((a) => a.type !== "cash" && a.type !== "cibus")?.id ?? ""}`,
    category: cur?.categoryId ?? "",
    merchant: cur?.merchantId ?? "",
    commitment: cur?.commitmentId ?? "",
    effective: rule?.next?.date && compareDates(rule.next.date, today) > 0 ? rule.next.date : today,
    reason: "",
  });
  const [tried, setTried] = useState(false);
  const { run, error, pending } = useRun(c);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const monthBased = MONTH_BASED(f.frequency, f.unit);
  const amount = agorotOf(f.amount);
  const commitmentType = f.kind === "loan_pay" ? "loan" : f.kind === "debt_pay" ? "debt" : f.kind === "recv_pay" ? "receivable" : null;

  const payments = [
    ...opts.accounts.filter((a) => a.type !== "cash" && a.type !== "cibus").map((a) => ({ key: `account:${a.id}`, label: a.name })),
    ...(f.kind === "expense"
      ? [...opts.cards.map((x) => ({ key: `card:${x.id}`, label: x.label })), { key: "cash", label: c.payments.cash }, { key: "cibus", label: c.payments.cibus }, ...opts.methods.map((m) => ({ key: `pm:${m.id}`, label: m.name }))]
      : []),
  ];
  const payment = (): RuleVersion["payment"] | null => {
    const [kind, id] = f.pay.split(":") as [string, string | undefined];
    if (kind === "account") return id ? { kind: "account", accountId: id, cardId: null, methodId: null } : null;
    if (f.kind !== "expense") return null;
    if (kind === "card" && id) return { kind: "card", accountId: null, cardId: id, methodId: null };
    if (kind === "pm" && id) return { kind: "pm", accountId: null, cardId: null, methodId: id };
    if (kind === "cash" || kind === "cibus") return { kind, accountId: null, cardId: null, methodId: null };
    return null;
  };
  const errors = {
    name: !f.name.trim() ? k.errors.name : null,
    amount: amount === null ? k.errors.amount : null,
    every: f.frequency === "custom" && !(Number(f.every) >= 1 && Number(f.every) <= 99 && Number.isInteger(Number(f.every))) ? k.errors.every : null,
    day: monthBased && !(Number(f.day) >= 1 && Number(f.day) <= 31 && Number.isInteger(Number(f.day))) ? k.errors.day : null,
    start: !/^\d{4}-\d{2}-\d{2}$/.test(f.start) ? k.errors.start : null,
    end: f.end && compareDates(f.end, f.start) < 0 ? k.errors.end : null,
    effective: rule && (!f.effective || compareDates(f.effective, f.start) < 0) ? k.errors.effective : null,
    payment: payment() ? null : k.errors.payment,
    commitment: commitmentType && !f.commitment ? k.errors.commitment : null,
    category: !commitmentType && !f.category ? k.errors.category : null,
  };
  const valid = Object.values(errors).every((e) => !e);
  const template = (): Omit<RuleVersion, "effectiveDate"> => ({
    kind: f.kind,
    amount: amount ?? 1,
    amountKnown: f.known,
    frequency: f.frequency,
    every: f.frequency === "custom" ? Number(f.every) : 1,
    unit: f.frequency === "custom" ? f.unit : "month",
    day: monthBased ? Number(f.day) : null,
    anchor: rule ? f.effective : f.start,
    categoryId: commitmentType ? null : f.category || null,
    merchantId: f.merchant || null,
    payment: payment() ?? { kind: "cash", accountId: null, cardId: null, methodId: null },
    commitmentId: commitmentType ? f.commitment || null : null,
  });

  const preview = useMemo(() => {
    if (!valid) return null;
    const from = rule ? f.effective : f.start;
    const versions = [...(rule ? rule.versions.filter((v) => compareDates(v.effectiveDate, from) < 0) : []), { ...template(), effectiveDate: from }];
    const lo = compareDates(today, from) < 0 ? today : from;
    const after = listOccurrences({ id: "x", name: f.name, endDate: f.end || null, disabled: false, archived: false, versions }, [], lo, addDays(lo, 800), today)
      .filter((o) => compareDates(o.dueDate, today) >= 0)
      .slice(0, 6);
    const before = rule ? listOccurrences({ id: "x", name: rule.name, endDate: rule.endDate, disabled: false, archived: false, versions: rule.versions }, [], lo, addDays(lo, 800), today).filter((o) => compareDates(o.dueDate, today) >= 0) : [];
    return { after, before };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f, valid, rule, today]);

  const save = async () => {
    setTried(true);
    if (!valid) return;
    const tpl = template();
    if (!rule) {
      await run(() => createRuleAction({ name: f.name.trim(), endDate: f.end || null, version: tpl }), k.created, (id) => router.push(`/settings/recurring/${id}`));
      return;
    }
    await run(
      () => updateRuleAction(rule.id, rule.revision, { name: f.name.trim(), endDate: f.end || null, version: { effectiveDate: f.effective, reason: f.reason.trim() || null, template: tpl } }),
      k.saved,
      () => router.push(`/settings/recurring/${rule.id}`),
    );
  };
  const err = (key: keyof typeof errors) => (tried ? errors[key] : null);
  const cats = opts.categories.filter((x) => x.kind === (f.kind === "income" ? "income" : "expense"));
  const day = (d: string) => formatDay(d, locale, { today, year: true });

  return (
    <div>
      <StHead page="recurring" nav={nav} kinds={kinds} record={rule?.name ?? k.newTitle} title={rule ? k.editTitle(rule.name) : k.newTitle} />
      <div className="ex-card">
        <div className="ex-card__body st-grid">
          <Field label={k.name} error={err("name")}>
            <TextInput value={f.name} onChange={(v) => set({ name: v })} placeholder={k.namePlaceholder} maxLength={80} invalid={!!err("name")} />
          </Field>
          <Field label={k.kind}>
            <Select
              value={f.kind}
              onChange={(v) => set({ kind: v as RecurringKind, pay: v === "expense" ? f.pay : f.pay.startsWith("account:") ? f.pay : payments[0]?.key ?? "", category: "", commitment: "" })}
              aria-label={k.kind}
              options={RECURRING_KINDS.map((x) => ({ key: x, label: t.kinds[x] }))}
            />
          </Field>
          <Field label={k.amount} error={err("amount")}>
            <MoneyInput value={f.amount} onChange={(v) => set({ amount: v })} label={k.amount} invalid={!!err("amount")} />
          </Field>
          <Field label={k.amountKind} help={k.amountKindHelp}>
            <Segmented
              value={f.known ? "fixed" : "variable"}
              onChange={(v) => set({ known: v === "fixed" })}
              options={[
                { value: "fixed", label: t.fixed },
                { value: "variable", label: t.variable },
              ]}
              aria-label={k.amountKind}
            />
          </Field>
          <Field label={k.frequency}>
            <Select value={f.frequency} onChange={(v) => set({ frequency: v as Frequency })} aria-label={k.frequency} options={(Object.keys(k.frequencies) as Frequency[]).map((x) => ({ key: x, label: k.frequencies[x] }))} />
          </Field>
          {f.frequency === "custom" ? (
            <Field label={k.every} error={err("every")}>
              <div className="ex-row" style={{ gap: 6 }}>
                <div style={{ width: 80 }}>
                  <TextInput value={f.every} onChange={(v) => set({ every: v })} inputMode="numeric" aria-label={k.every} invalid={!!err("every")} />
                </div>
                <Select value={f.unit} onChange={(v) => set({ unit: v as "day" | "week" | "month" })} aria-label={k.every} options={(["day", "week", "month"] as const).map((u) => ({ key: u, label: k.units[u] }))} />
              </div>
            </Field>
          ) : null}
          {monthBased ? (
            <Field label={k.day} help={k.dayHelp} error={err("day")}>
              <div style={{ width: 90 }}>
                <TextInput value={f.day} onChange={(v) => set({ day: v })} inputMode="numeric" invalid={!!err("day")} />
              </div>
            </Field>
          ) : null}
          <Field label={k.start} help={rule ? k.startLocked : undefined} error={err("start")}>
            {rule ? <div className="ex-input" style={{ display: "flex", alignItems: "center", opacity: 0.7 }}>{day(f.start)}</div> : <TextInput type="date" value={f.start} onChange={(v) => set({ start: v })} invalid={!!err("start")} />}
          </Field>
          <Field label={k.end} optional={c.optional} error={err("end")}>
            <TextInput type="date" value={f.end} onChange={(v) => set({ end: v })} invalid={!!err("end")} />
          </Field>
          <Field label={k.payment} error={err("payment")}>
            <Select value={f.pay} onChange={(v) => set({ pay: v })} aria-label={k.payment} options={payments} />
          </Field>
          {commitmentType ? (
            <Field label={k.commitment} error={err("commitment")}>
              <Select
                value={f.commitment}
                onChange={(v) => set({ commitment: v })}
                aria-label={k.commitment}
                options={[{ key: "", label: k.none }, ...opts.commitments.filter((x) => x.type === commitmentType).map((x) => ({ key: x.id, label: x.name }))]}
              />
            </Field>
          ) : (
            <Field label={k.category} error={err("category")}>
              <Select value={f.category} onChange={(v) => set({ category: v })} aria-label={k.category} options={[{ key: "", label: k.none }, ...cats.map((x) => ({ key: x.id, label: x.label }))]} />
            </Field>
          )}
          <Field label={k.merchant} optional={c.optional}>
            <Select value={f.merchant} onChange={(v) => set({ merchant: v })} aria-label={k.merchant} options={[{ key: "", label: k.none }, ...opts.merchants.map((m) => ({ key: m.id, label: m.name }))]} />
          </Field>
          {rule ? (
            <div className="cm-wide st-grid" style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <Field label={k.effective} help={k.effectiveHelp} error={err("effective")}>
                <TextInput type="date" value={f.effective} onChange={(v) => set({ effective: v })} invalid={!!err("effective")} />
              </Field>
              <Field label={k.reason} optional={c.optional}>
                <TextInput value={f.reason} onChange={(v) => set({ reason: v })} placeholder={k.reasonPlaceholder} maxLength={300} />
              </Field>
            </div>
          ) : null}
        </div>
      </div>
      <div className="title-sm" style={{ margin: "14px 0 6px" }}>
        {k.preview}
      </div>
      {preview ? (
        preview.after.length === 0 ? (
          <div className="ex-card">
            <div className="ex-card__body ex-subtle">{k.noOccurrence}</div>
          </div>
        ) : (
          <div className="ov-tablewrap">
            <table className="ex-table cm-table" data-testid="rule-preview">
              <thead>
                <tr>
                  <th>{k.previewCols.date}</th>
                  {rule ? <th className="ex-num">{k.previewCols.before}</th> : null}
                  <th className="ex-num">{k.previewCols.after}</th>
                </tr>
              </thead>
              <tbody>
                {preview.after.map((o, i) => (
                  <tr key={o.dueDate}>
                    <td>{day(o.dueDate)}</td>
                    {rule ? (
                      <td className="ex-num">
                        {preview.before[i] ? (
                          <>
                            <Amount value={preview.before[i]!.amount} t={fig} />
                            {preview.before[i]!.dueDate !== o.dueDate ? <span className="ex-subtle"> ({day(preview.before[i]!.dueDate)})</span> : null}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                    ) : null}
                    <td className="ex-num">
                      <b>
                        <Amount value={o.amount} t={fig} estimated={!o.amountKnown} />
                      </b>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <div className="ex-card">
          <div className="ex-card__body ex-subtle">{k.complete}</div>
        </div>
      )}
      <div style={{ marginTop: 10 }}>
        <Alert severity="info">{rule ? k.infoEdit(confirmedCount) : k.info}</Alert>
      </div>
      {error ? <Alert severity="danger">{error}</Alert> : null}
      <div className="st-foot">
        <span style={{ flex: 1 }} />
        <Button variant="ghost" onClick={() => router.back()}>
          {c.cancel}
        </Button>
        <Button variant="primary" onClick={() => void save()} disabled={pending}>
          {rule ? k.saveVersion : k.create}
        </Button>
      </div>
    </div>
  );
}
