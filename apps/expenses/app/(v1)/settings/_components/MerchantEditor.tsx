"use client";

/**
 * Merchant and store editors (design `merchEditor` / `storeEditor`): pages
 * with a save / cancel bar. A rename keeps the old name as an alias (the
 * statements still match). A physical store needs its address; a store is
 * a real branch, never "unknown" (the transaction then names the merchant
 * only).
 */

import { usePrivacy } from "../../_ui/privacy";
import { plural } from "@/domain/format";
import { Info, X } from "lucide-react";
import { useState } from "react";

import { createStoreAction, saveMerchantAction, updateStoreAction } from "../../actions";
import { Button, Checkbox, Field, Segmented, Select, TextInput } from "../../_ui/controls";
import { useAction } from "../../_ui/feedback";
import { useToast } from "../../_ui/Toast";
import { type CommonTexts, SaveBar, useUnsavedGuard } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";
import { useAppRouter } from "../../_ui/navigation";

export interface MerchantEditorTexts {
  newTitle: string;
  editTitle: string;
  name: string;
  namePlaceholder: string;
  nameRequired: string;
  nameTaken: string;
  kind: string;
  category: string;
  categoryHelp: string;
  noCategory: string;
  online: string;
  aliases: string;
  aliasesHelp: string;
  noAliases: string;
  aliasPlaceholder: string;
  removeAlias: string;
  renameNote: string;
  create: string;
  created: string;
  saved: string;
  store: {
    newTitle: string;
    editTitle: string;
    name: string;
    namePlaceholder: string;
    nameHelp: string;
    nameRequired: string;
    fictitious: string;
    nameTaken: string;
    kind: string;
    physical: string;
    online: string;
    address: string;
    site: string;
    addressPlaceholder: string;
    sitePlaceholder: string;
    addressRequired: string;
    create: string;
    created: string;
    saved: string;
  };
}

const FICTITIOUS = /inconnu|non précisé|non precise|unknown|לא ידוע/i;

export function MerchantEditor({
  merchant,
  merchantKinds,
  kindLabels,
  categories,
  t,
  c,
  nav,
  kinds,
}: {
  merchant: { id: string; name: string; kind: string; online: boolean; defaultCategoryId: string | null; aliases: string[]; transactions: number } | null;
  merchantKinds: readonly string[];
  kindLabels: Record<string, string>;
  categories: { id: string; label: string }[];
  t: MerchantEditorTexts;
  c: CommonTexts;
  nav: SettingsNavTexts;
  kinds: Record<ChangeKind, ChangeKindTexts>;
}) {
  const { locale } = usePrivacy();
  const router = useAppRouter();
  const toast = useToast();
  const init = {
    name: merchant?.name ?? "",
    kind: merchant?.kind ?? "supermarket",
    categoryId: merchant?.defaultCategoryId ?? "",
    online: merchant?.online ?? false,
    aliases: merchant?.aliases ?? [],
  };
  const [f, setF] = useState(init);
  const [alias, setAlias] = useState("");
  const [tried, setTried] = useState(false);
  const [err, setErr] = useState<{ name?: string; form?: string }>({});
  const { pending, start } = useAction();
  const dirty = JSON.stringify(f) !== JSON.stringify(init);
  const guard = useUnsavedGuard(dirty && !pending, c);
  const name = f.name.trim();
  const renamed = merchant && name && name !== merchant.name;

  function addAlias() {
    const a = alias.trim().toUpperCase();
    if (!a) return;
    if (!f.aliases.some((x) => x.toUpperCase() === a)) setF({ ...f, aliases: [...f.aliases, a] });
    setAlias("");
  }

  function save() {
    setTried(true);
    if (!name) return setErr({ name: t.nameRequired });
    setErr({});
    start(async () => {
      const r = await saveMerchantAction(merchant?.id ?? null, {
        name,
        kind: f.kind as never,
        online: f.online,
        defaultCategoryId: f.categoryId || null,
        aliases: f.aliases,
      });
      if (!r.ok) {
        return setErr({ form: r.error === "conflict" ? t.nameTaken : c.errors[r.error] });
      }
      toast(merchant ? t.saved : plural(t.created, { name }, locale));
      router.push("/settings/merchants");
    });
  }

  const title = merchant ? plural(t.editTitle, { name: merchant.name }, locale) : t.newTitle;
  return (
    <div>
      <StHead page="merchants" nav={nav} kinds={kinds} record={merchant?.name ?? t.newTitle} title={title} kind="reference" />
      <div className="ex-card">
        <div className="ex-card__body st-grid">
          <Field label={t.name} error={tried ? (err.name ?? null) : null}>
            <TextInput value={f.name} onChange={(v) => setF({ ...f, name: v })} placeholder={t.namePlaceholder} maxLength={80} invalid={tried && !!err.name} autoFocus />
          </Field>
          <Field label={t.kind}>
            <Select aria-label={t.kind} value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={merchantKinds.map((k) => ({ key: k, label: kindLabels[k] ?? k }))} />
          </Field>
          <Field label={t.category} help={t.categoryHelp}>
            <Select
              aria-label={t.category}
              value={f.categoryId}
              onChange={(v) => setF({ ...f, categoryId: v })}
              options={[{ key: "", label: t.noCategory }, ...categories.map((x) => ({ key: x.id, label: x.label }))]}
            />
          </Field>
          <div style={{ alignSelf: "end" }}>
            <Checkbox checked={f.online} onChange={(v) => setF({ ...f, online: v })}>
              {t.online}
            </Checkbox>
          </div>
          <div className="cm-wide">
            <Field label={t.aliases} help={t.aliasesHelp}>
              <div className="ex-row" style={{ gap: 6, flexWrap: "wrap" }}>
                {f.aliases.length ? (
                  f.aliases.map((a) => (
                    <span className="ex-chip ex-chip--active" dir="auto" key={a}>
                      {a}
                      <Button
                        className="ex-chip__x"
                        variant="ghost"
                        size="sm"
                        iconOnly
                        label={plural(t.removeAlias, { alias: a }, locale)}
                        icon={<X className="ex-ic ex-ic--sm" />}
                        onClick={() => setF({ ...f, aliases: f.aliases.filter((x) => x !== a) })}
                      />
                    </span>
                  ))
                ) : (
                  <span className="ex-subtle">{t.noAliases}</span>
                )}
              </div>
              <div className="ex-row" style={{ gap: 6, marginTop: 6 }}>
                <div style={{ maxWidth: 360, flex: 1 }}>
                  <TextInput value={alias} onChange={setAlias} placeholder={t.aliasPlaceholder} maxLength={80} aria-label={t.aliasPlaceholder} />
                </div>
                <Button variant="secondary" size="sm" onClick={addAlias}>
                  {c.add}
                </Button>
              </div>
            </Field>
          </div>
        </div>
      </div>
      {renamed ? (
        <div className="ex-alert ex-alert--info ex-alert--inline" style={{ marginTop: 12 }}>
          <Info className="ex-ic" aria-hidden />
          <div className="ex-alert__body">{plural(t.renameNote, { n: merchant.transactions, name }, locale)}</div>
        </div>
      ) : null}
      {err.form ? (
        <div className="ex-alert ex-alert--danger ex-alert--inline" role="alert" style={{ marginTop: 12 }}>
          <div className="ex-alert__body">{err.form}</div>
        </div>
      ) : null}
      <SaveBar dirty={dirty} c={c} onCancel={() => router.push("/settings/merchants")} onSave={save} disabled={pending} saveLabel={merchant ? c.save : t.create} />
      {guard}
    </div>
  );
}

