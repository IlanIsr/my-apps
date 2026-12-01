"use client";

/**
 * Settings › Général: language, display, privacy, default values, register
 * defaults, collapsible sections, shortcuts, data freshness thresholds.
 * One form with a sticky save / cancel bar and an unsaved-change warning.
 */

import { useEffect, useMemo, useState } from "react";

import { DEFAULT_PREFERENCES, type Preferences } from "@/domain/preferences";

import { savePreferencesAction } from "../../actions";
import { Button, Checkbox, Field, Segmented, Select, TextInput, Toggle } from "../../_ui/controls";
import { Alert, useAction } from "../../_ui/feedback";
import { type CommonTexts, PageHead } from "./common";

export interface GeneralTexts {
  title: string;
  description: string;
  language: { title: string; label: string };
  display: {
    title: string;
    theme: string;
    system: string;
    light: string;
    dark: string;
    density: string;
    comfortable: string;
    compact: string;
    showDecimals: string;
  };
  resetSection: string;
  resetAll: string;
  privacy: { title: string; level: string; visible: string; standard: string; strict: string; hideAtLaunch: string; note: string };
  defaults: {
    title: string;
    kind: string;
    category: string;
    method: string;
    account: string;
    card: string;
    none: string;
    kinds: Record<Preferences["transactionDefaults"]["kind"], string>;
    methods: Record<Preferences["transactionDefaults"]["method"], string>;
  };
  register: {
    title: string;
    sort: string;
    group: string;
    showIncoming: string;
    showNonBudgetary: string;
    perspective: string;
    transactionDate: string;
    settlementDate: string;
    sorts: Record<Preferences["register"]["sort"], string>;
    groups: Record<Preferences["register"]["group"], string>;
  };
  sections: { title: string; collapseAllOnMobile: string };
  shortcuts: { title: string; enabled: string; quickAdd: string; privacy: string; help: string };
  freshness: {
    title: string;
    help: string;
    balanceAttention: string;
    balanceUnreliable: string;
    priceRecent: string;
    priceVerify: string;
    days: string;
    order: string;
    reset: string;
  };
}

const LANGUAGES = [
  { value: "fr", label: "Français" },
  { value: "en", label: "English" },
  { value: "he", label: "עברית" },
] as const;

