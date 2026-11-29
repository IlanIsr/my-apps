"use client";

/**
 * One page on the workbench (shown one at a time), in the document's current
 * step:
 *
 * 1. **Transcription** — the scan on one side, the transcription on the
 *    other, laid out like the page (each block framed with its type) or
 *    edited as text; then "validate the transcription".
 * 2. **Translation** — the transcription laid out on one side (or the scan),
 *    the translation on the other, in its final layout (block by block like
 *    the original) or edited (auto-saved); then "mark as proofread".
 *
 * Under both, the step's comments (numbered), the full list or one at a
 * time. Each open comment is highlighted right on the text it is about;
 * clicking a highlight opens its comment.
 */

import { useRef, useState } from "react";

import {
  isOpen,
  type EditAction,
  type KeyedFlag,
  type PageStatus,
  type Step,
} from "@/lib/checks";
import { marksIn } from "@/lib/highlights";
import { translationBlocks } from "@/lib/layout";
import {
  blocksFromText,
  transcriptionText,
  type Block,
  type Page,
  type TargetLang,
} from "@/lib/model";

import { Button } from "./Button";
import {
  CommentsPanel,
  type CommentsMode,
  type CommentsPanelTexts,
} from "./CommentsPanel";
import { fill } from "./common";
import {
  DocumentLayout,
  MarkedText,
  type NumberedFlag,
} from "./DocumentLayout";
import type { FlagList, FlagTexts, ReviewChange } from "./FlagList";
import type { LabelsTexts } from "./labels";
import { Segmented } from "./Segmented";
import { TextArea } from "./TextArea";

export type PageCardTexts = {
  page: string;
  scanAlt: string;
  zoom: string;
  noScanHere: string;
  originalView: string;
  viewScan: string;
  viewText: string;
  viewEdit: string;
  viewLayout: string;
  transcriptionLabel: string;
  transcriptionView: string;
  transcriptionPlaceholder: string;
  transcriptionEditHint: string;
  transcriptionDropsTranslation: string;
  saveTranscription: string;
  cancelEdit: string;
  readPage: string;
  reread: string;
  validateTranscription: string;
  unvalidateTranscription: string;
  translationLabel: string;
  translationView: string;
  layoutHint: string;
  placeholderIdle: string;
  placeholderRead: string;
  placeholderReading: string;
  placeholderTranslating: string;
  saving: string;
  saveFailed: string;
  translatePage: string;
  retranslate: string;
  retry: string;
  markReviewed: string;
  unmarkReviewed: string;
  openFlags: string;
  moveUp: string;
  moveDown: string;
  remove: string;
  confirmRemove: string;
  comments: CommentsPanelTexts;
};

export type SaveState = "idle" | "saving" | "saved" | "failed";

const STATUS_STYLE: Record<PageStatus, string> = {
  idle: "bg-info-soft text-info",
  read: "bg-info-soft text-info",
  reading: "bg-accent-soft text-accent pulse",
  translating: "bg-accent-soft text-accent pulse",
  check: "bg-warn-soft text-warn",
  done: "bg-ok-soft text-ok",
  reviewed: "bg-ok-soft text-ok",
  error: "bg-bad-soft text-bad",
};

/** What an open comment offers in each step. */
const STEP_ACTIONS: Record<Step, readonly EditAction[]> = {
  1: ["keep"],
  2: ["replace", "add", "remove", "keep"],
};

