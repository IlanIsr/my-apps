"use client";

/**
 * `/documents/[id]` — the workbench. Runs the pipeline from the browser (two
 * pages at a time, through the API routes), holds the pages in state,
 * auto-saves the reviewer's edits, and exports. Route boundary: reads its
 * texts.
 *
 * A document is worked in two steps: 1 = transcription (each page read, then
 * checked against its scan and validated), 2 = translation (translated, then
 * proofread). Step 2 opens once every page's transcription is validated — an
 * admin (`admins` table) may move between the steps freely.
 *
 * Pages are reviewed one at a time: previous / next buttons and the page
 * strip switch between them (the "to do" filter limits both to the pages
 * still needing work), no scrolling through the whole document.
 *
 * The scans come from this browser's IndexedDB; a page whose scan isn't
 * here can still be translated and reviewed, just not read again.
 */

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { SimpleModal } from "@repo/ui/modal";

import {
  addPagesAction,
  deleteDocumentAction,
  deletePageAction,
  movePageAction,
  saveReviewAction,
  saveTranscriptionAction,
  updateDocumentAction,
  upsertGlossaryAction,
} from "@/app/actions";
import { useLanguage, useTranslations } from "@/i18n";
import * as api from "@/lib/api";
import {
  computeFlags,
  flagStep,
  isOpen,
  pageStatus,
  type KeyedFlag,
  type Step,
} from "@/lib/checks";
import { FATAL_ERRORS, type ErrorCode } from "@/lib/errors";
import {
  exportTranscription,
  exportTranslation,
  TRANSLATION_TEXTS,
} from "@/lib/export-docx";
import {
  imagesForTranscription,
  ingestFiles,
  MAX_PAGES,
  toPageInput,
} from "@/lib/ingest";
import type {
  Block,
  DocumentInfo,
  FullDocument,
  GlossaryEntry,
  NoteLang,
  Page,
  Settings,
} from "@/lib/model";
import { deleteScans, getScan, putScan } from "@/lib/scan-store";

import { Button } from "./Button";
import type { CommentsMode } from "./CommentsPanel";
import { fill } from "./common";
import { DocSettingsFields } from "./DocSettingsFields";
import { FileDrop } from "./FileDrop";
import type { ReviewChange } from "./FlagList";
import { PageCard, type SaveState } from "./PageCard";
import { Segmented } from "./Segmented";
import { TextInput } from "./TextInput";

export type WorkbenchTexts = {
  back: string;
  settings: string;
  settingsTargetChanged: string;
  steps: { label: string; 1: string; 2: string };
  stepLocked: string;
  stepAdmin: string;
  toStep2: string;
  stats: {
    pages: string;
    read: string;
    validated: string;
    translated: string;
    reviewed: string;
    open: string;
    bad: string;
    failed: string;
  };
  runRead: string;
  runTranslate: string;
  continue: string;
  allRead: string;
  allDone: string;
  running: string;
  stop: string;
  stopping: string;
  retranslateAll: string;
  retranslateConfirmTitle: string;
  retranslateConfirmText: string;
  confirm: string;
  cancel: string;
  exportTranslation: string;
  exportTranscription: string;
  copy: string;
  copied: string;
  copyFailed: string;
  copyHeading: string;
  addPages: string;
  addPagesTitle: string;
  addPagesHint: string;
  deleteDocument: string;
  deleteConfirmTitle: string;
  deleteConfirmText: string;
  filter: { all: string; open: string };
  noOpen: string;
  jumpTo: string;
  prev: string;
  next: string;
  pageOf: string;
  stopped: string;
  fatal: string;
  zoomTitle: string;
  footer: string;
};

type Running = Record<string, "reading" | "translating">;

