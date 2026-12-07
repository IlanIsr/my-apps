"use client";

/**
 * Settings › Préférences générales (design SPAGES.gen, set-general.js):
 * language, appearance, privacy, entry defaults, register defaults,
 * collapsible sections, keyboard shortcuts, data freshness. Each change is
 * saved at once (configuration: no data changes) with a confirmation toast;
 * « Tout réinitialiser » restores the design defaults after confirmation.
 */

import { plural } from "@/domain/format";
import { ChevronsUpDown, EyeOff, Keyboard, Languages, List, Palette, PencilLine, RotateCcw, Timer } from "lucide-react";
import { useState, useTransition } from "react";

import type { DeepPartial, Preferences } from "@/domain/preferences";

import { resetPreferencesAction, savePreferencesAction } from "../../actions";
import { Button, Chips, Field, Segmented, Select, TextInput, Toggle } from "../../_ui/controls";
import { ConfirmDialog } from "../../_ui/feedback";
import { usePrivacy } from "../../_ui/privacy";
import { Section } from "../../_ui/Section";
import { useToast } from "../../_ui/Toast";
import type { CommonTexts } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";

export interface GeneralTexts {
  sub: string;
  resetAll: string;
  resetDialog: { title: string; body: string; confirm: string };
  saved: string;
  lang: { title: string; label: string; help: string };
  look: {
    title: string;
    theme: string;
    themeHelp: string;
    themes: Record<Preferences["theme"], string>;
    density: string;
    densityHelp: string;
    densities: Record<Preferences["display"]["density"], string>;
    decimals: string;
    decimalsHelp: string;
    decimalModes: Record<Preferences["display"]["decimals"], string>;
  };
  privacy: {
    title: string;
    eyeLevel: string;
    standard: string;
    strict: string;
    standardHelp: string;
    strictHelp: string;
    start: string;
    starts: Record<Preferences["privacy"]["start"], string>;
    startHelp: string;
    summary: string;
  };
  entry: {
    title: string;
    kind: string;
    kinds: Record<Preferences["transactionDefaults"]["kind"], string>;
    payment: string;
    paymentHelp: string;
    cash: string;
    cibus: string;
    category: string;
    noCategory: string;
    date: string;
    today: string;
    account: string;
    accountHelp: string;
    noAccount: string;
  };
  register: {
    title: string;
    group: string;
    groups: Record<Preferences["register"]["group"], string>;
    sort: string;
    sorts: Record<Preferences["register"]["sort"], string>;
    perspective: string;
    perspectives: Record<Preferences["register"]["perspective"], string>;
    perspectiveHelp: string;
  };
  sections: {
    title: string;
    mode: string;
    modes: Record<Preferences["sections"]["mode"], string>;
    remembered: string;
    reset: string;
    resetDone: string;
  };
  keys: {
    title: string;
    enable: string;
    enableHelp: string;
    on: string;
    off: string;
    key: string;
    action: string;
    actions: { quickAdd: string; search: string; privacy: string; goTransactions: string };
    then: string;
  };
  fresh: {
    title: string;
    summary: string;
    balances: string;
    prices: string;
    balWarn: string;
    balWarnHelp: string;
    balOld: string;
    balOldHelp: string;
    priceRecent: string;
    priceRecentHelp: string;
    priceVerify: string;
    priceVerifyHelp: string;
    days: string;
    range: string;
    orderBal: string;
    orderPrice: string;
    note: string;
    resetDone: string;
  };
}

const LANGUAGES = [
  { value: "fr", label: "Français" },
  { value: "en", label: "English" },
  { value: "he", label: "עברית" },
] as const;

type FreshKey = keyof Preferences["freshness"];
const draftOf = (f: Preferences["freshness"]): Record<FreshKey, string> => ({
  balanceAttentionDays: String(f.balanceAttentionDays),
  balanceUnreliableDays: String(f.balanceUnreliableDays),
  priceRecentDays: String(f.priceRecentDays),
  priceVerifyDays: String(f.priceVerifyDays),
});

