"use client";

/**
 * Settings › Courses et prix (design `set-shop`, spec §18.2 / §19.1): how the
 * shopping list compares stores, and the price freshness thresholds. A
 * calculation setting: plans are recomputed, no observed price changes.
 */

import { useState } from "react";

import { parseShekels, toShekelsString } from "@/domain/money";

import { useCommerceTexts } from "../../_ui/commerce-texts";
import { Button, Checkbox, Field, Segmented, Select, TextInput, Toggle } from "../../_ui/controls";
import { Alert } from "../../_ui/feedback";
import { Section } from "../../_ui/Section";
import { saveShoppingSettingsAction } from "../../commerce/actions";
import { useRun } from "../../statistics/finances/_components/kit";
import type { CommonTexts } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";

interface Config {
  mode: "single" | "balanced" | "lowest";
  maxStores: number;
  favorites: string[];
  excluded: string[];
  minSaving: number;
  maxAgeDays: number;
  ref: "regular" | "latest" | "avg";
  usePromos: boolean;
}

export function ShoppingSettingsView({
  config,
  freshness,
  stores,
  c,
  nav,
  kinds,
}: {
  config: Config;
  freshness: { priceRecentDays: number; priceVerifyDays: number };
  stores: { id: string; label: string }[];
  c: CommonTexts;
  nav: SettingsNavTexts;
  kinds: Record<ChangeKind, ChangeKindTexts>;
}) {
  const all = useCommerceTexts();
  const t = all.settings;
  const { run, pending, error } = useRun(c);
  const [cfg, setCfg] = useState(config);
  const [minSaving, setMinSaving] = useState(toShekelsString(config.minSaving));
  const [recent, setRecent] = useState(String(freshness.priceRecentDays));
  const [verify, setVerify] = useState(String(freshness.priceVerifyDays));
  const saving = parseShekels(minSaving);
  const r = Number(recent);
  const v = Number(verify);
  const daysOk = Number.isInteger(r) && Number.isInteger(v) && r >= 1 && v > r && v <= 365;
  const maxAgeOk = Number.isInteger(cfg.maxAgeDays) && cfg.maxAgeDays >= 1 && cfg.maxAgeDays <= 365;
  const valid = saving !== null && daysOk && maxAgeOk;
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));
  return (
    <div>
      <StHead page="shopping" nav={nav} kinds={kinds} sub={t.sub} />
      <Section id="set:shop-calc" title={t.title}>
        <div className="st-grid">
          <Field label={t.mode}>
            <Segmented aria-label={t.mode} value={cfg.mode} onChange={(m) => setCfg({ ...cfg, mode: m })} options={(["single", "balanced", "lowest"] as const).map((k) => ({ value: k, label: all.shopping.modes[k] }))} />
          </Field>
          <Field label={t.maxStores} help={t.maxStoresHelp}>
            <Select aria-label={t.maxStores} value={String(cfg.maxStores)} onChange={(x) => setCfg({ ...cfg, maxStores: Number(x) })} options={[1, 2, 3, 4, 5].map((n) => ({ key: String(n), label: String(n) }))} />
          </Field>
          <Field label={t.minSaving} help={t.minSavingHelp} error={saving === null ? c.errors.invalid : null}>
            <TextInput value={minSaving} onChange={setMinSaving} inputMode="decimal" invalid={saving === null} />
          </Field>
          <Field label={t.maxAge} help={t.maxAgeHelp} error={maxAgeOk ? null : c.errors.invalid}>
            <TextInput value={String(cfg.maxAgeDays)} onChange={(x) => setCfg({ ...cfg, maxAgeDays: Number(x.replace(/\D/g, "")) || 0 })} inputMode="numeric" invalid={!maxAgeOk} />
          </Field>
          <Field label={t.ref} help={t.refHelp}>
            <Select aria-label={t.ref} value={cfg.ref} onChange={(x) => setCfg({ ...cfg, ref: x as Config["ref"] })} options={(["regular", "latest", "avg"] as const).map((k) => ({ key: k, label: t.refs[k] }))} />
          </Field>
          <Field label={t.promos} help={t.promosHelp}>
            <Toggle checked={cfg.usePromos} onChange={(x) => setCfg({ ...cfg, usePromos: x })}>
              {t.promos}
            </Toggle>
          </Field>
        </div>
      </Section>
      <Section id="set:shop-stores" title={`${t.favorites} · ${t.excluded}`}>
        {stores.length === 0 ? (
          <p className="ex-subtle">{t.noStores}</p>
        ) : (
          <table className="ex-table">
            <thead>
              <tr>
                <th />
                <th>{t.favorites}</th>
                <th>{t.excluded}</th>
              </tr>
            </thead>
            <tbody>
              {stores.map((s) => (
                <tr key={s.id}>
                  <td>{s.label}</td>
                  <td>
                    <Checkbox checked={cfg.favorites.includes(s.id)} onChange={(on) => setCfg({ ...cfg, favorites: toggle(cfg.favorites, s.id, on), excluded: on ? cfg.excluded.filter((x) => x !== s.id) : cfg.excluded })}>
                      <span className="sr-only">{t.favorites}</span>
                    </Checkbox>
                  </td>
                  <td>
                    <Checkbox checked={cfg.excluded.includes(s.id)} onChange={(on) => setCfg({ ...cfg, excluded: toggle(cfg.excluded, s.id, on), favorites: on ? cfg.favorites.filter((x) => x !== s.id) : cfg.favorites })}>
                      <span className="sr-only">{t.excluded}</span>
                    </Checkbox>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <span className="ex-help">
          {t.favoritesHelp} {t.excludedHelp}
        </span>
      </Section>
      <Section id="set:shop-fresh" title={t.freshness}>
        <div className="st-grid">
          <Field label={t.recentDays} error={daysOk ? null : c.errors.invalid}>
            <TextInput value={recent} onChange={setRecent} inputMode="numeric" invalid={!daysOk} />
          </Field>
          <Field label={t.verifyDays} help={t.freshnessHelp}>
            <TextInput value={verify} onChange={setVerify} inputMode="numeric" invalid={!daysOk} />
          </Field>
        </div>
      </Section>
      {error ? <Alert severity="danger">{error}</Alert> : null}
      <div className="ex-row" style={{ gap: 10, alignItems: "center", marginTop: 12 }}>
        <span className="ex-subtle" style={{ flex: 1, fontSize: 12 }}>
          {t.calcNote}
        </span>
        <Button
          variant="primary"
          disabled={!valid || pending}
          onClick={() =>
            void run(
              () => saveShoppingSettingsAction({ shopping: { ...cfg, minSaving: saving! }, freshness: { priceRecentDays: r, priceVerifyDays: v } }),
              t.saved,
            )
          }
        >
          {c.save}
        </Button>
      </div>
    </div>
  );
}