/** Runs `fn` over `items`, `n` at a time, until `shouldStop()`. */
async function pool<T>(
  items: readonly T[],
  n: number,
  fn: (item: T) => Promise<void>,
  shouldStop: () => boolean,
) {
  let i = 0;
  const worker = async () => {
    while (i < items.length && !shouldStop()) await fn(items[i++] as T);
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

export function WorkbenchView({
  initial,
  glossary: initialGlossary,
  settings,
  isAdmin,
}: {
  initial: FullDocument;
  glossary: GlossaryEntry[];
  settings: Settings;
  /** May move between the steps without finishing them. */
  isAdmin: boolean;
}) {
  const messages = useTranslations();
  const t = messages.workbench;
  const { locale } = useLanguage();
  const noteLang: NoteLang = locale;
  const router = useRouter();
  const search = useSearchParams();

  const [doc, setDoc] = useState<DocumentInfo>(initial.document);
  const [pages, setPages] = useState<Page[]>(initial.pages);
  const [glossary, setGlossary] = useState(initialGlossary);
  const [scans, setScans] = useState<Record<string, string>>({});
  const [running, setRunning] = useState<Running>({});
  const [active, setActive] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [fatal, setFatal] = useState<ErrorCode | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saveStates, setSaveStates] = useState<Record<string, SaveState>>({});
  const [filter, setFilter] = useState<"all" | "open">("all");
  const [commentsMode, setCommentsMode] = useState<CommentsMode>("all");
  const [chosenStep, setChosenStep] = useState<Step>(() =>
    initial.pages.length && initial.pages.every((p) => p.transcriptionReviewed)
      ? 2
      : 1,
  );
  const [currentId, setCurrentId] = useState<string | null>(
    initial.pages[0]?.id ?? null,
  );
  const topRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<string | null>(null);
  const [modal, setModal] = useState<"retranslate" | "delete" | "add" | null>(
    null,
  );
  const [adding, setAdding] = useState(false);
  const [titleDraft, setTitleDraft] = useState(initial.document.title);

  // Mirrors for the async pipeline.
  const pagesRef = useRef(pages);
  const docRef = useRef(doc);
  const stopRef = useRef(false);
  const fatalRef = useRef(false);
  const controllers = useRef(new Set<AbortController>());
  useEffect(() => {
    pagesRef.current = pages;
  }, [pages]);
  useEffect(() => {
    docRef.current = doc;
  }, [doc]);

  // ---------------------------------------------------------------------
  // Scans (IndexedDB → object URLs)

  const pageIds = pages.map((p) => p.id).join(",");
  useEffect(() => {
    let cancelled = false;
    const urls: string[] = [];
    void (async () => {
      const entries: [string, string][] = [];
      for (const p of pagesRef.current) {
        if (!p.hasImage) continue;
        const blob = await getScan(p.id);
        if (!blob) continue;
        const url = URL.createObjectURL(blob);
        urls.push(url);
        entries.push([p.id, url]);
      }
      if (cancelled) urls.forEach((u) => URL.revokeObjectURL(u));
      else setScans(Object.fromEntries(entries));
    })();
    return () => {
      cancelled = true;
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [pageIds]);

  // ---------------------------------------------------------------------
  // Derived

  const step1Done =
    pages.length > 0 && pages.every((p) => p.transcriptionReviewed);
  const canStep2 = step1Done || isAdmin;
  // Back to step 1 when it's no longer complete (a page added, a validation
  // cancelled).
  const step: Step = canStep2 ? chosenStep : 1;
  const stepDone = (p: Page) =>
    step === 1 ? p.transcriptionReviewed : p.reviewed;

  /** Each page's flags in the current step. */
  const flags = useMemo(() => {
    const out: Record<string, KeyedFlag[]> = {};
    for (const p of pages)
      out[p.id] = computeFlags(p, glossary).filter((f) => flagStep(f) === step);
    return out;
  }, [pages, glossary, step]);

  const statuses = useMemo(
    () =>
      Object.fromEntries(
        pages.map((p) => [
          p.id,
          pageStatus(p, flags[p.id] ?? [], step, running[p.id]),
        ]),
      ),
    [pages, flags, step, running],
  );

  const stats = useMemo(() => {
    let open = 0;
    let bad = 0;
    for (const p of pages) {
      if (step === 1 ? p.transcriptionReviewed : p.reviewed) continue;
      for (const f of flags[p.id] ?? []) {
        if (!isOpen(p, f)) continue;
        open += 1;
        if (f.sev === "bad") bad += 1;
      }
    }
    return {
      pages: pages.length,
      read: pages.filter((p) => p.transcription).length,
      validated: pages.filter((p) => p.transcriptionReviewed).length,
      translated: pages.filter((p) => p.translation).length,
      reviewed: pages.filter((p) => p.reviewed).length,
      failed: pages.filter((p) => p.error).length,
      open,
      bad,
    };
  }, [pages, flags, step]);

  /** Step 2 translates the validated pages (any read page for an admin). */
  const translatable = (p: Page) =>
    Boolean(p.transcription) && (p.transcriptionReviewed || isAdmin);
  const pending =
    step === 1
      ? pages.some((p) => !p.transcription && p.hasImage && scans[p.id])
      : pages.some((p) => !p.translation && translatable(p));

  // ---------------------------------------------------------------------
  // Page updates

  const replacePage = useCallback((page: Page) => {
    setPages((list) => list.map((p) => (p.id === page.id ? page : p)));
    pagesRef.current = pagesRef.current.map((p) =>
      p.id === page.id ? page : p,
    );
  }, []);

  const patchLocal = useCallback((id: string, patch: Partial<Page>) => {
    setPages((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    pagesRef.current = pagesRef.current.map((p) =>
      p.id === id ? { ...p, ...patch } : p,
    );
  }, []);

  function onResult(page: Page, result: api.ApiResult<Page>): boolean {
    if (result.ok) {
      replacePage(result.data);
      return true;
    }
    patchLocal(page.id, { error: result.error });
    if (FATAL_ERRORS.includes(result.error)) {
      fatalRef.current = true;
      setFatal(result.error);
      stopRef.current = true;
    }
    return false;
  }

  const setRun = (id: string, step: "reading" | "translating" | null) =>
    setRunning((r) => {
      const next = { ...r };
      if (step) next[id] = step;
      else delete next[id];
      return next;
    });

  async function transcribeOne(page: Page): Promise<boolean> {
    const scan = await getScan(page.id);
    if (!scan) {
      patchLocal(page.id, { error: "no-scan" });
      return false;
    }
    const controller = new AbortController();
    controllers.current.add(controller);
    setRun(page.id, "reading");
    patchLocal(page.id, { error: null });
    try {
      const { images } = await imagesForTranscription(scan, {
        highRes: docRef.current.highRes,
        hasPdfText: page.hasPdfText,
      });
      return onResult(
        page,
        await api.transcribe(page.id, images, noteLang, controller.signal),
      );
    } catch {
      return false; // aborted
    } finally {
      controllers.current.delete(controller);
      setRun(page.id, null);
    }
  }

  async function translateOne(page: Page): Promise<boolean> {
    const controller = new AbortController();
    controllers.current.add(controller);
    setRun(page.id, "translating");
    patchLocal(page.id, { error: null });
    try {
      return onResult(
        page,
        await api.translate(page.id, noteLang, controller.signal),
      );
    } catch {
      return false;
    } finally {
      controllers.current.delete(controller);
      setRun(page.id, null);
    }
  }

  /** Step 1: reads the unread pages. Step 2: translates the pages not yet
   * translated, or all of them again (`"retranslate"`). */
  async function runAll(mode: "missing" | "retranslate", runStep: Step) {
    if (active) return;
    setActive(true);
    setStopping(false);
    setFatal(null);
    setNotice(null);
    stopRef.current = false;
    fatalRef.current = false;
    try {
      if (runStep === 1) {
        await pool(
          pagesRef.current.filter((p) => !p.transcription && p.hasImage),
          2,
          async (p) => void (await transcribeOne(p)),
          () => stopRef.current,
        );
      } else {
        await pool(
          pagesRef.current.filter(
            (p) =>
              translatable(p) && (mode === "retranslate" || !p.translation),
          ),
          2,
          async (p) => void (await translateOne(p)),
          () => stopRef.current,
        );
      }
      if (stopRef.current && !fatalRef.current) setNotice(t.stopped);
    } finally {
      setActive(false);
      setStopping(false);
    }
  }

  /** One page: read again (step 1) or translate again (step 2). */
  async function runOne(page: Page) {
    if (active) return;
    setActive(true);
    setFatal(null);
    stopRef.current = false;
    fatalRef.current = false;
    try {
      const current = pagesRef.current.find((p) => p.id === page.id) ?? page;
      if (step === 1) await transcribeOne(current);
      else if (current.transcription) await translateOne(current);
    } finally {
      setActive(false);
    }
  }

  /** A corrected transcription (drops the page's translation). */
  async function onSaveTranscription(page: Page, blocks: Block[]) {
    const saved = await saveTranscriptionAction(page.id, blocks);
    if (saved.ok) replacePage(saved.data);
    else setNotice(messages.errors[saved.error]);
  }

  function stop() {
    stopRef.current = true;
    setStopping(true);
    for (const c of controllers.current) c.abort();
  }

  // Start right after creation (`?run=1`), once. The flag is set when the
  // timer fires, not when it's scheduled: React's dev double-mount cancels
  // the first timer and must not block the second.
  const autoRan = useRef(false);
  const runAllRef = useRef(runAll);
  useEffect(() => {
    runAllRef.current = runAll;
  });
  useEffect(() => {
    if (search.get("run") !== "1") return;
    // Let the scans load first.
    const timer = setTimeout(() => {
      if (autoRan.current) return;
      autoRan.current = true;
      router.replace(`/documents/${doc.id}`, { scroll: false });
      void runAllRef.current("missing", 1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search, router, doc.id]);

  // Warn before closing the tab while pages are being processed.
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);

  // Stop in-flight requests when leaving.
  useEffect(() => {
    const set = controllers.current;
    return () => {
      for (const c of set) c.abort();
    };
  }, []);

  // ---------------------------------------------------------------------
  // Review edits (auto-saved)

  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const save = useCallback(
    async (
      id: string,
      patch: {
        text?: string;
        resolved?: Page["resolved"];
        reviewed?: boolean;
        transcriptionReviewed?: boolean;
      },
    ) => {
      setSaveStates((s) => ({ ...s, [id]: "saving" }));
      const result = await saveReviewAction(id, patch);
      setSaveStates((s) => ({ ...s, [id]: result.ok ? "saved" : "failed" }));
      return result;
    },
    [],
  );

  function onTextChange(page: Page, text: string) {
    if (!page.translation) return;
    patchLocal(page.id, { translation: { ...page.translation, text } });
    setSaveStates((s) => ({ ...s, [page.id]: "saving" }));
    clearTimeout(timers.current[page.id]);
    timers.current[page.id] = setTimeout(
      () => void save(page.id, { text }),
      800,
    );
  }

  // Flush pending saves when leaving the page.
  useEffect(() => {
    const pendingTimers = timers.current;
    const flush = () => {
      for (const [id, timer] of Object.entries(pendingTimers)) {
        clearTimeout(timer);
        const page = pagesRef.current.find((p) => p.id === id);
        if (page?.translation)
          void saveReviewAction(id, { text: page.translation.text });
      }
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  async function onReviewChange(page: Page, change: ReviewChange) {
    clearTimeout(timers.current[page.id]);
    const text = change.text ?? page.translation?.text;
    patchLocal(page.id, {
      resolved: change.resolved,
      translation:
        page.translation && text !== undefined
          ? { ...page.translation, text }
          : page.translation,
    });
    await save(page.id, { resolved: change.resolved, text });
    if (change.glossary) {
      const result = await upsertGlossaryAction([
        { lang: doc.target, ...change.glossary },
      ]);
      if (result.ok) setGlossary(result.data);
    }
  }

  /** Step 1: (un)validate the transcription; step 2: (un)mark proofread. */
  async function onToggleReviewed(page: Page) {
    const field = step === 1 ? "transcriptionReviewed" : "reviewed";
    const value = !page[field];
    patchLocal(page.id, { [field]: value });
    const result = await save(page.id, { [field]: value });
    if (!result.ok) patchLocal(page.id, { [field]: !value });
  }

  async function onClaudeEdit(
    page: Page,
    input: Omit<Parameters<typeof api.edit>[1], "translation" | "noteLang">,
  ): Promise<{ text: string; changed: string } | string> {
    const result = await api.edit(page.id, {
      ...input,
      translation:
        pagesRef.current.find((p) => p.id === page.id)?.translation?.text ?? "",
      noteLang,
    });
    return result.ok ? result.data : messages.errors[result.error];
  }

  // ---------------------------------------------------------------------
  // Document-level actions

  async function patchDocument(patch: Partial<DocumentInfo>) {
    const previous = doc;
    setDoc({ ...doc, ...patch });
    const result = await updateDocumentAction(doc.id, patch);
    if (result.ok) setDoc(result.data);
    else {
      setDoc(previous);
      setNotice(messages.errors[result.error]);
    }
  }

  async function onMove(page: Page, delta: -1 | 1) {
    const result = await movePageAction(page.id, delta);
    if (result.ok) setPages(result.data);
  }

  async function onRemove(page: Page) {
    const result = await deletePageAction(page.id);
    if (result.ok) {
      setPages((list) => list.filter((p) => p.id !== page.id));
      void deleteScans([page.id]);
    }
  }

  async function onAddFiles(files: File[]) {
    setAdding(true);
    try {
      const report = await ingestFiles(files, MAX_PAGES - pages.length);
      if (!report.pages.length) return;
      const result = await addPagesAction(
        doc.id,
        report.pages.map(toPageInput),
      );
      if (!result.ok) {
        setNotice(messages.errors[result.error]);
        return;
      }
      await Promise.all(
        result.data.map((p, i) => {
          const blob = report.pages[i]?.blob;
          return blob ? putScan(p.id, blob) : undefined;
        }),
      );
      setPages((list) => [...list, ...result.data]);
      setModal(null);
    } finally {
      setAdding(false);
    }
  }

  async function onDelete() {
    const ids = pages.map((p) => p.id);
    const result = await deleteDocumentAction(doc.id);
    if (result.ok) {
      void deleteScans(ids);
      router.push("/");
    } else setNotice(messages.errors[result.error]);
  }

  const exportTexts = messages.export;

  async function copyAll() {
    const N = pages.length;
    const text = pages
      .map(
        (p, i) =>
          `${fill(t.copyHeading, { page: i + 1, pages: N })}\n\n${p.translation?.text ?? TRANSLATION_TEXTS[doc.target].untranslated}`,
      )
      .join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      setNotice(t.copied);
    } catch {
      setNotice(t.copyFailed);
    }
  }

  // ---------------------------------------------------------------------
  // Render

  const needsWork = (p: Page) =>
    !stepDone(p) &&
    Boolean(
      p.error ||
      (flags[p.id] ?? []).some((f) => isOpen(p, f)) ||
      (step === 1 ? !p.transcription : !p.translation),
    );
  const shown = (p: Page) => filter === "all" || needsWork(p);
  const visibleCount = pages.filter(shown).length;

  // The page on screen (the first one if it was deleted). It stays on screen
  // when the filter would hide it (e.g. its last point was just resolved).
  const currentIndex = Math.max(
    0,
    pages.findIndex((p) => p.id === currentId),
  );
  const current = pages[currentIndex];
  const prevPage = pages.slice(0, currentIndex).reverse().find(shown);
  const nextPage = pages.slice(currentIndex + 1).find(shown);

  function goTo(page: Page | undefined) {
    if (!page) return;
    setCurrentId(page.id);
    const top = topRef.current;
    if (top && top.getBoundingClientRect().top < 0)
      top.scrollIntoView({ block: "start" });
  }

  function changeFilter(value: "all" | "open") {
    setFilter(value);
    if (value === "open" && current && !needsWork(current))
      setCurrentId(pages.find(needsWork)?.id ?? current.id);
  }

  const runLabel = active
    ? stopping
      ? t.stopping
      : t.running
    : step === 1
      ? pending
        ? stats.read > 0
          ? t.continue
          : t.runRead
        : t.allRead
      : pending
        ? stats.translated > 0
          ? t.continue
          : t.runTranslate
        : t.allDone;

  function goToStep(next: Step) {
    if (next === 2 && !canStep2) return;
    setChosenStep(next);
    setFilter("all");
    setNotice(null);
  }

  const stat = (value: string | number, label: string, alert = false) => (
    <span className="flex items-baseline gap-1.5">
      <b
        className={`font-mono text-lg font-medium tabular-nums ${alert ? "text-warn" : ""}`}
      >
        {value}
      </b>
      <span className="text-[13px] text-muted">{label}</span>
    </span>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <TextInput
          aria-label={messages.newDocument.documentTitle}
          value={titleDraft}
          maxLength={200}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={() => {
            const title = titleDraft.trim();
            if (title && title !== doc.title) void patchDocument({ title });
            else setTitleDraft(doc.title);
          }}
          className="min-w-0 flex-1 font-display text-2xl font-semibold"
        />
      </div>

      <details className="sheet">
        <summary className="cursor-pointer px-5 py-3 font-medium">
          {t.settings} · {messages.labels.target[doc.target]} ·{" "}
          {messages.labels.doctype[doc.doctype]} ·{" "}
          {messages.labels.quality[doc.quality]}
        </summary>
        <div className="space-y-3 border-t border-line p-5">
          <DocSettingsFields
            value={doc}
            onChange={(patch) => void patchDocument(patch)}
            t={messages.docSettings}
            labels={messages.labels}
            disabled={active}
          />
          {pages.some(
            (p) => p.translation && p.translation.lang !== doc.target,
          ) && <p className="text-sm text-warn">{t.settingsTargetChanged}</p>}
        </div>
      </details>

      <nav aria-label={t.steps.label} className="flex flex-col gap-2">
        <ol className="flex flex-wrap items-center gap-2">
          {([1, 2] as const).map((s) => (
            <li key={s} className="flex items-center gap-2">
              {s === 2 && (
                <span aria-hidden className="text-muted rtl:-scale-x-100">
                  →
                </span>
              )}
              <Button
                variant={step === s ? "primary" : "outline"}
                disabled={s === 2 && !canStep2}
                aria-current={step === s ? "step" : undefined}
                onClick={() => goToStep(s)}
              >
                <span className="font-mono">{s}</span> · {t.steps[s]}
              </Button>
            </li>
          ))}
        </ol>
        {!step1Done && (
          <p className="text-[13px] text-muted">
            {isAdmin
              ? t.stepAdmin
              : fill(t.stepLocked, {
                  n: stats.validated,
                  total: stats.pages,
                })}
          </p>
        )}
      </nav>

      {/* Summary + actions, sticky under the header. */}
      <div className="sheet z-10 flex flex-col gap-3 px-4 py-3 lg:sticky lg:top-2">
        <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
          <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
            {stat(stats.pages, t.stats.pages)}
            {step === 1 ? (
              <>
                {stat(`${stats.read}/${stats.pages}`, t.stats.read)}
                {stat(`${stats.validated}/${stats.pages}`, t.stats.validated)}
              </>
            ) : (
              <>
                {stat(`${stats.translated}/${stats.pages}`, t.stats.translated)}
                {stat(`${stats.reviewed}/${stats.pages}`, t.stats.reviewed)}
              </>
            )}
            {stat(stats.open, t.stats.open, stats.open > 0)}
            {stats.bad > 0 && stat(stats.bad, t.stats.bad, true)}
            {stats.failed > 0 && stat(stats.failed, t.stats.failed, true)}
          </div>
          <div className="flex flex-wrap gap-2">
            {active ? (
              <Button variant="outline" disabled={stopping} onClick={stop}>
                {stopping ? t.stopping : t.stop}
              </Button>
            ) : null}
            {step === 1 && step1Done && !active ? (
              <Button variant="primary" onClick={() => goToStep(2)}>
                {t.toStep2}
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={active || !pending}
                onClick={() => void runAll("missing", step)}
              >
                {runLabel}
              </Button>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            aria-label={t.filter.all}
            options={[
              { value: "all", label: t.filter.all },
              { value: "open", label: t.filter.open },
            ]}
            value={filter}
            onChange={changeFilter}
          />
          <nav
            aria-label={t.jumpTo}
            className="flex flex-wrap items-center gap-1"
          >
            <Button
              size="sm"
              variant="outline"
              isIconOnly
              aria-label={t.prev}
              disabled={!prevPage}
              onClick={() => goTo(prevPage)}
            >
              <span aria-hidden className="inline-block rtl:-scale-x-100">
                ‹
              </span>
            </Button>
            {pages.map((p, i) => {
              const s = statuses[p.id];
              const tone =
                s === "reviewed" || s === "done"
                  ? "border-ok text-ok"
                  : s === "check"
                    ? "border-warn text-warn"
                    : s === "error"
                      ? "border-bad text-bad"
                      : "border-line-strong text-muted";
              const isCurrent = p.id === current?.id;
              return (
                <Button
                  key={p.id}
                  size="sm"
                  variant="ghost"
                  aria-label={`${fill(t.pageOf, { n: i + 1, total: pages.length })} · ${messages.labels.status[s ?? "idle"]}`}
                  onClick={() => goTo(p)}
                  className={`h-7 min-h-0 min-w-7 rounded border px-1 font-mono text-xs ${tone} ${
                    isCurrent ? "bg-accent-soft ring-2 ring-accent" : ""
                  } ${shown(p) || isCurrent ? "" : "opacity-40"}`}
                >
                  {i + 1}
                </Button>
              );
            })}
            <Button
              size="sm"
              variant="outline"
              isIconOnly
              aria-label={t.next}
              disabled={!nextPage}
              onClick={() => goTo(nextPage)}
            >
              <span aria-hidden className="inline-block rtl:-scale-x-100">
                ›
              </span>
            </Button>
          </nav>
          <span className="flex-1" />
          <Button
            size="sm"
            variant="outline"
            disabled={!stats.translated}
            onClick={() =>
              void exportTranslation({
                title: doc.title,
                target: doc.target,
                pages,
                settings,
              })
            }
          >
            {t.exportTranslation}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!stats.read}
            onClick={() =>
              void exportTranscription({
                title: doc.title,
                pages,
                t: exportTexts,
              })
            }
          >
            {t.exportTranscription}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!stats.translated}
            onClick={() => void copyAll()}
          >
            {t.copy}
          </Button>
        </div>
        {fatal && (
          <p
            role="alert"
            className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad"
          >
            {fill(t.fatal, { reason: messages.errors[fatal] })}
          </p>
        )}
        {notice && (
          <p className="text-sm text-muted" aria-live="polite">
            {notice}
          </p>
        )}
      </div>

      <div ref={topRef} className="scroll-mt-4 lg:scroll-mt-48" />
      {visibleCount === 0 && filter === "open" && (
        <p className="sheet px-5 py-4 text-center text-muted">{t.noOpen}</p>
      )}

      {current && (
        <PageCard
          key={`${current.id}-${step}`}
          page={current}
          index={currentIndex}
          total={pages.length}
          step={step}
          flags={flags[current.id] ?? []}
          status={statuses[current.id] ?? "idle"}
          scanUrl={scans[current.id] ?? null}
          target={doc.target}
          t={messages.pageCard}
          flagTexts={messages.flags}
          labels={messages.labels}
          errorText={
            current.error
              ? (messages.errors[current.error as ErrorCode] ??
                messages.errors.unknown)
              : null
          }
          saveState={saveStates[current.id] ?? "idle"}
          canRun={!active}
          canUseClaude={!active}
          commentsMode={commentsMode}
          onCommentsModeChange={setCommentsMode}
          onTextChange={(text) => onTextChange(current, text)}
          onReviewChange={(change) => void onReviewChange(current, change)}
          onClaudeEdit={(input) => onClaudeEdit(current, input)}
          onRun={() => void runOne(current)}
          onSaveTranscription={(blocks) => onSaveTranscription(current, blocks)}
          onToggleReviewed={() => void onToggleReviewed(current)}
          onMove={(delta) => void onMove(current, delta)}
          onRemove={() => void onRemove(current)}
          onZoom={() => setZoom(scans[current.id] ?? null)}
        />
      )}

      {pages.length > 1 && (
        <div className="flex items-center justify-between gap-2">
          <Button
            variant="outline"
            disabled={!prevPage}
            onClick={() => goTo(prevPage)}
          >
            <span aria-hidden className="inline-block rtl:-scale-x-100">
              ‹
            </span>{" "}
            {t.prev}
          </Button>
          <span className="text-sm text-muted">
            {fill(t.pageOf, { n: currentIndex + 1, total: pages.length })}
          </span>
          <Button
            variant="outline"
            disabled={!nextPage}
            onClick={() => goTo(nextPage)}
          >
            {t.next}{" "}
            <span aria-hidden className="inline-block rtl:-scale-x-100">
              ›
            </span>
          </Button>
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-t border-line pt-5">
        <Button
          variant="outline"
          disabled={active || pages.length >= MAX_PAGES}
          onClick={() => setModal("add")}
        >
          + {t.addPages}
        </Button>
        {step === 2 && (
          <Button
            variant="outline"
            disabled={active || !stats.read}
            onClick={() => setModal("retranslate")}
          >
            {t.retranslateAll}
          </Button>
        )}
        <span className="flex-1" />
        <Button
          variant="danger"
          disabled={active}
          onClick={() => setModal("delete")}
        >
          {t.deleteDocument}
        </Button>
      </div>
      <p className="max-w-[80ch] text-[13px] text-muted">{t.footer}</p>

      <SimpleModal
        isOpen={zoom !== null}
        onClose={() => setZoom(null)}
        title={t.zoomTitle}
        size="full"
      >
        {zoom && (
          // eslint-disable-next-line @next/next/no-img-element -- local object URL
          <img
            src={zoom}
            alt=""
            className="mx-auto block max-w-full bg-white"
          />
        )}
      </SimpleModal>

      <SimpleModal
        isOpen={modal === "retranslate"}
        onClose={() => setModal(null)}
        title={t.retranslateConfirmTitle}
        description={t.retranslateConfirmText}
        footer={
          <>
            <Button variant="ghost" onClick={() => setModal(null)}>
              {t.cancel}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setModal(null);
                void runAll("retranslate", 2);
              }}
            >
              {t.confirm}
            </Button>
          </>
        }
      />

      <SimpleModal
        isOpen={modal === "delete"}
        onClose={() => setModal(null)}
        title={t.deleteConfirmTitle}
        description={t.deleteConfirmText}
        footer={
          <>
            <Button variant="ghost" onClick={() => setModal(null)}>
              {t.cancel}
            </Button>
            <Button variant="danger" onClick={() => void onDelete()}>
              {t.deleteDocument}
            </Button>
          </>
        }
      />

      <SimpleModal
        isOpen={modal === "add"}
        onClose={() => !adding && setModal(null)}
        title={t.addPagesTitle}
        description={t.addPagesHint}
        isDismissable={!adding}
      >
        <FileDrop
          onFiles={(f) => void onAddFiles(f)}
          t={messages.fileDrop}
          busy={adding}
          compact
        />
      </SimpleModal>
    </div>
  );
}
