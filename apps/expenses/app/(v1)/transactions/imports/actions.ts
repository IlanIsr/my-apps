"use server";

/**
 * Statement import actions (Phase 7): thin wrappers over `server/imports`;
 * the owner comes from the session. The file is read on the server (size and
 * row limits) and never logged.
 */

import type { Decision } from "@/domain/imports/impact";
import { ServiceError } from "@/server/core";
import { runAction } from "@/lib/v1/action";
import { updatePreferences } from "@/server/preferences";
import * as imports from "@/server/imports";
import type { Mapping } from "@/domain/imports/parse";

type FileProblem = "file-size" | "file-rows" | "file-empty" | "file-unreadable" | "file-expanded";
const FILE_PROBLEMS = new Set<string>(["file-size", "file-rows", "file-empty", "file-unreadable", "file-expanded"]);

export async function createDraftAction(form: FormData) {
  return runAction(
    async ({ db, ctx, today }) => {
      const file = form.get("file");
      const kind = form.get("kind");
      const id = form.get("sourceId");
      if (!(file instanceof File) || typeof id !== "string" || (kind !== "bank" && kind !== "card")) throw new ServiceError("invalid", "form");
      if (file.size > imports.IMPORT_LIMITS.bytes) throw new ServiceError("invalid", "file-size");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const source = kind === "bank" ? { kind: "bank" as const, accountId: id } : { kind: "card" as const, cardId: id };
      try {
        return { id: await imports.createDraft(db, ctx, { source, fileName: file.name, bytes }, today), problem: null };
      } catch (e) {
        // file problems are worded precisely (never the file's content)
        if (e instanceof ServiceError && e.code === "invalid" && FILE_PROBLEMS.has(e.detail ?? "")) return { id: null, problem: e.detail as FileProblem };
        throw e;
      }
    },
    { revalidate: "/transactions/imports" },
  );
}

export async function updateDraftAction(id: string, revision: number, patch: { headerRow?: number; mapping?: Mapping; period?: { from: string; to: string } | null }) {
  return runAction(async ({ db, ctx }) => ({ revision: (await imports.updateDraft(db, ctx, id, revision, patch)).revision }), { revalidate: "/transactions/imports" });
}

export async function deleteDraftAction(id: string) {
  return runAction(({ db, ctx }) => imports.deleteDraft(db, ctx, id), { revalidate: "/transactions/imports" });
}

export async function previewImportAction(id: string) {
  return runAction(
    async ({ db, ctx, today }) => {
      const p = await imports.previewImport(db, ctx, id, today);
      // the raw cells stay on the server (shown from the draft rows)
      return {
        revision: p.batch.revision,
        token: p.token,
        closedMonths: p.closedMonths,
        occurrences: p.occurrences,
        source: { kind: p.source.kind, accountId: p.source.accountId, cardId: p.source.cardId, deferred: p.source.deferred },
        lines: p.lines.map((l) => ({ ...l, line: { ...l.line, raw: [] as unknown[] } })),
      };
    },
    { readOnly: true },
  );
}

export type ResolveOutcome = { kind: "resolved"; outcome: "matched" | "created" | "ignored" } | { kind: "stale" };

/** Resolves one pending statement line (FW-09) through the import's own path. */
export async function resolvePendingLineAction(lineId: string, input: { token: string; decision: Decision }) {
  return runAction<ResolveOutcome>(
    async ({ db, ctx, today }) => {
      try {
        const r = await imports.resolvePendingLine(db, ctx, lineId, input, today);
        return { kind: "resolved", outcome: r.outcome as "matched" | "created" | "ignored" };
      } catch (e) {
        if (e instanceof ServiceError && e.code === "stale") return { kind: "stale" };
        throw e;
      }
    },
    { revalidate: "/" },
  );
}

/** D-044: attaches a pending bank debit to its loan before its split is known (null detaches it). */
export async function assignPendingLineLoanAction(lineId: string, commitmentId: string | null) {
  return runAction(async ({ db, ctx }) => imports.assignPendingLineToLoan(db, ctx, lineId, commitmentId), { revalidate: "/" });
}

export type ApplyOutcome = { kind: "applied"; batchId: string } | { kind: "stale" } | { kind: "rejected"; row: number; fields: string[] };

export async function applyImportAction(id: string, input: imports.ApplyInput) {
  return runAction<ApplyOutcome>(
    async ({ db, ctx, today }) => {
      try {
        await imports.applyImport(db, ctx, id, input, today);
        return { kind: "applied", batchId: id };
      } catch (e) {
        if (e instanceof imports.ImportRejected) return { kind: "rejected", row: e.row, fields: e.fields };
        if (e instanceof ServiceError && (e.code === "stale" || e.code === "conflict")) return { kind: "stale" };
        throw e;
      }
    },
    { revalidate: "/" },
  );
}

/** Transactions a line may be reconciled with by hand (outside the suggestion criteria). */
export async function manualCandidatesAction(id: string, row: number) {
  return runAction(({ db, ctx, today }) => imports.manualCandidates(db, ctx, id, row, today), { readOnly: true });
}

export async function rollbackPreviewAction(id: string) {
  return runAction(({ db, ctx }) => imports.rollbackPreview(db, ctx, id).then((r) => ({ items: r.items, months: r.months, closedMonths: r.closedMonths })), { readOnly: true });
}

export async function rollbackImportAction(id: string, revision: number, keep: string[]) {
  return runAction(({ db, ctx }) => imports.rollbackImport(db, ctx, id, revision, keep).then((r) => ({ undone: r.undone, kept: r.kept })), { revalidate: "/" });
}

export async function requireStatementsAction(sourceKey: string, from: string) {
  return runAction(({ db, ctx }) => imports.requireStatements(db, ctx, sourceKey, from), { revalidate: "/transactions/imports" });
}

export async function declarePastRequirementAction(sourceKey: string, from: string, to: string) {
  return runAction(({ db, ctx }) => imports.declarePastRequirement(db, ctx, sourceKey, from, to), { revalidate: "/transactions/imports" });
}

export async function confirmRequirementStartAction(sourceKey: string) {
  return runAction(({ db, ctx }) => imports.confirmRequirementStart(db, ctx, sourceKey), { revalidate: "/transactions/imports" });
}

export async function endRequirementAction(sourceKey: string, to: string) {
  return runAction(({ db, ctx }) => imports.endRequirement(db, ctx, sourceKey, to), { revalidate: "/transactions/imports" });
}

export async function setImportRuleEnabledAction(id: string, enabled: boolean) {
  return runAction(({ db, ctx }) => imports.setRuleEnabled(db, ctx, id, enabled), { revalidate: "/settings/import-rules" });
}

export async function deleteImportRuleAction(id: string) {
  return runAction(({ db, ctx }) => imports.deleteRule(db, ctx, id), { revalidate: "/settings/import-rules" });
}

export async function resetRejectionsAction() {
  return runAction(({ db, ctx }) => imports.resetRejections(db, ctx), { revalidate: "/settings/import-rules" });
}

export async function setImportLearningAction(on: boolean) {
  return runAction(async ({ db, ctx }) => void (await updatePreferences(db, ctx, { learning: { importRules: on } })), { revalidate: "/settings/import-rules" });
}
