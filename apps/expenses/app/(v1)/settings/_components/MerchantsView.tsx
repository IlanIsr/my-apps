"use client";

/**
 * Settings › Commerçants et magasins: merchants (brands) with their aliases
 * and real stores; default category; move a store to another merchant; merge
 * merchants or stores with an impact preview. No store is ever invented.
 */

import { Archive, ArchiveRestore, ArrowRightLeft, Merge, Pencil, Plus, X } from "lucide-react";
import { useState } from "react";

import {
  addAliasAction,
  archiveMerchantAction,
  archiveStoreAction,
  createMerchantAction,
  createStoreAction,
  mergeMerchantsAction,
  mergeStoresAction,
  moveStoreAction,
  previewMerchantMergeAction,
  previewStoreChangeAction,
  removeAliasAction,
  updateMerchantAction,
  updateStoreAction,
} from "../../actions";
import { Button, Checkbox, Field, Select, TextInput } from "../../_ui/controls";
import { Alert, Badge, Collapsible, ConfirmDialog, EmptyState, useAction } from "../../_ui/feedback";
import { Amount } from "../../_ui/privacy";
import { type CommonTexts, PageHead } from "./common";

export interface MerchantItem {
  id: string;
  name: string;
  defaultCategoryId: string | null;
  archived: boolean;
  merged: boolean;
  aliases: { id: string; alias: string }[];
  stores: { id: string; name: string; kind: "physical" | "online"; address: string | null; archived: boolean; merged: boolean }[];
}

export interface MerchantsTexts {
  title: string;
  description: string;
  newMerchant: string;
  add: string;
  showArchived: string;
  empty: string;
  emptyHelp: string;
  summary: string;
  defaultCategory: string;
  noCategory: string;
  rename: string;
  aliases: string;
  aliasesHelp: string;
  newAlias: string;
  removeAlias: string;
  stores: string;
  noStores: string;
  newStore: string;
  physical: string;
  online: string;
  storeKind: string;
  address: string;
  moveStore: { title: string; target: string; description: string; confirm: string };
  mergeStore: { title: string; target: string; description: string; confirm: string };
  mergeMerchant: { title: string; target: string; description: string; storesMoved: string; aliasKept: string; confirm: string };
  transactionsMoved: string;
  totalMoved: string;
}

type Dialog =
  | { type: "merge-merchant"; sourceId: string; targetId: string }
  | { type: "move-store"; storeId: string; targetId: string }
  | { type: "merge-store"; storeId: string; targetId: string };

