/**
 * Wording of the closing, « À vérifier », reports, report emails settings and
 * data exports (Phase 10). Read on the client through `useClosingTexts`
 * (T-016); dictionaries in i18n/v1/{fr,en,he}-closing.ts.
 */
import type { BlockKind, ClosedAs, ClosingKind, StepKey, StepState, WarningKind } from "@/domain/closing";
import type { QualityKind, ReviewCategory, ReviewSeverity } from "@/domain/quality";

export interface QualityParams {
  subject: string | null;
  count: number | null;
  date: string | null;
}

export interface ClosingTexts {
  states: Record<ClosingKind | "not-closable", string>;
  /** D-027: how a closed month is worded (statements required and reconciled, none required, undetermined, limitations). */
  closedAs: Record<ClosedAs, string>;
  notClosable: Record<"not-over" | "before-history" | "partial-history" | "historical", string>;
  /** D-048: « Revu — historique incomplet », for a month before active tracking — never a closing. */
  historyReview: {
    /** QA-FINAL-04: a historical month's page is its review, never a closing. */
    pageTitle: (month: string) => string;
    state: Record<"not-reviewed" | "reviewed" | "outdated", string>;
    title: string;
    help: string;
    notClosing: string;
    outdated: string;
    facts: {
      pending: (n: number) => string;
      unreconciled: (n: number) => string;
      residuals: (n: number) => string;
      unallocated: (n: number) => string;
      coverage: string;
      coverageMissing: (days: number) => string;
      outside: string;
      unknownBalances: string;
      estimatedBalances: string;
      none: string;
    };
    note: string;
    action: string;
    again: string;
    done: string;
    recorded: string;
    revision: (n: number, d: string) => string;
  };
  list: {
    title: string;
    sub: string;
    archive: string;
    cols: { month: string; state: string; closing: string; report: string; coverage: string };
    closedOn: (d: string) => string;
    confirmedOn: (d: string) => string;
    open: string;
    reportVersion: (n: number) => string;
    noReport: string;
  };
  page: {
    title: (month: string) => string;
    crumb: string;
    subOpen: string;
    subProgress: (d: string) => string;
    subClosed: (d: string) => string;
    start: string;
    startHelp: string;
    progress: string;
    progressNote: (done: number, total: number) => string;
    blocking: (n: number) => string;
    ready: string;
    legend: string;
    previous: string;
    next: string;
    acknowledge: string;
    withdraw: string;
    markReviewed: string;
    reviewed: string;
    unreview: string;
    open: string;
  };
  steps: Record<StepKey, string>;
  stepStates: Record<StepState, string>;
  /** UI-012: the three groups of the 18 steps. */
  stepGroups: Record<"preparation" | "confirmation" | "after", string>;
  blocks: Record<BlockKind, string>;
  warnings: Record<WarningKind, (p: { names: string; count: number; percent: number | null }) => string>;
  body: {
    sourcesNone: string;
    missingDays: (n: number) => string;
    unknownDays: (n: number) => string;
    covered: string;
    imports: string;
    coverage: (p: string) => string;
    coverageNone: string;
    /** REAL-047: days on which nobody knows whether a statement was required. */
    coverageUndetermined: (days: number) => string;
    unresolved: (n: number) => string;
    unreconciled: (n: number) => string;
    residuals: (n: number) => string;
    allReconciled: string;
    awaitingNone: string;
    awaitingDue: (d: string) => string;
    planned: string;
    balanceAt: (d: string) => string;
    declaredOn: (d: string) => string;
    balanceExact: (d: string) => string;
    balanceEstimated: (d: string) => string;
    balanceRecent: string;
    reliability: Record<"exact" | "complete" | "partial" | "unreliable" | "unknown", string>;
    declareMonthEnd: (d: string) => string;
    balanceHelp: string;
    savingsPending: (months: string) => string;
    missingBalance: string;
    declare: string;
    loanConfirmed: string;
    loanUnconfirmed: string;
    debtLast: (d: string | null) => string;
    noCommitments: string;
    criticalNone: string;
    warningsNone: string;
    acknowledgedOn: (d: string) => string;
    ackExplain: string;
    budgetsNone: string;
    budgetCols: { budget: string; budgeted: string; spent: string; state: string };
    over: string;
    respected: string;
    envelopesNone: string;
    carryPending: string;
    envelopeCols: { envelope: string; available: string; spent: string; rest: string; policy: string; effect: string };
    effects: { savings: string; carry: string; release: string; deduct: string; record: string; carryDeficit: string; none: string };
    virtual: string;
    resolution: string;
    resolutions: Record<"deduct_available" | "carry_deficit" | "record_only", string>;
    savingsKinds: { potential: [string, string]; allocated: [string, string]; actual: [string, string] };
    summaryRows: { income: string; gross: string; refunds: string; net: string; potential: string; principal: string; interestFees: string; netFlow: string; budgetBalance: string };
    notesPlaceholder: string;
    notesHelp: string;
    saveNotes: string;
    impossible: (steps: string) => string;
    toFinish: (steps: string) => string;
    limitations: (list: string) => string;
    impactStatus: string;
    impactEnvelopes: string;
    impactReport: string;
    impactAfter: string;
    impactNoRest: string;
    confirm: (month: string) => string;
    confirmTitle: (month: string) => string;
    confirmDescription: string;
    /** FIN-006: the outcome of a confirmation — a new version, or the version in force kept. */
    confirmed: (n: number) => string;
    confirmedUnchanged: (n: number) => string;
    reportAfter: string;
    emailOff: string;
    emailOn: (address: string | null, mode: string) => string;
    emailFailureNote: string;
    reportSettings: string;
    modes: { link: string; attachment: string };
  };
  closed: {
    full: string;
    noStatements: string;
    unverified: string;
    /** UI-014: the email summary on the closed month's page. */
    email: string;
    emailNone: string;
    emailHistory: string;
    limited: (n: number) => string;
    summary: string;
    reports: string;
    notes: string;
    versions: string;
    version: (n: number) => string;
    revalidate: string;
    revalidateHelp: string;
    reason: string;
    reasonPlaceholder: string;
    begin: string;
  };
  revalidate: {
    title: string;
    direct: string;
    dependent: string;
    changes: string;
    diff: string;
    diffCols: { item: string; before: string; after: string };
    figures: Record<string, string>;
    noDiff: string;
    sources: Record<string, string>;
    changeLine: (entity: string, action: string, origin: string) => string;
    limitations: string;
    notes: string;
    indicators: string;
  };
  reports: {
    title: string;
    sub: string;
    empty: string;
    cols: { month: string; version: string; language: string; status: string; generated: string; pages: string; email: string };
    status: Record<"queued" | "ready" | "failed", string>;
    current: string;
    archived: string;
    download: string;
    view: string;
    otherLanguage: string;
    generateIn: (lang: string) => string;
    retry: string;
    pages: (n: number) => string;
    languages: Record<"fr" | "en" | "he", string>;
    detailTitle: (month: string, v: number) => string;
    deliveries: string;
    noDeliveries: string;
    deliveryKinds: Record<"auto" | "revised" | "retry" | "manual", string>;
    deliveryStatus: Record<"queued" | "sending" | "sent" | "failed" | "blocked" | "unknown", string>;
    deliveryErrors: Record<string, string>;
    resend: string;
    retrySend: string;
    resendDone: string;
    generating: string;
    immutable: string;
    linkExpired: string;
    linkOpen: string;
  };
  review: {
    title: string;
    sub: (c: number, w: number, i: number) => string;
    all: string;
    severities: Record<ReviewSeverity, string>;
    categories: Record<ReviewCategory, string>;
    kinds: Record<QualityKind, (p: QualityParams) => string>;
    open: string;
    acknowledge: string;
    ackTitle: (title: string) => string;
    ackExplain: string;
    note: string;
    notePlaceholder: string;
    acknowledged: string;
    ackedOn: (d: string) => string;
    reopen: string;
    nothing: string;
    nothingText: string;
    notAckable: string;
    /** REAL-028: what an unexplained part of a card debit is made of, read against the card's statement. */
    parts: { pending: (n: number) => string; unlisted: string };
    elsewhere: string;
  };
  settings: {
    title: string;
    sub: string;
    recipient: string;
    address: string;
    sendLink: string;
    verified: string;
    pending: string;
    unverified: string;
    remove: string;
    linkSent: string;
    auto: string;
    autoHelp: string;
    mode: string;
    modes: { link: string; attachment: string };
    optIn: string;
    optInHelp: string;
    /** Subtitle of each email-content choice card (UI-002). */
    modeHelp: Record<"link" | "attachment", string>;
    language: string;
    sameAsApp: string;
    save: string;
    saved: string;
    providerNote: string;
    /** D-4: no email provider on this deployment. */
    mailOff: string;
    verifyTitle: string;
    verifyText: string;
    verifyButton: string;
    verifyDone: string;
    verifyFailed: string;
    mailErrors: Record<string, string>;
  };
  /** Settings › Historique des modifications (FW-18 / SET-19). */
  history: {
    sub: string;
    from: string;
    to: string;
    record: string;
    source: string;
    month: string;
    all: string;
    none: string;
    noneHelp: string;
    field: string;
    before: string;
    after: string;
    empty: string;
    yes: string;
    no: string;
    reason: string;
    months: string;
    closed: (m: string) => string;
    revalidate: (m: string) => string;
    older: string;
    origins: Record<"user" | "import" | "reconciliation" | "script" | "claude_cli" | "closing" | "restore", string>;
    entities: Record<string, string>;
    actions: Record<string, string>;
    /** Labels of the audited fields (QA11-11); an unknown field shows its technical name. */
    fields: Record<string, string>;
    /** Labels of coded values (operation kinds, payment methods, policies…). */
    values: Record<string, string>;
    line: (n: number) => string;
    more: (n: number) => string;
    technical: (n: number) => string;
    omitted: (n: number) => string;
  };
  /** Settings › Centre de données (SET-17). */
  hub: {
    sub: string;
    count: string;
    items: Record<"import" | "history" | "pending" | "review" | "duplicates" | "bulk" | "merges" | "closings" | "changes" | "exports", { title: string; help: string }>;
  };
  data: {
    title: string;
    sub: string;
    full: string;
    fullHelp: string;
    register: string;
    registerHelp: string;
    from: string;
    to: string;
    format: string;
    download: string;
    confirmTitle: string;
    confirmText: string;
    confirmCheck: string;
    confirmButton: string;
    formulaNote: string;
    /** Phase 11 (SET-20): analyses, products and prices. */
    more: string;
    moreHelp: string;
    /** UI-040: the export groups. */
    analysisPick: string;
    analysisPlaceholder: string;
    productsTitle: string;
    productsHelp: string;
    pricesTitle: string;
    pricesHelp: string;
    analysis: string;
    noAnalysis: string;
    downloadAnalysis: string;
    products: string;
    prices: string;
  };
}