export function StoreEditor({
  store,
  merchant,
  t,
  c,
  nav,
  kinds,
}: {
  store: { id: string; name: string; kind: "physical" | "online"; address: string | null } | null;
  merchant: { id: string; name: string; online: boolean; storeNames: string[] };
  t: MerchantEditorTexts["store"];
  c: CommonTexts;
  nav: SettingsNavTexts;
  kinds: Record<ChangeKind, ChangeKindTexts>;
}) {
  const { locale } = usePrivacy();
  const router = useAppRouter();
  const toast = useToast();
  const init = { name: store?.name ?? "", kind: store?.kind ?? (merchant.online ? "online" : "physical"), address: store?.address ?? "" } as const;
  const [f, setF] = useState<{ name: string; kind: "physical" | "online"; address: string }>(init);
  const [tried, setTried] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  const { pending, start } = useAction();
  const dirty = JSON.stringify(f) !== JSON.stringify(init);
  const guard = useUnsavedGuard(dirty && !pending, c);
  const name = f.name.trim();
  const nameErr = !name
    ? t.nameRequired
    : FICTITIOUS.test(name)
      ? t.fictitious
      : merchant.storeNames.some((n) => n.toLowerCase() === name.toLowerCase() && n.toLowerCase() !== store?.name.toLowerCase())
        ? t.nameTaken
        : null;
  const addrErr = f.kind === "physical" && !f.address.trim() ? t.addressRequired : null;

  function save() {
    setTried(true);
    setFormErr(null);
    if (nameErr || addrErr) return;
    start(async () => {
      const input = { name, kind: f.kind, address: f.address.trim() || null };
      const r = store ? await updateStoreAction(store.id, input) : await createStoreAction({ merchantId: merchant.id, ...input });
      if (!r.ok) return setFormErr(r.error === "conflict" ? t.nameTaken : c.errors[r.error]);
      toast(store ? t.saved : t.created);
      router.push("/settings/merchants");
    });
  }

  const title = store ? plural(t.editTitle, { name: `${merchant.name} · ${store.name}` }, locale) : plural(t.newTitle, { merchant: merchant.name }, locale);
  return (
    <div>
      <StHead page="merchants" nav={nav} kinds={kinds} record={store ? `${merchant.name} · ${store.name}` : title} title={title} kind="reference" />
      <div className="ex-card">
        <div className="ex-card__body st-grid">
          <Field label={t.name} help={t.nameHelp} error={tried ? nameErr : null}>
            <TextInput value={f.name} onChange={(v) => setF({ ...f, name: v })} placeholder={t.namePlaceholder} maxLength={80} invalid={tried && !!nameErr} autoFocus />
          </Field>
          <Field label={t.kind}>
            <Segmented
              aria-label={t.kind}
              value={f.kind}
              onChange={(v) => setF({ ...f, kind: v })}
              options={[
                { value: "physical", label: t.physical },
                { value: "online", label: t.online },
              ]}
            />
          </Field>
          <div className="cm-wide">
            <Field label={f.kind === "online" ? t.site : t.address} optional={f.kind === "online" ? c.optional : undefined} error={tried ? addrErr : null}>
              <TextInput
                value={f.address}
                onChange={(v) => setF({ ...f, address: v })}
                placeholder={f.kind === "online" ? t.sitePlaceholder : t.addressPlaceholder}
                maxLength={200}
                invalid={tried && !!addrErr}
              />
            </Field>
          </div>
        </div>
      </div>
      {formErr ? (
        <div className="ex-alert ex-alert--danger ex-alert--inline" role="alert" style={{ marginTop: 12 }}>
          <div className="ex-alert__body">{formErr}</div>
        </div>
      ) : null}
      <SaveBar dirty={dirty} c={c} onCancel={() => router.push("/settings/merchants")} onSave={save} disabled={pending} saveLabel={store ? c.save : t.create} />
      {guard}
    </div>
  );
}