export function GeneralView({
  initial,
  accounts,
  cards,
  categories,
  t,
  c,
}: {
  initial: Preferences;
  accounts: { id: string; name: string }[];
  cards: { id: string; name: string }[];
  categories: { id: string; label: string }[];
  t: GeneralTexts;
  c: CommonTexts;
}) {
  const [p, setP] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const { pending, error, setError, start } = useAction();
  const dirty = useMemo(() => JSON.stringify(p) !== JSON.stringify(saved), [p, saved]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const f = p.freshness;
  const freshnessError =
    f.balanceAttentionDays >= f.balanceUnreliableDays || f.priceRecentDays >= f.priceVerifyDays ? t.freshness.order : null;

  const set = <K extends keyof Preferences>(k: K, v: Preferences[K]) => setP((cur) => ({ ...cur, [k]: v }));
  const reset = (...keys: (keyof Preferences)[]) =>
    setP((cur) => ({ ...cur, ...Object.fromEntries(keys.map((k) => [k, DEFAULT_PREFERENCES[k]])) }));
  const resetLink = (keys: (keyof Preferences)[]) => (
    <Button variant="link" onClick={() => reset(...keys)}>
      {t.resetSection}
    </Button>
  );
  const days = (v: string) => Math.max(1, Math.min(3650, Number.parseInt(v || "0", 10) || 0));

  function save() {
    setError(null);
    start(async () => {
      const r = await savePreferencesAction(p);
      if (!r.ok) return setError(c.errors[r.error]);
      const reload = r.data.locale !== saved.locale || r.data.theme !== saved.theme;
      setSaved(r.data);
      setP(r.data);
      if (reload) window.location.reload();
    });
  }

  return (
    <div>
      <PageHead title={t.title} description={t.description} kind="configuration" t={c} />
      <div className="ex-stack" style={{ gap: "var(--space-5)" }}>
        <section className="ex-card">
          <div className="ex-card__head">
            <h2 className="ex-card__title">{t.language.title}</h2>
          </div>
          <div className="ex-card__body">
            <Segmented aria-label={t.language.label} value={p.locale} onChange={(v) => set("locale", v)} options={[...LANGUAGES]} />
          </div>
        </section>

        <section className="ex-card">
          <div className="ex-card__head">
            <h2 className="ex-card__title">{t.display.title}</h2>
          </div>
          <div className="ex-card__body ex-stack">
            <Field label={t.display.theme}>
              <Segmented
                aria-label={t.display.theme}
                value={p.theme}
                onChange={(v) => set("theme", v)}
                options={[
                  { value: "system", label: t.display.system },
                  { value: "light", label: t.display.light },
                  { value: "dark", label: t.display.dark },
                ]}
              />
            </Field>
            <Field label={t.display.density}>
              <Segmented
                aria-label={t.display.density}
                value={p.display.density}
                onChange={(v) => set("display", { ...p.display, density: v })}
                options={[
                  { value: "comfortable", label: t.display.comfortable },
                  { value: "compact", label: t.display.compact },
                ]}
              />
            </Field>
            <Toggle checked={p.display.showDecimals} onChange={(v) => set("display", { ...p.display, showDecimals: v })}>
              {t.display.showDecimals}
            </Toggle>
            <div>
              {resetLink(["theme", "display"])}
            </div>
          </div>
        </section>

        <section className="ex-card">
          <div className="ex-card__head">
            <h2 className="ex-card__title">{t.privacy.title}</h2>
          </div>
          <div className="ex-card__body ex-stack">
            <Field label={t.privacy.level}>
              <Select
                aria-label={t.privacy.level}
                value={p.privacy.level}
                onChange={(v) => set("privacy", { ...p.privacy, level: v as Preferences["privacy"]["level"] })}
                options={[
                  { key: "visible", label: t.privacy.visible },
                  { key: "standard", label: t.privacy.standard },
                  { key: "strict", label: t.privacy.strict },
                ]}
              />
            </Field>
            <Toggle checked={p.privacy.hideAtLaunch} onChange={(v) => set("privacy", { ...p.privacy, hideAtLaunch: v })}>
              {t.privacy.hideAtLaunch}
            </Toggle>
            <Alert severity="info">{t.privacy.note}</Alert>
            <div>
              {resetLink(["privacy"])}
            </div>
          </div>
        </section>

        <section className="ex-card">
          <div className="ex-card__head">
            <h2 className="ex-card__title">{t.defaults.title}</h2>
          </div>
          <div className="ex-card__body grid gap-3 sm:grid-cols-3">
            <Field label={t.defaults.kind}>
              <Select
                aria-label={t.defaults.kind}
                value={p.transactionDefaults.kind}
                onChange={(v) => set("transactionDefaults", { ...p.transactionDefaults, kind: v as Preferences["transactionDefaults"]["kind"] })}
                options={(Object.keys(t.defaults.kinds) as (keyof typeof t.defaults.kinds)[]).map((k) => ({ key: k, label: t.defaults.kinds[k] }))}
              />
            </Field>
            <Field label={t.defaults.category} optional={c.optional}>
              <Select
                aria-label={t.defaults.category}
                value={p.transactionDefaults.categoryId ?? ""}
                onChange={(v) => set("transactionDefaults", { ...p.transactionDefaults, categoryId: v || null })}
                options={[{ key: "", label: t.defaults.none }, ...categories.map((x) => ({ key: x.id, label: x.label }))]}
              />
            </Field>
            <Field label={t.defaults.method}>
              <Select
                aria-label={t.defaults.method}
                value={p.transactionDefaults.method}
                onChange={(v) => set("transactionDefaults", { ...p.transactionDefaults, method: v as Preferences["transactionDefaults"]["method"] })}
                options={(Object.keys(t.defaults.methods) as (keyof typeof t.defaults.methods)[]).map((k) => ({ key: k, label: t.defaults.methods[k] }))}
              />
            </Field>
            <Field label={t.defaults.account} optional={c.optional}>
              <Select
                aria-label={t.defaults.account}
                value={p.transactionDefaults.accountId ?? ""}
                onChange={(v) => set("transactionDefaults", { ...p.transactionDefaults, accountId: v || null })}
                options={[{ key: "", label: t.defaults.none }, ...accounts.map((a) => ({ key: a.id, label: a.name }))]}
              />
            </Field>
            <Field label={t.defaults.card} optional={c.optional}>
              <Select
                aria-label={t.defaults.card}
                value={p.transactionDefaults.cardId ?? ""}
                onChange={(v) => set("transactionDefaults", { ...p.transactionDefaults, cardId: v || null })}
                options={[{ key: "", label: t.defaults.none }, ...cards.map((x) => ({ key: x.id, label: x.name }))]}
              />
            </Field>
            <div className="sm:col-span-3">
              {resetLink(["transactionDefaults"])}
            </div>
          </div>
        </section>

        <section className="ex-card">
          <div className="ex-card__head">
            <h2 className="ex-card__title">{t.register.title}</h2>
          </div>
          <div className="ex-card__body ex-stack">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t.register.sort}>
                <Select
                  aria-label={t.register.sort}
                  value={p.register.sort}
                  onChange={(v) => set("register", { ...p.register, sort: v as Preferences["register"]["sort"] })}
                  options={(Object.keys(t.register.sorts) as (keyof typeof t.register.sorts)[]).map((k) => ({ key: k, label: t.register.sorts[k] }))}
                />
              </Field>
              <Field label={t.register.group}>
                <Select
                  aria-label={t.register.group}
                  value={p.register.group}
                  onChange={(v) => set("register", { ...p.register, group: v as Preferences["register"]["group"] })}
                  options={(Object.keys(t.register.groups) as (keyof typeof t.register.groups)[]).map((k) => ({ key: k, label: t.register.groups[k] }))}
                />
              </Field>
            </div>
            <Checkbox checked={p.register.showIncoming} onChange={(v) => set("register", { ...p.register, showIncoming: v })}>
              {t.register.showIncoming}
            </Checkbox>
            <Checkbox checked={p.register.showNonBudgetary} onChange={(v) => set("register", { ...p.register, showNonBudgetary: v })}>
              {t.register.showNonBudgetary}
            </Checkbox>
            <Field label={t.register.perspective}>
              <Segmented
                aria-label={t.register.perspective}
                value={p.register.perspective}
                onChange={(v) => set("register", { ...p.register, perspective: v })}
                options={[
                  { value: "transaction", label: t.register.transactionDate },
                  { value: "settlement", label: t.register.settlementDate },
                ]}
              />
            </Field>
            <div>
              {resetLink(["register"])}
            </div>
          </div>
        </section>

        <section className="ex-card">
          <div className="ex-card__head">
            <h2 className="ex-card__title">{t.sections.title}</h2>
          </div>
          <div className="ex-card__body ex-stack">
            <Toggle checked={p.sections.collapseAllOnMobile} onChange={(v) => set("sections", { ...p.sections, collapseAllOnMobile: v })}>
              {t.sections.collapseAllOnMobile}
            </Toggle>
            <div>
              {resetLink(["sections"])}
            </div>
          </div>
        </section>

        <section className="ex-card">
          <div className="ex-card__head">
            <h2 className="ex-card__title">{t.shortcuts.title}</h2>
          </div>
          <div className="ex-card__body ex-stack">
            <Toggle checked={p.shortcuts.enabled} onChange={(v) => set("shortcuts", { ...p.shortcuts, enabled: v })}>
              {t.shortcuts.enabled}
            </Toggle>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t.shortcuts.quickAdd}>
                <TextInput
                  value={p.shortcuts.quickAdd}
                  maxLength={1}
                  dir="ltr"
                  onChange={(v) => set("shortcuts", { ...p.shortcuts, quickAdd: v.toLowerCase().replace(/[^a-z]/g, "") || p.shortcuts.quickAdd })}
                />
              </Field>
              <Field label={t.shortcuts.privacy}>
                <TextInput
                  value={p.shortcuts.privacy}
                  maxLength={1}
                  dir="ltr"
                  onChange={(v) => set("shortcuts", { ...p.shortcuts, privacy: v.toLowerCase().replace(/[^a-z]/g, "") || p.shortcuts.privacy })}
                />
              </Field>
            </div>
            <p className="ex-help">{t.shortcuts.help}</p>
            <div>
              {resetLink(["shortcuts"])}
            </div>
          </div>
        </section>

        <section className="ex-card">
          <div className="ex-card__head">
            <h2 className="ex-card__title">{t.freshness.title}</h2>
          </div>
          <div className="ex-card__body ex-stack">
            <p className="ex-help">{t.freshness.help}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {(
                [
                  ["balanceAttentionDays", t.freshness.balanceAttention],
                  ["balanceUnreliableDays", t.freshness.balanceUnreliable],
                  ["priceRecentDays", t.freshness.priceRecent],
                  ["priceVerifyDays", t.freshness.priceVerify],
                ] as const
              ).map(([k, label]) => (
                <Field key={k} label={`${label} (${t.freshness.days})`}>
                  <TextInput value={String(f[k])} inputMode="numeric" dir="ltr" onChange={(v) => set("freshness", { ...f, [k]: days(v) })} invalid={!!freshnessError} />
                </Field>
              ))}
            </div>
            {freshnessError ? <span className="ex-error" role="alert">{freshnessError}</span> : null}
            <div>
              {resetLink(["freshness"])}
            </div>
          </div>
        </section>
      </div>

      <div className="sticky bottom-0 z-10 mt-6 flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--surface)] p-3 max-[719px]:bottom-[calc(var(--fab)+var(--space-2))]">
        {error ? <span className="ex-error me-auto" role="alert">{error}</span> : dirty ? <span className="ex-muted body-sm me-auto">{c.unsaved}</span> : null}
        <Button variant="link" onClick={() => setP({ ...DEFAULT_PREFERENCES, locale: p.locale })} disabled={pending}>
          {t.resetAll}
        </Button>
        <Button variant="ghost" onClick={() => setP(saved)} disabled={!dirty || pending}>
          {c.cancel}
        </Button>
        <Button variant="primary" onClick={save} disabled={!dirty || pending || !!freshnessError}>
          {c.save}
        </Button>
      </div>
    </div>
  );
}
