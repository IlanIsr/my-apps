"use client";

/** Steps 1–2 of an import: the file and its account or card (the file is read on the server, never kept outside the import). */

import { FileUp } from "lucide-react";
import { useState, useTransition } from "react";

import { Button, Field, Select } from "../../../_ui/controls";
import { Alert } from "../../../_ui/feedback";
import { useImportTexts } from "../../../_ui/import-texts";
import type { CommonTexts } from "../../../settings/_components/common";
import { createDraftAction } from "../actions";
import { useAppRouter } from "../../../_ui/navigation";

export interface SourceOption {
  kind: "bank" | "card";
  id: string;
  label: string;
}

export function ImportStart({ sources, c }: { sources: SourceOption[]; c: CommonTexts }) {
  const t = useImportTexts();
  const router = useAppRouter();
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const tooBig = !!file && file.size > 5 * 1024 * 1024;
  const steps = ["file", "source", "period", "header", "columns", "preview", "classify", "existing", "review", "impact", "confirm", "summary"] as const;
  return (
    <div className="fn-wizard">
      <ol className="fn-steps" aria-label={t.title}>
        {steps.map((k, i) => (
          <li key={k} className={`fn-step ${i < 2 ? "fn-step--on" : ""}`}>
            <button type="button" disabled>
              <span className="fn-step__n">{i + 1}</span>
              {t.steps[k]}
            </button>
          </li>
        ))}
      </ol>
      <div className="fn-wizard__main">
        <div className="ex-card">
          <div className="ex-card__head">
            <span className="ex-card__title">
              1–2. {t.steps.file} · {t.steps.source}
            </span>
            <span className="ex-subtle" style={{ fontSize: 12 }}>
              {t.stepOf(1, 12)}
            </span>
          </div>
          <div className="ex-card__body ex-stack">
            <Field label={t.file.label} help={t.file.help} error={tooBig ? t.file.tooBig : null}>
              <input
                type="file"
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                aria-label={t.file.label}
                className="ex-input"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </Field>
            <Field label={t.source.label} help={t.source.help}>
              <Select aria-label={t.source.label} value={source} onChange={setSource} options={[{ key: "", label: t.source.choose }, ...sources.map((s) => ({ key: `${s.kind}:${s.id}`, label: s.label }))]} />
            </Field>
            {error ? <Alert severity="danger">{error}</Alert> : null}
          </div>
        </div>
        <div className="fn-wizard__nav">
          <Button
            variant="primary"
            icon={<FileUp className="ex-ic ex-ic--sm" aria-hidden />}
            disabled={!file || !source || tooBig || pending}
            onClick={() =>
              start(async () => {
                setError(null);
                const [kind, id] = source.split(":");
                const form = new FormData();
                form.set("file", file!);
                form.set("kind", kind!);
                form.set("sourceId", id!);
                const r = await createDraftAction(form);
                if (!r.ok) return setError(c.errors[r.error]);
                if (!r.data.id) return setError(t.file.problems[r.data.problem!]);
                router.push(`/transactions/imports/${r.data.id}`);
              })
            }
          >
            {t.file.read}
          </Button>
        </div>
      </div>
    </div>
  );
}
