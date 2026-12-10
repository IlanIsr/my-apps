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
    /** D-045: accounts that have no statement at all. */
    outside: (names: string) => string;
    complete: string;
    partial: (pct: string) => string;
    none: string;
    missing: (from: string, to: string) => string;
    required: string;
    notRequired: string;
    noSources: string;
    total: string;
    statuses: Record<"complete" | "incomplete" | "undetermined" | "pending" | "unknown" | "not_applicable", string>;
    undeterminedHelp: string;
    addedOn: string;
    confirmStart: (day: string) => string;
    pastPeriod: string;
    pastFrom: string;
    pastTo: string;
    addPast: string;
    overlap: string;
    pendingLines: string;
    pendingLinesHelp: string;
    since: (from: string) => string;
    between: (from: string, to: string) => string;
    require: string;
    end: string;
    date: string;
    requireHelp: string;
    /** REAL-035: the six months shown, and the way to the others. */
    period: string;
    earlier: string;
    later: string;
    /** REAL-003 / REAL-004: what the statuses say, and what an imported statement does not say. */
    legend: string;
    importedBefore: (from: string, to: string) => string;
    prefill: string;
  };
  steps: Record<"file" | "source" | "period" | "header" | "columns" | "preview" | "classify" | "existing" | "review" | "impact" | "confirm" | "summary", string>;
  stepOf: (n: number, total: number) => string;
  next: string;
  back: string;
  file: {
    label: string;
    help: string;
    read: string;
    tooBig: string;
    sameFile: string;
    problems: Record<"file-size" | "file-rows" | "file-empty" | "file-unreadable" | "file-expanded", string>;
  };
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
  /** D-047: on a card statement, a transfer is cash withdrawn with the card. */
  cardWithdrawal: string;
  cardWithdrawalHelp: string;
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
    counterparty: string;
    nature: string;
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
    skip: string;
    skipHelp: string;
    manualSearch: string;
    manual: (date: string, amount: string) => string;
    manualNone: string;
    manualHelp: string;
    deferredBefore: string;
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
  /** Phase 11 (FW-09): statement lines left « later », reconciled one by one, side by side. */
  pendingLines: {
    title: string;
    help: string;
    /** REAL-033: the day of the operation on the statement — not the day of the import. */
    date: string;
    kindRead: string;
    kindGuess: (kind: string) => string;
    /** REAL-041: matching lines out of all. */
    count: (shown: number, total: number) => string;
    filters: Record<"charge" | "title" | "search" | "searchPlaceholder" | "source" | "any" | "from" | "to" | "min" | "max" | "sign" | "debit" | "credit" | "kind" | "reset" | "nothing", string>;
    /** REAL-037: back to the list, and on to the next line. */
    navLabel: string;
    back: string;
    position: (index: number, total: number) => string;
    outOfList: string;
    filtered: string;
    previous: string;
    next: string;
    /** REAL-036: the natures a line may become. */
    loanRepayment: string;
    loanProceeds: string;
    loan: string;
    loanPick: string;
    noLoan: string;
    principal: string;
    interest: string;
    fees: string;
    splitHelp: string;
    splitExact: string;
    splitLeft: string;
    splitUnknown: string;
    /** D-046: a loan payment recorded as the confirmed payment it is, before its split is known. */
    withoutSplit: string;
    withoutSplitHelp: string;
    interestEstimate: string;
    interestEstimateNote: string;
    proceedsHelp: string;
    transferTo: string;
    transferFrom: string;
    accountPick: string;
    noOtherAccount: string;
    original: string;
    originalPick: string;
    matchOnly: string;
    open: string;
    none: string;
    crumb: string;
    pageTitle: string;
    label: string;
    amount: string;
    line: string;
    source: string;
    charge: string;
    reference: string;
    details: string;
    category: string;
    raw: string;
    candidates: string;
    candidatesHelp: string;
    noCandidates: string;
    amountEqual: string;
    amountDifferent: string;
    days: string;
    evidence: Record<"alias" | "counterparty" | "nature" | "none" | "other", string>;
    strong: string;
    match: string;
    create: string;
    createHelp: string;
    kind: string;
    categoryPick: string;
    createButton: string;
    ignore: string;
    ignoreHelp: string;
    done: Record<"matched" | "created" | "ignored", string>;
    stale: string;
    limited: string;
  };
  detail: {
    lines: string;
    outcomes: Record<"matched" | "created" | "bill" | "bill_created" | "occurrence" | "already" | "ignored" | "later", string>;
    resolvedLater: string;
    openTx: string;
    /** REAL-039: the detail's own filter wording (the rest is shared with the pending lines). */
    filtersTitle: string;
    status: string;
    openPending: string;
    cols: { row: string; date: string; label: string; amount: string; kind: string; status: string; link: string };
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
