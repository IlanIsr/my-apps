/** Wording of statement imports and reconciliation (Phase 7). */
import type { LineKind, LineStatus } from "@/domain/imports/plan";

export interface ImportTexts {
  title: string;
  newImport: string;
  history: {
    title: string;
    empty: string;
    emptyText: string;
    cols: { date: string; source: string; file: string; period: string; lines: string; status: string };
    status: Record<"draft" | "applied" | "rolled_back", string>;
    counts: (matched: number, created: number, later: number, already: number) => string;
  };
  coverage: {
    title: string;
    text: string;
    complete: string;
    partial: (pct: string) => string;
    none: string;
    missing: (from: string, to: string) => string;
    required: string;
    notRequired: string;
    noSources: string;
    total: string;
  };
  steps: Record<"file" | "source" | "period" | "header" | "columns" | "preview" | "classify" | "existing" | "review" | "impact" | "confirm" | "summary", string>;
  stepOf: (n: number, total: number) => string;
  next: string;
  back: string;
  file: { label: string; help: string; read: string; tooBig: string; sameFile: string };
  source: { label: string; bank: string; card: string; deferred: string; help: string; choose: string };
  period: { from: string; to: string; help: string; guess: (from: string, to: string) => string };
  header: { label: string; help: string; row: (n: number) => string };
  columns: {
    help: string;
    fields: Record<"date" | "chargeDate" | "description" | "amount" | "debit" | "credit" | "category" | "reference" | "details", string>;
    none: string;
    required: string;
    signCard: string;
    signBank: string;
  };
  preview: { lines: (n: number) => string; skipped: (n: number) => string; reasons: Record<"date" | "amount" | "description", string>; row: (n: number) => string };
  kinds: Record<LineKind, string>;
  statuses: Record<LineStatus, string>;
  filters: { all: string };
  evidence: {
    amount: string;
    amountDifferent: (d: string) => string;
    date: (days: number) => string;
    sameDate: string;
    merchant: string;
    noMerchant: string;
    otherMerchant: string;
    candidates: (n: number) => string;
  };
  decide: {
    title: string;
    match: string;
    create: string;
    ignore: string;
    later: string;
    reject: string;
    rejected: string;
    occurrence: (name: string, date: string) => string;
    bill: string;
    billNew: (card: string) => string;
    attach: (n: number) => string;
    kind: string;
    category: string;
    merchant: string;
    counterAccount: string;
    original: string;
    originalRow: (row: number) => string;
    components: string;
    principal: string;
    interest: string;
    fees: string;
    rule: string;
    rulePattern: string;
    ruleHelp: string;
    reasons: Record<"kind" | "counter-account" | "commitment" | "installment-plan" | "card" | "original", string>;
    undecided: (n: number) => string;
  };
  impact: {
    title: string;
    text: string;
    cols: { month: string; expenses: string; incomes: string; refunds: string; transfers: string; bills: string; matched: string };
    counts: Record<"matched" | "created" | "bills" | "billsNew" | "occurrences" | "ignored" | "later" | "already", string>;
    closed: (months: string) => string;
    billNote: string;
  };
  confirm: { check: string; apply: string; applying: string; stale: string; rejected: (row: number, fields: string) => string };
  summary: { done: string; open: string };
  detail: {
    lines: string;
    outcomes: Record<"matched" | "created" | "bill" | "bill_created" | "occurrence" | "already" | "ignored" | "later", string>;
    openTx: string;
    file: (name: string, size: string, sha: string) => string;
    rollback: string;
    rolledBack: string;
    deleteDraft: string;
  };
  rollback: {
    title: string;
    text: string;
    delete: string;
    restore: string;
    effects: Record<"created" | "matched" | "bill_created" | "bill_matched" | "attached" | "occurrence" | "linked_to_bill", string>;
    conflicts: Record<"edited" | "receipt" | "links" | "reconciled-later" | "missing", string>;
    keep: string;
    keepHelp: string;
    closed: (months: string) => string;
    confirm: string;
    done: (undone: number, kept: number) => string;
  };
  rules: {
    title: string;
    sub: string;
    toggle: string;
    toggleHelp: string;
    cols: { pattern: string; source: string; effect: string; hits: string };
    any: string;
    none: string;
    enable: string;
    disable: string;
    remove: string;
    resetRejections: string;
    resetDone: string;
    saved: string;
  };
}
