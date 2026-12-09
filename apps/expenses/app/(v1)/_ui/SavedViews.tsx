"use client";

/**
 * Saved views of a list (P7-04: one reusable component for the product
 * catalogue and the receipts list, SET-15): open a view (its filters apply
 * at once), save the current filters under a name, manage them in
 * Settings › Vues. The configuration is validated by the server per list.
 */

import { Bookmark } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";

import { SimpleModal } from "@repo/ui/modal";
import { ModalActions } from "@repo/ui/modal-actions";

import { createListViewAction } from "../commerce/actions";
import { Button, Field, Select, TextInput } from "./controls";
import { Alert } from "./feedback";
import { useShellTexts } from "./Shell";
import { useToast } from "./Toast";
import { useAppRouter } from "./navigation";

export interface SavedViewsTexts {
  views: string;
  open: string;
  save: string;
  name: string;
  saved: string;
  manage: string;
  conflict: string;
  cancel: string;
}

export function SavedViews<C extends object>({ scope, views, current, onApply, t }: { scope: "products" | "receipts"; views: { id: string; name: string; config: C }[]; current: C; onApply: (config: C) => void; t: SavedViewsTexts }) {
  const router = useAppRouter();
  const toast = useToast();
  const shell = useShellTexts();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      setError(null);
      const r = await createListViewAction(scope, name, current);
      if (!r.ok) return setError(r.error === "conflict" ? t.conflict : (shell?.error.body ?? r.error));
      toast(t.saved);
      setOpen(false);
      setName("");
      router.refresh();
    });
  return (
    // (wraps inside a toolbar on a phone; the select keeps a readable width — geometry audit)
    <div className="ex-row ex-savedviews" style={{ gap: 6, alignItems: "center", flexWrap: "wrap", minWidth: 0 }} data-testid={`saved-views-${scope}`}>
      {views.length ? (
        <Select className="ex-savedviews__select" aria-label={t.open} size="sm" value="" placeholder={t.views} onChange={(id) => { const v = views.find((x) => x.id === id); if (v) onApply(v.config); }} options={views.map((v) => ({ key: v.id, label: v.name }))} />
      ) : null}
      <Button variant="ghost" size="sm" icon={<Bookmark className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setOpen(true)}>
        {t.save}
      </Button>
      {views.length ? (
        <Link href="/settings/views" className="ex-btn ex-btn--link ex-btn--sm">
          {t.manage}
        </Link>
      ) : null}
      <SimpleModal
        isOpen={open}
        onClose={() => setOpen(false)}
        title={t.save}
        isDismissable={!pending}
        footer={
          <ModalActions>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={pending}>
              {t.cancel}
            </Button>
            <Button variant="primary" onClick={save} disabled={pending || !name.trim()}>
              {t.save}
            </Button>
          </ModalActions>
        }
      >
        <Field label={t.name}>
          <TextInput value={name} onChange={setName} maxLength={60} />
        </Field>
        {error ? <Alert severity="danger">{error}</Alert> : null}
      </SimpleModal>
    </div>
  );
}