export function GeneralView({
  initial,
  cards,
  methods,
  accounts,
  categories,
  t,
  c,
  nav,
  kinds,
}: {
  initial: Preferences;
  cards: { id: string; label: string }[];
  methods: { id: string; name: string }[];
  accounts: { id: string; name: string }[];
  categories: { id: string; label: string }[];
  t: GeneralTexts;
  c: CommonTexts;
  nav: SettingsNavTexts;
  kinds: Record<ChangeKind, ChangeKindTexts>;
}) {
  const [p, setP] = useState(initial);
  const [freshDraft, setFreshDraft] = useState(() => draftOf(initial.freshness));
  const [freshErr, setFreshErr] = useState<Partial<Record<FreshKey, string>>>({});
  const [confirmReset, setConfirmReset] = useState(false);
  const [, start] = useTransition();
  const toast = useToast();
  const privacy = usePrivacy();
  const { locale } = privacy;

  /** Saves one change at once; language and theme reload the page, which the server renders. */
  function save(patch: DeepPartial<Preferences>, message = t.saved) {
    const reload = patch.locale !== undefined || patch.theme !== undefined;
    start(async () => {
      const r = await savePreferencesAction(patch);
      if (!r.ok) return toast(c.errors[r.error]);
      setP(r.data);
      if (reload) window.location.reload();
      else toast(message);
    });
  }

  function onFresh(k: FreshKey, raw: string) {
    setFreshDraft({ ...freshDraft, [k]: raw });
    const v = raw.trim();
    const n = Number(v);
    if (!/^\d+$/.test(v) || n < 1 || n > 365) return setFreshErr({ [k]: t.fresh.range });
    const f = { ...p.freshness, [k]: n };
    if (f.balanceAttentionDays >= f.balanceUnreliableDays) {
      return setFreshErr({ [k]: plural(t.fresh.orderBal, { a: f.balanceAttentionDays, b: f.balanceUnreliableDays }, locale) });
    }
    if (f.priceRecentDays >= f.priceVerifyDays) {
      return setFreshErr({ [k]: plural(t.fresh.orderPrice, { a: f.priceRecentDays, b: f.priceVerifyDays }, locale) });
    }
    setFreshErr({});
    save({ freshness: f });
  }

  function reset(keys: (keyof Preferences)[], message: string, reload = false) {
    start(async () => {
      const r = await resetPreferencesAction(keys);
      if (!r.ok) return toast(c.errors[r.error]);
      setP(r.data);
      setFreshDraft(draftOf(r.data.freshness));
      setFreshErr({});
      if (reload) window.location.reload();
      else toast(message);
    });
  }

  const d = p.transactionDefaults;
  const payments = [
    { key: "cash", label: t.entry.cash },
    ...cards.map((x) => ({ key: `card:${x.id}`, label: x.label })),
    { key: "cibus", label: t.entry.cibus },
    ...methods.map((x) => ({ key: `pm:${x.id}`, label: x.name })),
  ];
  const paymentLabel = payments.find((x) => x.key === d.payment)?.label ?? t.entry.cash;
  const remembered = Object.keys(p.sections.collapsed).length;
  const fresh = (k: FreshKey, label: string, help: string) => (
    <Field label={label} error={freshErr[k] ?? null} help={help}>
      <div className="ex-row" style={{ gap: 8 }}>
        <div style={{ width: 90 }}>
          <TextInput value={freshDraft[k]} onChange={(v) => onFresh(k, v)} inputMode="numeric" dir="ltr" invalid={!!freshErr[k]} aria-label={label} />
        </div>
        <span className="ex-subtle">{t.fresh.days}</span>
      </div>
    </Field>
  );

  return (
    <div>
      <StHead
        page="general"
        nav={nav}
        kinds={kinds}
        sub={t.sub}
        actions={
          <Button variant="ghost" size="sm" icon={<RotateCcw className="ex-ic ex-ic--sm" />} onClick={() => setConfirmReset(true)}>
            {t.resetAll}
          </Button>
        }
      />
      <div className="ex-stack" style={{ gap: "var(--space-3)" }}>
        <Section id="set:g-lang" title={t.lang.title} icon={Languages}>
          <Field label={t.lang.label} help={t.lang.help}>
            <Segmented aria-label={t.lang.label} value={p.locale} onChange={(v) => save({ locale: v })} options={[...LANGUAGES]} />
          </Field>
        </Section>

        <Section id="set:g-look" title={t.look.title} icon={Palette} summary={`${t.look.themes[p.theme]} · ${t.look.densities[p.display.density].toLowerCase()}`}>
          <div className="st-grid">
            <Field label={t.look.theme} help={t.look.themeHelp}>
              <Segmented
                aria-label={t.look.theme}
                value={p.theme}
                onChange={(v) => save({ theme: v })}
                options={(["light", "dark", "system"] as const).map((v) => ({ value: v, label: t.look.themes[v] }))}
              />
            </Field>
            <Field label={t.look.density} help={t.look.densityHelp}>
              <Segmented
                aria-label={t.look.density}
                value={p.display.density}
                onChange={(v) => {
                  document.documentElement.dataset.density = v;
                  save({ display: { density: v } });
                }}
                options={(["comfortable", "compact"] as const).map((v) => ({ value: v, label: t.look.densities[v] }))}
              />
            </Field>
            <Field label={t.look.decimals} help={t.look.decimalsHelp}>
              <Segmented
                aria-label={t.look.decimals}
                value={p.display.decimals}
                onChange={(v) => save({ display: { decimals: v } })}
                options={(["auto", "always"] as const).map((v) => ({ value: v, label: t.look.decimalModes[v] }))}
              />
            </Field>
          </div>
        </Section>

        <Section
          id="set:g-priv"
          title={t.privacy.title}
          icon={EyeOff}
          summary={t.privacy.summary
            .replace("{level}", p.privacy.eyeLevel === "strict" ? t.privacy.strict : t.privacy.standard)
            .replace("{start}", t.privacy.starts[p.privacy.start].toLowerCase())}
        >
          <div className="ex-stack">
            <Field label={t.privacy.eyeLevel} help={p.privacy.eyeLevel === "strict" ? t.privacy.strictHelp : t.privacy.standardHelp}>
              <Segmented
                aria-label={t.privacy.eyeLevel}
                value={p.privacy.eyeLevel}
                onChange={(v) => {
                  privacy.setEyeLevel(v);
                  setP({ ...p, privacy: { ...p.privacy, eyeLevel: v } });
                  toast(t.saved);
                }}
                options={[
                  { value: "standard", label: t.privacy.standard },
                  { value: "strict", label: t.privacy.strict },
                ]}
              />
            </Field>
            <Field label={t.privacy.start} help={t.privacy.startHelp}>
              <Segmented
                aria-label={t.privacy.start}
                value={p.privacy.start}
                onChange={(v) => save({ privacy: { start: v } })}
                options={(["last", "hidden", "visible"] as const).map((v) => ({ value: v, label: t.privacy.starts[v] }))}
              />
            </Field>
          </div>
        </Section>

        <Section id="set:g-def" title={t.entry.title} icon={PencilLine} summary={`${paymentLabel} · ${t.entry.kinds[d.kind].toLowerCase()}`}>
          <div className="ex-stack">
            <Field label={t.entry.kind}>
              <Segmented
                aria-label={t.entry.kind}
                value={d.kind}
                onChange={(v) => save({ transactionDefaults: { kind: v } })}
                options={(["expense", "income", "transfer"] as const).map((v) => ({ value: v, label: t.entry.kinds[v] }))}
              />
            </Field>
            <Field label={t.entry.payment} help={t.entry.paymentHelp}>
              <Chips
                aria-label={t.entry.payment}
                value={d.payment}
                onChange={(v) => save({ transactionDefaults: { payment: v } })}
                options={payments.map((x) => ({ value: x.key, label: x.label }))}
              />
            </Field>
            <Field label={t.entry.category}>
              <div style={{ maxWidth: 320 }}>
                <Select
                  aria-label={t.entry.category}
                  value={d.categoryId ?? ""}
                  onChange={(v) => save({ transactionDefaults: { categoryId: v || null } })}
                  options={[{ key: "", label: t.entry.noCategory }, ...categories.map((x) => ({ key: x.id, label: x.label }))]}
                />
              </div>
            </Field>
            <Field label={t.entry.date}>
              <div className="ex-input" style={{ maxWidth: 320, background: "var(--surface-sunken)", display: "flex", alignItems: "center" }}>
                {t.entry.today}
              </div>
            </Field>
            <Field label={t.entry.account} help={t.entry.accountHelp}>
              <div style={{ maxWidth: 320 }}>
                <Select
                  aria-label={t.entry.account}
                  value={d.accountId ?? ""}
                  onChange={(v) => save({ transactionDefaults: { accountId: v || null } })}
                  options={[{ key: "", label: t.entry.noAccount }, ...accounts.map((x) => ({ key: x.id, label: x.name }))]}
                />
              </div>
            </Field>
          </div>
        </Section>

        <Section
          id="set:g-reg"
          title={t.register.title}
          icon={List}
          summary={`${t.register.groups[p.register.group].toLowerCase()} · ${t.register.perspectives[p.register.perspective].toLowerCase()}`}
        >
          <div className="st-grid">
            <Field label={t.register.group}>
              <Select
                aria-label={t.register.group}
                value={p.register.group}
                onChange={(v) => save({ register: { group: v as Preferences["register"]["group"] } })}
                options={(Object.keys(t.register.groups) as Preferences["register"]["group"][]).map((k) => ({ key: k, label: t.register.groups[k] }))}
              />
            </Field>
            <Field label={t.register.sort}>
              <Select
                aria-label={t.register.sort}
                value={p.register.sort}
                onChange={(v) => save({ register: { sort: v as Preferences["register"]["sort"] } })}
                options={(Object.keys(t.register.sorts) as Preferences["register"]["sort"][]).map((k) => ({ key: k, label: t.register.sorts[k] }))}
              />
            </Field>
            <div className="cm-wide">
              <Field label={t.register.perspective} help={t.register.perspectiveHelp}>
                <Segmented
                  aria-label={t.register.perspective}
                  value={p.register.perspective}
                  onChange={(v) => save({ register: { perspective: v } })}
                  options={(["transaction", "settlement"] as const).map((v) => ({ value: v, label: t.register.perspectives[v] }))}
                />
              </Field>
            </div>
          </div>
        </Section>

        <Section id="set:g-coll" title={t.sections.title} icon={ChevronsUpDown} summary={t.sections.modes[p.sections.mode]}>
          <div className="ex-stack">
            <Field label={t.sections.mode}>
              <Segmented
                aria-label={t.sections.mode}
                value={p.sections.mode}
                onChange={(v) => save({ sections: { mode: v } })}
                options={(["remember", "mobile"] as const).map((v) => ({ value: v, label: t.sections.modes[v] }))}
              />
            </Field>
            <div className="ex-row" style={{ gap: 8 }}>
              <span className="ex-subtle" style={{ flex: 1, fontSize: 13 }}>
                {plural(t.sections.remembered, { n: remembered }, locale)}
              </span>
              <Button variant="secondary" size="sm" disabled={remembered === 0} onClick={() => reset(["sections"], t.sections.resetDone)}>
                {t.sections.reset}
              </Button>
            </div>
          </div>
        </Section>

        <Section id="set:g-keys" title={t.keys.title} icon={Keyboard} summary={p.shortcuts.enabled ? t.keys.on : t.keys.off} defaultClosed>
          <div className="ex-stack">
            <Toggle checked={p.shortcuts.enabled} onChange={(v) => save({ shortcuts: { enabled: v } }, v ? t.keys.on : t.keys.off)}>
              <span>
                {t.keys.enable}
                <span className="ex-help" style={{ display: "block" }}>
                  {t.keys.enableHelp}
                </span>
              </span>
            </Toggle>
            <div className="ov-tablewrap">
              <table className="ex-table cm-table">
                <thead>
                  <tr>
                    <th>{t.keys.key}</th>
                    <th>{t.keys.action}</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      [["n"], t.keys.actions.quickAdd],
                      [["/"], t.keys.actions.search],
                      [["h"], t.keys.actions.privacy],
                      [["g", "t"], t.keys.actions.goTransactions],
                    ] as const
                  ).map(([keys, label]) => (
                    <tr key={label}>
                      <td>
                        {keys.map((k, i) => (
                          <span key={k}>
                            {i > 0 ? ` ${t.keys.then} ` : null}
                            <kbd className="st-kbd">{k}</kbd>
                          </span>
                        ))}
                      </td>
                      <td>{label}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </Section>

        <Section
          id="set:g-fresh"
          title={t.fresh.title}
          icon={Timer}
          summary={t.fresh.summary
            .replace("{bw}", String(p.freshness.balanceAttentionDays))
            .replace("{bo}", String(p.freshness.balanceUnreliableDays))
            .replace("{pr}", String(p.freshness.priceRecentDays))
            .replace("{pv}", String(p.freshness.priceVerifyDays))}
        >
          <div className="ex-stack">
            <div className="title-sm">{t.fresh.balances}</div>
            <div className="st-grid">
              {fresh("balanceAttentionDays", t.fresh.balWarn, t.fresh.balWarnHelp)}
              {fresh("balanceUnreliableDays", t.fresh.balOld, t.fresh.balOldHelp)}
            </div>
            <div className="title-sm">{t.fresh.prices}</div>
            <div className="st-grid">
              {fresh("priceRecentDays", t.fresh.priceRecent, t.fresh.priceRecentHelp)}
              {fresh("priceVerifyDays", t.fresh.priceVerify, t.fresh.priceVerifyHelp)}
            </div>
            <div className="ex-row" style={{ gap: 8 }}>
              <span className="ex-help" style={{ flex: 1 }}>
                {t.fresh.note}
              </span>
              <Button variant="ghost" size="sm" onClick={() => reset(["freshness"], t.fresh.resetDone)}>
                {c.defaults}
              </Button>
            </div>
          </div>
        </Section>
      </div>

      <ConfirmDialog
        isOpen={confirmReset}
        onClose={() => setConfirmReset(false)}
        title={t.resetDialog.title}
        description={t.resetDialog.body}
        cancelLabel={c.cancel}
        confirmLabel={t.resetDialog.confirm}
        onConfirm={() => {
          setConfirmReset(false);
          reset(["locale", "theme", "display", "privacy", "transactionDefaults", "register", "sections", "shortcuts", "freshness"], t.saved, true);
        }}
      />
    </div>
  );
}