export function MerchantsView({
  items,
  categories,
  t,
  c,
}: {
  items: MerchantItem[];
  categories: { id: string; label: string }[];
  t: MerchantsTexts;
  c: CommonTexts;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const [newMerchant, setNewMerchant] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [renaming, setRenaming] = useState<{ kind: "merchant" | "store"; id: string; name: string; address?: string } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [impact, setImpact] = useState<{ transactions: number; transactionsTotal: number; stores?: number } | null>(null);
  const { pending, error, setError, start } = useAction();

  const run = (fn: () => Promise<{ ok: boolean; error?: string } | { ok: true; data: unknown }>, after?: () => void) =>
    start(async () => {
      setError(null);
      const r = (await fn()) as { ok: boolean; error?: keyof CommonTexts["errors"] };
      if (!r.ok) return setError(c.errors[r.error ?? "unknown"]);
      after?.();
    });

  const active = items.filter((m) => !m.merged && (showArchived || !m.archived));
  const activeMerchants = items.filter((m) => !m.merged && !m.archived);
  const allStores = items.flatMap((m) => m.stores.filter((s) => !s.merged && !s.archived).map((s) => ({ ...s, merchant: m.name, merchantId: m.id })));

  async function loadImpact(d: Dialog) {
    setImpact(null);
    if (d.type === "merge-merchant") {
      if (!d.targetId) return;
      const r = await previewMerchantMergeAction(d.sourceId, d.targetId);
      if (r.ok) setImpact(r.data);
      else setError(c.errors[r.error]);
    } else {
      const r = await previewStoreChangeAction(d.storeId);
      if (r.ok) setImpact(r.data);
      else setError(c.errors[r.error]);
    }
  }
  function openDialog(d: Dialog) {
    setError(null);
    setDialog(d);
    start(() => loadImpact(d));
  }
  function retarget(targetId: string) {
    if (!dialog) return;
    const d = { ...dialog, targetId };
    setDialog(d);
    start(() => loadImpact(d));
  }
  async function confirmDialog() {
    if (!dialog || !impact) return;
    const r =
      dialog.type === "merge-merchant"
        ? await mergeMerchantsAction(dialog.sourceId, dialog.targetId, impact)
        : dialog.type === "move-store"
          ? await moveStoreAction(dialog.storeId, dialog.targetId, impact)
          : await mergeStoresAction(dialog.storeId, dialog.targetId, impact);
    if (!r.ok) return setError(c.errors[r.error]);
    setDialog(null);
  }

  const dialogMerchant = dialog?.type === "merge-merchant" ? items.find((m) => m.id === dialog.sourceId) : null;
  const dialogStore = dialog && dialog.type !== "merge-merchant" ? allStores.find((s) => s.id === dialog.storeId) : null;
  const dialogText = dialog?.type === "merge-merchant" ? t.mergeMerchant : dialog?.type === "move-store" ? t.moveStore : t.mergeStore;
  const targetOptions =
    dialog?.type === "merge-merchant"
      ? activeMerchants.filter((m) => m.id !== dialog.sourceId).map((m) => ({ key: m.id, label: m.name }))
      : dialog?.type === "move-store"
        ? activeMerchants.filter((m) => m.id !== dialogStore?.merchantId).map((m) => ({ key: m.id, label: m.name }))
        : allStores.filter((s) => s.id !== dialogStore?.id).map((s) => ({ key: s.id, label: `${s.merchant} · ${s.name}` }));

  return (
    <div>
      <PageHead title={t.title} description={t.description} kind="reference" t={c} />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="min-w-[220px] flex-1">
          <Field label={t.newMerchant}>
            <TextInput value={newMerchant} onChange={setNewMerchant} maxLength={80} />
          </Field>
        </div>
        <Button
          variant="primary"
          icon={<Plus className="ex-ic ex-ic--sm" />}
          disabled={pending || !newMerchant.trim()}
          onClick={() => run(() => createMerchantAction({ name: newMerchant }), () => setNewMerchant(""))}
        >
          {t.add}
        </Button>
        <Checkbox checked={showArchived} onChange={setShowArchived}>
          {t.showArchived}
        </Checkbox>
      </div>
      {error && !dialog ? <Alert severity="danger">{error}</Alert> : null}
      {active.length === 0 ? (
        <EmptyState icon={<Plus className="ex-ic ex-ic--lg" />} title={t.empty}>
          {t.emptyHelp}
        </EmptyState>
      ) : (
        <div className="ex-stack">
          {active.map((m) => (
            <Collapsible
              key={m.id}
              title={m.name}
              summary={t.summary.replace("{stores}", String(m.stores.filter((s) => !s.merged).length)).replace("{aliases}", String(m.aliases.length))}
              end={m.archived ? <Badge tone="outline">{c.archived}</Badge> : null}
            >
              <div className="ex-stack">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-[200px]">
                    <Field label={t.defaultCategory} optional={c.optional}>
                      <Select
                        aria-label={t.defaultCategory}
                        value={m.defaultCategoryId ?? ""}
                        onChange={(v) => run(() => updateMerchantAction(m.id, { defaultCategoryId: v || null }))}
                        options={[{ key: "", label: t.noCategory }, ...categories.map((x) => ({ key: x.id, label: x.label }))]}
                      />
                    </Field>
                  </div>
                  <Button variant="secondary" size="sm" icon={<Pencil className="ex-ic ex-ic--sm" />} onClick={() => setRenaming({ kind: "merchant", id: m.id, name: m.name })}>
                    {t.rename}
                  </Button>
                  <Button variant="secondary" size="sm" icon={<Merge className="ex-ic ex-ic--sm" />} onClick={() => openDialog({ type: "merge-merchant", sourceId: m.id, targetId: activeMerchants.find((x) => x.id !== m.id)?.id ?? "" })}>
                    {c.merge}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={m.archived ? <ArchiveRestore className="ex-ic ex-ic--sm" /> : <Archive className="ex-ic ex-ic--sm" />}
                    onClick={() => run(() => archiveMerchantAction(m.id, !m.archived))}
                  >
                    {m.archived ? c.unarchive : c.archive}
                  </Button>
                </div>

                <div>
                  <div className="title-sm">{t.aliases}</div>
                  <p className="ex-help">{t.aliasesHelp}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {m.aliases.map((a) => (
                      <span className="ex-chip" key={a.id}>
                        <bdi>{a.alias}</bdi>
                        <Button variant="ghost" size="sm" iconOnly label={t.removeAlias} icon={<X className="ex-ic ex-ic--sm" />} onClick={() => run(() => removeAliasAction(a.id))} />
                      </span>
                    ))}
                    <div className="w-48">
                      <TextInput value={drafts[`a:${m.id}`] ?? ""} onChange={(v) => setDrafts({ ...drafts, [`a:${m.id}`]: v })} placeholder={t.newAlias} aria-label={t.newAlias} maxLength={80} />
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!drafts[`a:${m.id}`]?.trim()}
                      onClick={() => run(() => addAliasAction(m.id, drafts[`a:${m.id}`] ?? ""), () => setDrafts({ ...drafts, [`a:${m.id}`]: "" }))}
                    >
                      {c.add}
                    </Button>
                  </div>
                </div>

                <div>
                  <div className="title-sm">{t.stores}</div>
                  {m.stores.filter((s) => !s.merged && (showArchived || !s.archived)).length === 0 ? <p className="ex-help">{t.noStores}</p> : null}
                  <ul>
                    {m.stores
                      .filter((s) => !s.merged && (showArchived || !s.archived))
                      .map((s) => (
                        <li key={s.id} className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] py-2">
                          <span className={`flex-1 ${s.archived ? "ex-subtle" : ""}`}>
                            {s.name}
                            {s.address ? <span className="ex-subtle body-sm"> · {s.address}</span> : null}
                          </span>
                          <Badge tone="outline">{s.kind === "online" ? t.online : t.physical}</Badge>
                          {s.archived ? <Badge tone="outline">{c.archived}</Badge> : null}
                          <Button variant="ghost" size="sm" iconOnly label={t.rename} icon={<Pencil className="ex-ic ex-ic--sm" />} onClick={() => setRenaming({ kind: "store", id: s.id, name: s.name, address: s.address ?? "" })} />
                          <Button variant="ghost" size="sm" iconOnly label={t.moveStore.title} icon={<ArrowRightLeft className="ex-ic ex-ic--sm" />} onClick={() => openDialog({ type: "move-store", storeId: s.id, targetId: activeMerchants.find((x) => x.id !== m.id)?.id ?? "" })} />
                          <Button variant="ghost" size="sm" iconOnly label={t.mergeStore.title} icon={<Merge className="ex-ic ex-ic--sm" />} onClick={() => openDialog({ type: "merge-store", storeId: s.id, targetId: allStores.find((x) => x.id !== s.id)?.id ?? "" })} />
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            label={s.archived ? c.unarchive : c.archive}
                            icon={s.archived ? <ArchiveRestore className="ex-ic ex-ic--sm" /> : <Archive className="ex-ic ex-ic--sm" />}
                            onClick={() => run(() => archiveStoreAction(s.id, !s.archived))}
                          />
                        </li>
                      ))}
                  </ul>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <div className="w-56">
                      <TextInput value={drafts[`s:${m.id}`] ?? ""} onChange={(v) => setDrafts({ ...drafts, [`s:${m.id}`]: v })} placeholder={t.newStore} aria-label={t.newStore} maxLength={80} />
                    </div>
                    <Select
                      aria-label={t.storeKind}
                      value={drafts[`k:${m.id}`] ?? "physical"}
                      onChange={(v) => setDrafts({ ...drafts, [`k:${m.id}`]: v })}
                      options={[
                        { key: "physical", label: t.physical },
                        { key: "online", label: t.online },
                      ]}
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!drafts[`s:${m.id}`]?.trim()}
                      onClick={() =>
                        run(
                          () => createStoreAction({ merchantId: m.id, name: drafts[`s:${m.id}`] ?? "", kind: (drafts[`k:${m.id}`] as "physical" | "online") ?? "physical" }),
                          () => setDrafts({ ...drafts, [`s:${m.id}`]: "" }),
                        )
                      }
                    >
                      {c.add}
                    </Button>
                  </div>
                </div>
              </div>
            </Collapsible>
          ))}
        </div>
      )}

      <ConfirmDialog
        isOpen={!!renaming}
        onClose={() => setRenaming(null)}
        title={t.rename}
        cancelLabel={c.cancel}
        confirmLabel={c.save}
        confirmDisabled={!renaming?.name.trim()}
        error={dialog ? null : error}
        onConfirm={async () => {
          if (!renaming) return;
          const r =
            renaming.kind === "merchant"
              ? await updateMerchantAction(renaming.id, { name: renaming.name })
              : await updateStoreAction(renaming.id, { name: renaming.name, address: renaming.address?.trim() || null });
          if (!r.ok) return setError(c.errors[r.error]);
          setRenaming(null);
        }}
      >
        {renaming ? (
          <div className="ex-stack">
            <Field label={t.rename}>
              <TextInput value={renaming.name} onChange={(v) => setRenaming({ ...renaming, name: v })} maxLength={80} autoFocus />
            </Field>
            {renaming.kind === "store" ? (
              <Field label={t.address} optional={c.optional}>
                <TextInput value={renaming.address ?? ""} onChange={(v) => setRenaming({ ...renaming, address: v })} maxLength={200} />
              </Field>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={!!dialog}
        onClose={() => setDialog(null)}
        title={dialogText.title}
        cancelLabel={c.cancel}
        confirmLabel={dialogText.confirm}
        danger={dialog?.type !== "move-store"}
        confirmDisabled={!impact || !dialog?.targetId || pending}
        error={error}
        description={(dialogText.description ?? "").replace("{name}", dialogMerchant?.name ?? dialogStore?.name ?? "")}
        impact={
          impact
            ? [
                { label: t.transactionsMoved, to: impact.transactions },
                { label: t.totalMoved, to: <Amount value={impact.transactionsTotal} t={c.figures} /> },
                ...(dialog?.type === "merge-merchant" && impact.stores !== undefined ? [{ label: t.mergeMerchant.storesMoved, to: impact.stores }, { label: t.mergeMerchant.aliasKept, to: dialogMerchant?.name ?? "" }] : []),
              ]
            : []
        }
        onConfirm={confirmDialog}
      >
        {dialog ? (
          <Field label={dialogText.target}>
            <Select aria-label={dialogText.target} value={dialog.targetId} onChange={retarget} options={targetOptions} />
          </Field>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