export function PageCard({
  page,
  index,
  total,
  step,
  flags,
  status,
  scanUrl,
  target,
  t,
  flagTexts,
  labels,
  errorText,
  saveState,
  canRun,
  canUseClaude,
  commentsMode,
  onCommentsModeChange,
  onTextChange,
  onReviewChange,
  onClaudeEdit,
  onRun,
  onSaveTranscription,
  onToggleReviewed,
  onMove,
  onRemove,
  onZoom,
}: {
  page: Page;
  index: number;
  total: number;
  step: Step;
  /** This step's flags. */
  flags: KeyedFlag[];
  status: PageStatus;
  scanUrl: string | null;
  target: TargetLang;
  t: PageCardTexts;
  flagTexts: FlagTexts;
  labels: LabelsTexts;
  errorText: string | null;
  saveState: SaveState;
  canRun: boolean;
  canUseClaude: boolean;
  commentsMode: CommentsMode;
  onCommentsModeChange: (mode: CommentsMode) => void;
  onTextChange: (text: string) => void;
  onReviewChange: (change: ReviewChange) => void;
  onClaudeEdit: Parameters<typeof FlagList>[0]["onClaudeEdit"];
  /** Step 1: read the scan (again); step 2: translate (again). */
  onRun: () => void;
  /** Step 1: save a corrected transcription. */
  onSaveTranscription: (blocks: Block[]) => Promise<void>;
  /** Step 1: (un)validate the transcription; step 2: (un)mark proofread. */
  onToggleReviewed: () => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
  onZoom: () => void;
}) {
  const textRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [originalView, setOriginalView] = useState<"scan" | "text">(
    step === 1 ? "scan" : "text",
  );
  const [docView, setDocView] = useState<"layout" | "edit">("layout");
  const [trText, setTrText] = useState<string | null>(null);
  const [savingTr, setSavingTr] = useState(false);
  // One at a time, the first open comment is on screen from the start.
  const [selected, setSelected] = useState<string | null>(() =>
    commentsMode === "one"
      ? (flags.find((f) => isOpen(page, f))?.key ?? null)
      : null,
  );
  const [action, setAction] = useState<EditAction | null>(null);
  const busy = status === "reading" || status === "translating";
  const openCount = flags.filter((f) => isOpen(page, f)).length;
  const done = step === 1 ? page.transcriptionReviewed : page.reviewed;

  const numbers: Record<string, number> = {};
  flags.forEach((f, i) => (numbers[f.key] = i + 1));
  /** Only the open comments are highlighted on the text. */
  const marked: NumberedFlag[] = flags
    .filter((f) => isOpen(page, f))
    .map((flag) => ({ flag, n: numbers[flag.key] ?? 0 }));
  const translationValue = page.translation?.text ?? "";
  const transcriptionValue =
    trText ?? (page.transcription ? transcriptionText(page.transcription) : "");

  function select(key: string | null, from: "text" | "list") {
    setSelected(key);
    setAction(null);
    if (!key) return;
    if (from === "text") {
      // One at a time, the panel is docked on screen: nothing to scroll.
      if (commentsMode === "all")
        document
          .getElementById(`flag-${key}`)
          ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } else {
      cardRef.current
        ?.querySelector(`[data-key="${CSS.escape(key)}"]`)
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }

  /** A click / caret move inside a highlight of the translation opens its
   * comment (unless an edit is under way). */
  function onCaret(el: HTMLTextAreaElement) {
    if (action || el.selectionStart !== el.selectionEnd) return;
    const pos = el.selectionStart;
    const mark = marksIn(el.value, marked, "target").find(
      (m) => m.start <= pos && pos <= m.end,
    );
    if (mark && mark.key !== selected) select(mark.key, "text");
  }

  async function saveTranscription() {
    if (trText === null || !page.transcription) return;
    setSavingTr(true);
    try {
      await onSaveTranscription(
        blocksFromText(trText, page.transcription.blocks),
      );
      setTrText(null);
      setDocView("layout");
    } finally {
      setSavingTr(false);
    }
  }

  const aspect = page.width && page.height ? page.width / page.height : null;

  const scanImage = scanUrl ? (
    <Button
      variant="ghost"
      onClick={onZoom}
      aria-label={t.zoom}
      className="block h-auto w-full cursor-zoom-in p-0"
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- local object URL */}
      <img
        src={scanUrl}
        alt={fill(t.scanAlt, { n: index + 1 })}
        className="mx-auto block h-auto max-h-[calc(100dvh-14rem)] w-auto max-w-full rounded-sm border border-line bg-white object-contain shadow-md"
      />
    </Button>
  ) : (
    <p className="text-sm text-muted">{t.noScanHere}</p>
  );

  const sourceLayout = page.transcription && (
    <DocumentLayout
      blocks={page.transcription.blocks}
      flags={marked}
      side="source"
      selected={selected}
      onSelect={(key) => select(key, "text")}
      aspect={aspect}
      blockLabels={labels.block}
    />
  );

  const viewToggle = (label: string) => (
    <Segmented
      aria-label={label}
      options={[
        { value: "layout", label: t.viewLayout },
        { value: "edit", label: t.viewEdit },
      ]}
      value={docView}
      onChange={setDocView}
    />
  );

  // -------------------------------------------------------------------------
  // The two sides of each step

  const left =
    step === 1 ? (
      scanImage
    ) : (
      <>
        {scanUrl && (
          <Segmented
            aria-label={t.originalView}
            options={[
              { value: "text", label: t.viewText },
              { value: "scan", label: t.viewScan },
            ]}
            value={originalView}
            onChange={setOriginalView}
          />
        )}
        {originalView === "scan" && scanUrl ? (
          scanImage
        ) : (
          <div className="max-h-[calc(100dvh-14rem)] overflow-auto p-1 pt-3">
            {sourceLayout}
          </div>
        )}
      </>
    );

  const transcriptionSide = (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="eyebrow flex-1">{t.transcriptionLabel}</span>
        {page.transcription && viewToggle(t.transcriptionView)}
      </div>
      {!page.transcription ? (
        <p className="rounded-md border border-dashed border-line-strong px-4 py-10 text-center text-sm text-muted">
          {status === "reading"
            ? t.placeholderReading
            : t.transcriptionPlaceholder}
        </p>
      ) : docView === "layout" ? (
        <div className="pt-2">{sourceLayout}</div>
      ) : (
        <>
          <TextArea
            dir="rtl"
            lang="he"
            spellCheck={false}
            value={transcriptionValue}
            onChange={(e) => setTrText(e.target.value)}
            className="he-area"
            aria-label={t.transcriptionLabel}
          />
          <p className="text-xs text-muted">
            {t.transcriptionEditHint}
            {page.translation && ` ${t.transcriptionDropsTranslation}`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={trText === null || savingTr || busy || !canRun}
              onClick={() => void saveTranscription()}
            >
              {t.saveTranscription}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={trText === null || savingTr}
              onClick={() => setTrText(null)}
            >
              {t.cancelEdit}
            </Button>
          </div>
        </>
      )}
    </div>
  );

  const placeholder =
    status === "reading"
      ? t.placeholderReading
      : status === "translating"
        ? t.placeholderTranslating
        : page.transcription
          ? t.placeholderRead
          : t.placeholderIdle;

  const translationSide = (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <label htmlFor={`tl-${page.id}`} className="eyebrow">
          {t.translationLabel}
        </label>
        <span
          className={`flex-1 text-xs ${saveState === "failed" ? "text-bad" : "text-muted"}`}
          aria-live="polite"
        >
          {saveState === "saving"
            ? t.saving
            : saveState === "failed"
              ? t.saveFailed
              : ""}
        </span>
        {page.translation && viewToggle(t.translationView)}
      </div>
      {!page.translation ? (
        <p className="rounded-md border border-dashed border-line-strong px-4 py-10 text-center text-sm text-muted">
          {placeholder}
        </p>
      ) : docView === "layout" ? (
        <>
          <div className="pt-2">
            <DocumentLayout
              blocks={translationBlocks(page)}
              flags={marked}
              side="target"
              selected={selected}
              onSelect={(key) => select(key, "text")}
              aspect={aspect}
            />
          </div>
          <p className="text-xs text-muted">{t.layoutHint}</p>
        </>
      ) : (
        <div className="marked-editor">
          <div aria-hidden className="doc-area marked-backdrop">
            <MarkedText
              text={translationValue}
              flags={marked}
              side="target"
              selected={selected}
              transparent
            />
            {/* Keeps a trailing newline as tall as in the textarea. */}
            {"​"}
          </div>
          <TextArea
            ref={textRef}
            id={`tl-${page.id}`}
            lang={target}
            dir="ltr"
            spellCheck
            value={translationValue}
            onChange={(e) => onTextChange(e.target.value)}
            onClick={(e) => onCaret(e.currentTarget)}
            onKeyUp={(e) => {
              if (
                e.key.startsWith("Arrow") ||
                e.key === "Home" ||
                e.key === "End"
              )
                onCaret(e.currentTarget);
            }}
            className="doc-area marked-input"
          />
        </div>
      )}
    </div>
  );

  // -------------------------------------------------------------------------
  // The step's actions

  const actions =
    step === 1 ? (
      <>
        {page.hasImage && scanUrl && !busy && (
          <Button
            size="sm"
            variant={page.transcription ? "ghost" : "primary"}
            disabled={!canRun}
            onClick={() => {
              setTrText(null);
              onRun();
            }}
          >
            {page.transcription ? t.reread : t.readPage}
          </Button>
        )}
        {page.transcription && (
          <Button
            size="sm"
            variant={done ? "outline" : "primary"}
            disabled={busy || trText !== null}
            onClick={onToggleReviewed}
          >
            {done ? t.unvalidateTranscription : t.validateTranscription}
          </Button>
        )}
      </>
    ) : (
      <>
        {page.transcription && !busy && (
          <Button
            size="sm"
            variant={page.translation ? "ghost" : "primary"}
            disabled={!canRun}
            onClick={onRun}
          >
            {page.translation ? t.retranslate : t.translatePage}
          </Button>
        )}
        {page.translation && (
          <Button
            size="sm"
            variant={done ? "outline" : "primary"}
            disabled={busy}
            onClick={onToggleReviewed}
          >
            {done ? t.unmarkReviewed : t.markReviewed}
          </Button>
        )}
      </>
    );

  return (
    <article
      ref={cardRef}
      className="sheet"
      aria-label={fill(t.page, { n: index + 1 })}
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-t-[inherit] border-b border-line bg-sunken px-4 py-2.5">
        <h3 className="text-base">{fill(t.page, { n: index + 1 })}</h3>
        <span className="text-[13px] text-muted">
          {labels.origin[page.origin]}
        </span>
        <span className="flex-1" />
        {openCount > 0 && !done && (
          <span className="text-xs text-warn">
            {fill(t.openFlags, { n: openCount })}
          </span>
        )}
        <span className={`pill ${STATUS_STYLE[status]}`}>
          {labels.status[status]}
        </span>
        <div className="flex gap-0.5">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label={t.moveUp}
            disabled={index === 0 || busy || !canRun}
            onClick={() => onMove(-1)}
          >
            <span aria-hidden>↑</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label={t.moveDown}
            disabled={index === total - 1 || busy || !canRun}
            onClick={() => onMove(1)}
          >
            <span aria-hidden>↓</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label={t.remove}
            disabled={busy || !canRun}
            onClick={() => setConfirmRemove(true)}
          >
            <span aria-hidden>✕</span>
          </Button>
        </div>
      </header>

      {confirmRemove && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-bad-soft px-4 py-2 text-sm">
          <span>{t.confirmRemove}</span>
          <Button size="sm" variant="danger" onClick={onRemove}>
            {t.remove}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setConfirmRemove(false)}
          >
            ✕
          </Button>
        </div>
      )}

      <div className="grid lg:grid-cols-2">
        <figure className="m-0 min-w-0 border-b border-line bg-sunken p-4 lg:border-e lg:border-b-0">
          <div className="flex flex-col gap-3 lg:sticky lg:top-40">
            {left}
            <figcaption className="text-xs break-words text-muted">
              {page.source}
            </figcaption>
          </div>
        </figure>

        <div className="flex min-w-0 flex-col gap-4 p-4">
          {errorText && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 rounded-md bg-bad-soft px-3 py-2 text-sm text-bad"
            >
              <span>{errorText}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={!canRun}
                onClick={onRun}
              >
                {t.retry}
              </Button>
            </div>
          )}
          {step === 1 ? transcriptionSide : translationSide}
          <div className="flex flex-wrap gap-2">{actions}</div>
        </div>
      </div>

      <CommentsPanel
        page={page}
        flags={flags}
        actions={STEP_ACTIONS[step]}
        numbers={numbers}
        selected={selected}
        action={action}
        onSelect={(key) => select(key, "list")}
        onAction={setAction}
        mode={commentsMode}
        onModeChange={onCommentsModeChange}
        t={t.comments}
        flagTexts={flagTexts}
        target={target}
        canUseClaude={canUseClaude}
        onChange={onReviewChange}
        onClaudeEdit={onClaudeEdit}
        getSelection={() => {
          const el = textRef.current;
          return el ? el.value.slice(el.selectionStart, el.selectionEnd) : "";
        }}
      />
    </article>
  );
}
