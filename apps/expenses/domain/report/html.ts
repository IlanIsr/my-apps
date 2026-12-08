/**
 * The monthly report document (IMPLEMENTATION_REFERENCE §3): six A4 pages
 * rendered from a frozen closing snapshot, in French, English or Hebrew
 * (RTL, amounts and card labels kept LTR). Deterministic: the same snapshot,
 * metadata, language and fonts always give the same HTML — the PDF is
 * printed from it once and archived.
 *
 * Print rules: CSS paged media (`@page` margin boxes carry the running
 * header, the confidentiality line, the generation date and « Page X sur
 * N »), every page section starts on a new sheet, long tables continue on
 * the next sheet with their header repeated, rows never split. Grayscale
 * safe: statuses carry a symbol and a word, estimates carry « ≈ ».
 * Self-contained: fonts come inlined (`fontCss`), no image, no script, no
 * external request — the renderer blocks any.
 *
 * Text the user typed (notes, revision reason, names) is escaped, rendered
 * as written with `dir="auto"`, never translated. Pure.
 */
import { type ClosingSnapshot, type Named, horizonNegatives } from "../closing-snapshot";
import { type WarningKind, closedAs, statementScope } from "../closing";
import type { MissingInput } from "../projection/engine";
import { commitmentDisplayName } from "../commitments";
import { potentialSavings } from "../savings";
import { type Locale, formatDay, formatMoney, formatMonth, formatPercent } from "../format";

export interface ReportTexts {
  frame: {
    title: string;
    statusFull: string;
    statusLimits: string;
    /** D-027: closed with no statement required (nothing reconciled, nothing claimed). */
    statusNoStatements: string;
    /** D-027: closed while the statement requirement is undetermined. */
    statusUnverified: string;
    revised: string;
    page: string;
    of: string;
    generated: string;
    at: string;
    closed: string;
    version: string;
    currency: string;
    confidential: string;
  };
  sections: Record<
    | "summary"
    | "observations"
    | "status"
    | "income"
    | "categories"
    | "merchants"
    | "payments"
    | "nature"
    | "budgets"
    | "envelopes"
    | "savings"
    | "position"
    | "loans"
    | "debts"
    | "installments"
    | "projections"
    | "quality",
    string
  >;
  kpi: { income: string; gross: string; refunds: string; net: string; budgetBalance: string; potentialSavings: string; netFlow: string; previous: (x: string) => string; deficit: string; surplus: string; ofIncome: string; rateNotApplicable: string; afterLoan: string; noBudget: string };
  col: {
    source: string;
    amount: string;
    category: string;
    month: string;
    previousMonth: string;
    netExpenses: string;
    merchant: string;
    otherMerchants: string;
    noMerchant: string;
    method: string;
    nature: string;
    fixed: string;
    variable: string;
    recurring: string;
    oneOff: string;
    personal: string;
    thirdParty: string;
    budget: string;
    budgeted: string;
    spent: string;
    remaining: string;
    previousPct: string;
    over: string;
    total: string;
    envelope: string;
    allocation: string;
    carried: string;
    used: string;
    rest: string;
    toSavings: string;
    carryOut: string;
    released: string;
    toReturn: string;
    account: string;
    type: string;
    declared: string;
    date: string;
    notDeclared: string;
    loan: string;
    outstanding: string;
    principalRepaid: string;
    interest: string;
    fees: string;
    monthly: string;
    expectedEnd: string;
    direction: string;
    iOwe: string;
    owedToMe: string;
    horizon: string;
    projected: string;
    lowPoint: string;
    negative: string;
    noneAtMonthEnd: string;
    months: (n: number) => string;
    adjDate: string;
    adjItem: string;
    before: string;
    after: string;
    reason: string;
  };
  savings: { potential: [string, string]; allocated: [string, string]; transfers: [string, string]; declared: [string, (date: string) => string]; estimated: [string, (date: string) => string] };
  /** Month-end balances (schema 2, D-025) and the freshness of debts / loans. */
  balance: {
    monthEnd: string;
    basis: string;
    declaredFor: (d: string) => string;
    estimatedFrom: (d: string) => string;
    reliability: Record<"exact" | "complete" | "partial" | "unreliable" | "unknown", string>;
    estimatedCount: (n: number) => string;
    stale: (d: string | null) => string;
    attention: (d: string) => string;
  };
  position: { liquidity: string; cash: string; savings: string; receivables: string; debt: string; net: string; netSub: string; undeclared: (n: number) => string };
  rps: {
    over: (names: string) => string;
    allOk: string;
    noBudgets: string;
    trendUp: (x: string, month: string) => string;
    trendDown: (x: string, month: string) => string;
    trendFlat: (month: string) => string;
    noTrend: (start: string | null) => string;
    rate: (p: string) => string;
    covFull: string;
    covNone: string;
    covPartial: (p: string) => string;
    lim: (n: number, page: number) => string;
    noLim: string;
    revised: (reason: string | null) => string;
    rev: string;
    /** QA11-08: the label of an instalment purchase named by the system (« Achat en plusieurs fois »). */
  installmentLabel: string;
    /** `start` / `variable` null = unknown: each language words it in agreement and drops « per month » (I18N-002). */
    proj: (p: { scenario: string; start: string | null; date: string; income: string; variable: string | null; loans: string }) => string;
    startPartial: string;
    est: string;
    miss: (n: number) => string;
    endings: (list: string) => string;
    asOf: (date: string) => string;
    coverage: (p: string) => string;
  };
  payments: Record<"cash" | "bank" | "cibus" | "other", string>;
  accountTypes: Record<string, string>;
  scenarios: Record<string, string>;
  reliability: Record<string, string>;
  limitations: Record<WarningKind, string>;
  limitationLine: (title: string, detail: string, at: string) => string;
  noLimitations: string;
  adjustments: { title: string; transactionUpdate: string; transactionDelete: string; balanceCorrection: string };
  notesTitle: string;
  noNotes: string;
  limitationsTitle: string;
  special: { none: string; reimbursement: string; unknown: string; estimated: string };
  /** D-027: statement applicability, reconciliation completeness and financial validation, each stated apart. */
  indicators: {
    statements: string;
    reconciliation: string;
    validation: string;
    accounts: string;
    stNone: string;
    stFull: string;
    stPartial: (p: string) => string;
    stUnknown: (days: number) => string;
    recNone: string;
    recFull: string;
    recOpen: (operations: number, lines: number) => string;
    valClean: string;
    valLimited: (n: number, page: number) => string;
    noAccounts: string;
    accountsUnknown: (n: number) => string;
    accountsKnown: string;
  };
  /** D-027 (PDF-001 / PDF-002): explicit empty states — none, unknown and not applicable stay distinct. */
  empty: {
    income: string;
    expenses: string;
    merchants: string;
    payments: string;
    envelopes: string;
    accounts: string;
    commitments: string;
    projection: string;
    notApplicable: string;
    noEnd: string;
    noReason: string;
  };
  /** D-027 (FIN-003): negative periods — never « none » when the projection could not be computed. */
  negatives: { none: string; unknown: string; partial: (months: string) => string; alsoUnknown: (months: string) => string };
  /** D-027 (PDF-004): what the projection lacks or assumes, item by item. */
  missing: { title: string; item: (m: MissingInput, money: (a: number) => string) => string };
}

export interface ReportMeta {
  revision: number;
  quality: "reconciled" | "limited";
  confirmedAt: string;
  generatedAt: string;
  reason: string | null;
}

export interface ReportInput {
  snapshot: ClosingSnapshot;
  meta: ReportMeta;
  locale: Locale;
  t: ReportTexts;
  /** Default category names in the report language (key → name). */
  categoryNames: Record<string, string>;
  /** `@font-face` rules with inlined fonts (empty for the on-screen preview). */
  fontCss: string;
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]!);
/**
 * Symbols the bundled fonts do not have (≈ ● ◐ ↻ ▲) are drawn as inline SVG:
 * a glyph missing from IBM Plex would fall back to whatever fonts the
 * printing machine has (none on Vercel). The document never depends on
 * them — the PDF tests check that only IBM Plex fonts are embedded.
 */
const svg = (body: string, label: string) => `<svg class="rp-sym" viewBox="0 0 10 10" role="img" aria-label="${label}">${body}</svg>`;
const SYMBOLS: Record<string, string> = {
  "≈": svg(`<path d="M1.2 3.9c1.3-1.2 2.5-1.2 3.8 0s2.5 1.2 3.8 0M1.2 7c1.3-1.2 2.5-1.2 3.8 0s2.5 1.2 3.8 0" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>`, "≈"),
  "●": svg(`<circle cx="5" cy="5" r="3.6" fill="currentColor"/>`, "●"),
  "◐": svg(`<circle cx="5" cy="5" r="3.2" fill="none" stroke="currentColor" stroke-width="1"/><path d="M5 1.8a3.2 3.2 0 0 0 0 6.4z" fill="currentColor"/>`, "◐"),
  "↻": svg(`<path d="M8 5a3 3 0 1 1-.9-2.1" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/><path d="M7.9 1.2v2.2H5.7" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>`, "↻"),
  "▲": svg(`<path d="M5 1.6 9 8.4H1z" fill="currentColor"/>`, "▲"),
};
/** Escaped body text, symbols drawn (never for an attribute: use `esc`). */
const bodyText = (s: string) => esc(s).replace(/[≈●◐↻▲]/g, (c) => SYMBOLS[c]!);
/** A CSS string literal (margin-box contents). */
const cssStr = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\n\r]+/g, " ")}"`;

export function renderReport(input: ReportInput): string {
  // (every text of the document body goes through bodyText)
  const esc = bodyText;
  const { snapshot: s, meta, locale, t } = input;
  const dir = locale === "he" ? "rtl" : "ltr";
  const day = (d: string) => formatDay(d, locale, { today: d, year: true });
  const time = (iso: string) => {
    const d = new Date(iso);
    return { date: day(iso.slice(0, 10)), hm: new Intl.DateTimeFormat(locale === "he" ? "he-IL" : locale === "fr" ? "fr-FR" : "en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" }).format(d) };
  };
  const monthLabel = formatMonth(s.month, locale);
  const money = (a: number | null | undefined, o: { est?: boolean; sign?: boolean; unknown?: string } = {}) =>
    a === null || a === undefined
      ? `<span class="rp-unk">${esc(o.unknown ?? t.special.unknown)}</span>`
      : `<span class="rp-amt${a < 0 ? " rp-neg" : ""}${o.est ? " rp-est" : ""}">${o.est ? `${esc("≈")} ` : ""}${esc(formatMoney(a, locale, { sign: o.sign ? "always" : "auto" }))}</span>`;
  const pct = (r: number) => esc(formatPercent(r, locale));
  const named = (n: Named) => {
    if (n.name) return `<bdi dir="auto">${esc(n.name)}</bdi>`;
    if (n.key === "#none") return esc(t.special.none);
    if (n.key === "#reimbursement") return esc(t.special.reimbursement);
    return esc((n.key && input.categoryNames[n.key]) || t.special.unknown);
  };
  // QA11-08: a commitment name the system generated is written in the report's language (installments, loans, debts,
  // projection endings — snapshots frozen before the correction included); a name the user typed stays as typed
  const installmentName = (name: string) => {
    const d = commitmentDisplayName(name, t.rps.installmentLabel, (iso) => day(iso));
    return d.system ? esc(d.text) : user(name);
  };
  const user = (x: string) => `<bdi dir="auto">${esc(x)}</bdi>`;
  const gen = time(meta.generatedAt);
  // (Hebrew « ב־ » attaches to the next word)
  /** « label : value » — French puts a (narrow no-break) space before the colon, English and Hebrew do not. */
  const colon = locale === "fr" ? "\u202f:" : ":";
  const join = (a: string, b: string) => (a.endsWith("־") ? `${a}${b}` : `${a} ${b}`);
  const closed = time(meta.confirmedAt);
  const revised = meta.revision > 1;
  // D-027: « entièrement rapproché » only when statements were required (and all reconciled, else limited)
  const scope = statementScope(s.indicators.coverage);
  const as = closedAs(meta.quality, scope);
  const statusWord = { reconciled: `● ${t.frame.statusFull}`, "no-statements": `● ${t.frame.statusNoStatements}`, unverified: `◐ ${t.frame.statusUnverified}`, limited: `◐ ${t.frame.statusLimits}` }[as];
  const statusBadge = `<span class="rp-status rp-status--${as === "limited" || as === "unverified" ? "limits" : "full"}">${esc(statusWord)}</span>${
    revised ? `<span class="rp-status rp-status--rev">${esc("↻")} ${esc(t.frame.revised)} · v${meta.revision}</span>` : ""
  }`;
  const page = (n: number, body: string) => `<section class="rp-page" data-page="${n}"><div class="rp-body">${body}</div></section>`;
  const sec = (title: string, body: string, cls = "") => `<div class="rp-sec ${cls}"><h2>${esc(title)}</h2>${body}</div>`;
  const table = (head: string[], rows: string[], foot?: string, cls = "") =>
    `<table class="rp-t ${cls}"><thead><tr>${head.map((h, i) => `<th${i ? ' class="rp-n"' : ""}>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody>${foot ? `<tfoot>${foot}</tfoot>` : ""}</table>`;
  const td = (x: string, n = false) => `<td${n ? ' class="rp-n"' : ""}>${x}</td>`;
  const kpi = (l: string, v: string, m = "") => `<div class="rp-kpi"><span class="rp-kpi__l">${esc(l)}</span><span class="rp-kpi__v">${v}</span>${m ? `<span class="rp-kpi__m">${m}</span>` : ""}</div>`;
  const f = s.figures;
  /** Not applicable (e.g. no comparable period) — distinct from unknown and from zero. */
  const na = `<span class="rp-unk">${esc(t.empty.notApplicable)}</span>`;

  // ── page 1: summary
  const top = s.budgets.filter((b) => !b.child);
  const over = top.filter((b) => b.over);
  const observations: string[] = [];
  observations.push(top.length === 0 ? esc(t.rps.noBudgets) : over.length ? t.rps.over(over.map((b) => named(b)).join(", ")) : esc(t.rps.allOk));
  if (s.previous) {
    const d = f.net - s.previous.net;
    const pm = formatMonth(s.previous.month, locale);
    observations.push(d > 0 ? t.rps.trendUp(money(d), esc(pm)) : d < 0 ? t.rps.trendDown(money(-d), esc(pm)) : t.rps.trendFlat(esc(pm)));
  } else observations.push(esc(t.rps.noTrend(s.historyStart ? day(s.historyStart) : null)));
  // canonical potential savings: the amount always, its rate only with income (D-027)
  const savingsK = potentialSavings(f.income, f.net);
  if (savingsK.rate !== null) observations.push(esc(t.rps.rate(formatPercent(savingsK.rate, locale))));
  const cov = s.indicators.coverage.ratio;
  const rec = s.indicators.reconciliation;
  const covPct = cov === null ? null : formatPercent(Math.floor(cov * 100) / 100, locale);
  const stLine = scope === "none" ? t.indicators.stNone : scope === "unknown" ? t.indicators.stUnknown(s.indicators.coverage.unknown) : cov !== null && cov >= 1 ? t.indicators.stFull : t.indicators.stPartial(covPct ?? "");
  const recLine = scope === "none" ? t.indicators.recNone : rec.unreconciled || rec.unresolvedLines ? t.indicators.recOpen(rec.unreconciled, rec.unresolvedLines) : t.indicators.recFull;
  const undeclaredAccounts = s.accounts.filter((a) => a.liquid && (a.basis ? a.basis === "unknown" : !a.declared)).length;
  const accLine = !s.accounts.length ? t.indicators.noAccounts : undeclaredAccounts ? t.indicators.accountsUnknown(undeclaredAccounts) : t.indicators.accountsKnown;
  observations.push(esc(cov === null ? t.rps.covNone : cov >= 1 ? t.rps.covFull : t.rps.covPartial(formatPercent(Math.floor(cov * 100) / 100, locale))));
  const p1 =
    `<div class="rp-cover"><div class="rp-cover__t">${esc(t.frame.title)}</div><div class="rp-cover__m">${esc(monthLabel)}</div><div class="rp-cover__meta">${statusBadge}<span>${esc(join(t.frame.closed, closed.date))}</span><span>${esc(join(t.frame.generated, gen.date))} ${esc(t.frame.at)} ${esc(gen.hm)}</span><span>${esc(t.frame.version)} ${meta.revision}</span><span>${esc(t.frame.currency)}</span></div></div>` +
    sec(
      t.sections.summary,
      `<div class="rp-kpis">${kpi(t.kpi.income, money(f.income))}${kpi(t.kpi.gross, money(f.gross))}${kpi(t.kpi.refunds, money(f.refunds))}${kpi(t.kpi.net, money(f.net), s.previous ? esc(t.kpi.previous(formatMoney(s.previous.net, locale))) : "")}</div>` +
        `<div class="rp-kpis rp-kpis--3">${kpi(t.kpi.budgetBalance, f.budgetBalance === null ? `<span class="rp-unk">${esc(t.kpi.noBudget)}</span>` : money(f.budgetBalance, { sign: true }), f.budgetBalance === null ? "" : esc(f.budgetBalance < 0 ? t.kpi.deficit : t.kpi.surplus))}${kpi(
          t.kpi.potentialSavings,
          money(f.potentialSavings, { sign: true }),
          savingsK.rate === null ? esc(t.kpi.rateNotApplicable) : `${pct(savingsK.rate)} ${esc(t.kpi.ofIncome)}`,
        )}${kpi(t.kpi.netFlow, money(f.netFlow, { sign: true }), esc(t.kpi.afterLoan))}</div>`,
    ) +
    sec(t.sections.observations, `<ul class="rp-list">${observations.map((o) => `<li>${o}</li>`).join("")}</ul>`) +
    sec(
      t.sections.status,
      `<p>${statusBadge}</p>` +
        `<dl class="rp-ind">` +
        `<dt>${esc(t.indicators.statements)}</dt><dd>${esc(stLine)}</dd>` +
        `<dt>${esc(t.indicators.reconciliation)}</dt><dd>${esc(recLine)}</dd>` +
        `<dt>${esc(t.indicators.validation)}</dt><dd>${esc(s.limitations.length ? t.indicators.valLimited(s.limitations.length, 6) : t.indicators.valClean)}</dd>` +
        `<dt>${esc(t.indicators.accounts)}</dt><dd>${esc(accLine)}</dd>` +
        `</dl>` +
        `${revised ? `<p><b>${esc(t.frame.revised)}</b> : ${meta.reason ? user(meta.reason) : esc(t.empty.noReason)}. ${esc(t.rps.rev)}</p>` : ""}`,
    );

  // ── page 2: income and expenses by category
  const maxCat = Math.max(1, ...s.categories.map((c) => Math.abs(c.amount)));
  const bar = (a: number, max: number) => `<span class="rp-bar" aria-hidden="true"><span style="width:${Math.round((Math.max(0, a) / max) * 100)}%"></span></span>`;
  const catRows = s.categories.flatMap((c) => [
    `<tr class="rp-cat">${td(named(c))}${td(bar(c.amount, maxCat))}${td(money(c.amount), true)}${td(c.previous === null ? na : money(c.previous), true)}</tr>`,
    ...c.children.map((x) => `<tr class="rp-sub">${td(named(x))}${td("")}${td(money(x.amount), true)}${td(x.previous === null ? na : money(x.previous), true)}</tr>`),
  ]);
  const prevTotal = s.categories.every((c) => c.previous !== null) && s.categories.length ? s.categories.reduce((a, c) => a + c.previous!, 0) : null;
  const p2 =
    sec(t.sections.income, s.income.length ? table([t.col.source, t.col.amount], s.income.map((i) => `<tr>${td(named(i))}${td(money(i.amount), true)}</tr>`), `<tr>${td(esc(t.col.total))}${td(money(f.income), true)}</tr>`, "rp-half") : `<p class="rp-muted">${esc(t.empty.income)}</p>`) +
    sec(
      t.sections.categories,
      s.categories.length
        ? table([t.col.category, "", monthLabel, t.col.previousMonth], catRows, `<tr>${td(esc(t.col.netExpenses))}${td("")}${td(money(f.net), true)}${td(prevTotal === null ? na : money(prevTotal), true)}</tr>`)
        : `<p class="rp-muted">${esc(t.empty.expenses)}</p>`,
    );

  // ── page 3: merchants, payments, nature
  const paymentLabel = (p: ClosingSnapshot["payments"][number]) => (p.kind === "card" || p.kind === "method" ? `<bdi dir="ltr">${esc(p.name ?? t.special.unknown)}</bdi>` : esc(t.payments[p.kind as keyof ReportTexts["payments"]] ?? t.payments.other));
  const sumRow = (a: number) => `<tr>${td(esc(t.col.total))}${td(money(a), true)}</tr>`;
  const p3 =
    `<div class="rp-cols">` +
    sec(t.sections.merchants, s.merchants.length ? table([t.col.merchant, t.col.amount], s.merchants.map((m) => `<tr>${td(m.name === "#others" ? esc(t.col.otherMerchants) : m.name ? user(m.name) : esc(t.col.noMerchant))}${td(money(m.amount), true)}</tr>`), sumRow(s.merchants.reduce((a, m) => a + m.amount, 0))) : `<p class="rp-muted">${esc(t.empty.merchants)}</p>`) +
    sec(t.sections.payments, s.payments.length ? table([t.col.method, t.col.amount], s.payments.map((p) => `<tr>${td(paymentLabel(p))}${td(money(p.amount), true)}</tr>`), sumRow(s.payments.reduce((a, p) => a + p.amount, 0))) : `<p class="rp-muted">${esc(t.empty.payments)}</p>`) +
    `</div>` +
    sec(
      t.sections.nature,
      table(
        [t.col.nature, t.col.amount],
        [
          [t.col.fixed, s.nature.fixed],
          [t.col.variable, s.nature.variable],
          [t.col.recurring, s.nature.recurring],
          [t.col.oneOff, s.nature.oneOff],
          [t.col.personal, s.nature.personal],
          [t.col.thirdParty, s.nature.thirdParty],
        ].map(([l, a]) => `<tr>${td(esc(l as string))}${td(money(a as number), true)}</tr>`),
        undefined,
        "rp-half",
      ),
    );

  // ── page 4: budgets, envelopes, savings
  const budgetRows = s.budgets.map(
    (b) =>
      `<tr class="${b.child ? "rp-sub" : "rp-cat"}${b.over ? " rp-over" : ""}">${td(named(b) + (b.over ? ` <span class="rp-tag">${esc("▲")} ${esc(t.col.over)}</span>` : ""))}${td(money(b.budgeted), true)}${td(money(b.spent), true)}${td(money(b.remaining), true)}${td(b.previousRatio === null || !Number.isFinite(b.previousRatio) ? na : pct(b.previousRatio), true)}</tr>`,
  );
  const env = s.envelopes;
  const envRows = env.map((e) => `<tr>${td(user(e.name))}${[e.allocation, e.carriedIn, e.spent, e.rest, e.toSavings, e.carryOut, e.released, e.toReturn].map((a) => td(money(a), true)).join("")}</tr>`);
  const p4 =
    sec(
      t.sections.budgets,
      s.budgets.length
        ? table([t.col.budget, t.col.budgeted, t.col.spent, t.col.remaining, t.col.previousPct], budgetRows, `<tr>${td(esc(t.col.total))}${td(money(top.reduce((a, b) => a + b.budgeted, 0)), true)}${td(money(top.reduce((a, b) => a + b.spent, 0)), true)}${td(money(top.reduce((a, b) => a + b.remaining, 0)), true)}${td("")}</tr>`)
        : `<p class="rp-muted">${esc(t.rps.noBudgets)}</p>`,
    ) +
    sec(t.sections.envelopes, env.length ? table([t.col.envelope, t.col.allocation, t.col.carried, t.col.used, t.col.rest, t.col.toSavings, t.col.carryOut, t.col.released, t.col.toReturn], envRows, undefined, "rp-small") : `<p class="rp-muted">${esc(t.empty.envelopes)}</p>`) +
    sec(
      t.sections.savings,
      table(
        [t.col.nature, t.col.amount, ""],
        [
          `<tr>${td(esc(t.savings.potential[0]))}${td(money(s.savings.potential), true)}${td(`<span class="rp-muted">${esc(t.savings.potential[1])}</span>`)}</tr>`,
          `<tr>${td(esc(t.savings.allocated[0]))}${td(money(s.savings.allocated), true)}${td(`<span class="rp-muted">${esc(t.savings.allocated[1])}</span>`)}</tr>`,
          `<tr>${td(esc(t.savings.transfers[0]))}${td(money(s.savings.transfers), true)}${td(`<span class="rp-muted">${esc(t.savings.transfers[1])}</span>`)}</tr>`,
          `<tr>${td(esc((s.savings.declared?.estimated ? t.savings.estimated : t.savings.declared)[0]))}${td(money(s.savings.declared?.amount ?? null, { unknown: t.col.notDeclared }), true)}${td(s.savings.declared ? `<span class="rp-muted">${esc((s.savings.declared.estimated ? t.savings.estimated : t.savings.declared)[1](day(s.savings.declared.date)))}</span>` : "")}</tr>`,
        ],
      ),
    );

  // ── page 5: position and commitments
  const ps = s.position;
  const p5 =
    sec(
      t.sections.position,
      // schema 2 (D-025): the month-end value and its basis; schema 1: the latest declaration, as it was rendered then
      (!s.accounts.length
        ? `<p class="rp-muted">${esc(t.empty.accounts)}</p>`
        : s.accounts.some((a) => a.basis)
        ? table(
            [t.col.account, t.col.type, t.balance.monthEnd, t.balance.basis],
            s.accounts.map((a) => {
              const basis =
                a.basis === "declared" && a.declared
                  ? t.balance.declaredFor(day(a.declared.date))
                  : a.basis === "estimated" && a.declared
                    ? `${t.balance.estimatedFrom(day(a.declared.date))} · ${t.balance.reliability[a.reliability ?? "unknown"]}`
                    : t.col.notDeclared;
              return `<tr>${td(user(a.name))}${td(esc(t.accountTypes[a.type] ?? a.type))}${td(money(a.amount ?? null, { unknown: t.col.notDeclared }), true)}${td(`<span class="rp-muted">${esc(basis)}</span>`)}</tr>`;
            }),
          )
        : table([t.col.account, t.col.type, t.col.declared, t.col.date], s.accounts.map((a) => `<tr>${td(user(a.name))}${td(esc(t.accountTypes[a.type] ?? a.type))}${td(money(a.declared?.amount ?? null, { unknown: t.col.notDeclared }), true)}${td(a.declared ? esc(day(a.declared.date)) : esc(t.col.notDeclared), true)}</tr>`))) +
        `<div class="rp-kpis rp-kpis--3">${kpi(t.position.liquidity, money(ps.liquidity), [ps.undeclared ? t.position.undeclared(ps.undeclared) : "", ps.estimated ? t.balance.estimatedCount(ps.estimated) : ""].filter(Boolean).map(esc).join(" · "))}${kpi(t.position.cash, money(ps.cash))}${kpi(t.position.savings, money(ps.savings))}${kpi(t.position.receivables, money(ps.receivables))}${kpi(t.position.debt, money(ps.debt))}${kpi(t.position.net, money(ps.net, { sign: true }), esc(t.position.netSub))}</div>`,
    ) +
    sec(
      t.sections.loans,
      (s.loans.length
        ? table(
            [t.col.loan, t.col.outstanding, t.col.principalRepaid, t.col.interest, t.col.fees, t.col.monthly, t.col.expectedEnd],
            s.loans.map(
              (l) =>
                `<tr>${td(installmentName(l.name) + (l.rate !== null ? `<div class="rp-muted">${esc(formatPercent(l.rate / 1_000_000, locale))}</div>` : ""))}${td(money(l.outstanding) + (l.freshness === "old" || l.freshness === "never" ? `<div class="rp-muted">${esc(t.balance.stale(l.outstandingDate ? day(l.outstandingDate) : null))}</div>` : l.outstandingDate ? `<div class="rp-muted">${esc(day(l.outstandingDate))}</div>` : ""), true)}${td(money(l.principal), true)}${td(money(l.interest), true)}${td(money(l.fees), true)}${td(money(l.monthly), true)}${td(l.end ? esc(day(l.end)) : esc(t.empty.noEnd), true)}</tr>`,
            ),
          )
        : "") +
        (s.debts.length ? table([t.sections.debts, t.col.direction, t.col.outstanding, t.col.expectedEnd], s.debts.map((d) => `<tr>${td(installmentName(d.name))}${td(esc(d.direction === "owe" ? t.col.iOwe : t.col.owedToMe))}${td(money(d.outstanding) + (d.freshness === "old" || d.freshness === "never" ? `<div class="rp-muted">${esc(t.balance.stale(d.asOf ? day(d.asOf) : null))}</div>` : d.freshness === "attention" && d.asOf ? `<div class="rp-muted">${esc(t.balance.attention(day(d.asOf)))}</div>` : ""), true)}${td(d.end ? esc(day(d.end)) : esc(t.empty.noEnd), true)}</tr>`)) : "") +
        (s.installments.length ? table([t.sections.installments, t.col.total, t.col.outstanding, t.col.expectedEnd], s.installments.map((i) => `<tr>${td(installmentName(i.name))}${td(money(i.total), true)}${td(money(i.remaining), true)}${td(i.end ? esc(day(i.end)) : esc(t.empty.noEnd), true)}</tr>`)) : "") +
        (!s.loans.length && !s.debts.length && !s.installments.length ? `<p class="rp-muted">${esc(t.empty.commitments)}</p>` : ""),
    );

  // ── page 6: projections, data quality and notes
  const pr = s.projection;
  const months = (ms: string[]) => ms.map((m) => formatMonth(m, locale)).join(", ");
  // D-027: an empty list of negative months proves nothing when the balance could not be computed
  const negCell = (h: NonNullable<typeof pr>["horizons"][number]) => {
    const n = horizonNegatives(h);
    if (n.status === "some") return `${esc("▲")} ${esc(months(n.months))}${n.unknownMonths.length ? `<div class="rp-muted">${esc(t.negatives.alsoUnknown(months(n.unknownMonths)))}</div>` : ""}`;
    if (n.status === "none") return esc(t.negatives.none);
    if (n.status === "partial") return `<span class="rp-unk">${esc(t.negatives.partial(months(n.unknownMonths)))}</span>`;
    return `<span class="rp-unk">${esc(t.negatives.unknown)}</span>`;
  };
  const missingList = pr?.missingInputs?.length ? `<h3>${esc(t.missing.title)}</h3><ul class="rp-list">${pr.missingInputs.map((m) => `<li>${esc(t.missing.item(m, (a) => formatMoney(a, locale)))}</li>`).join("")}</ul>` : "";
  const projSec = pr
    ? `<p>${esc(
        t.rps.proj({
          scenario: t.scenarios[pr.scenario] ?? pr.scenario,
          start: pr.start === null ? null : formatMoney(pr.start, locale),
          date: day(pr.asOf),
          income: formatMoney(pr.income, locale),
          variable: pr.variable === null ? null : `≈ ${formatMoney(pr.variable, locale)}`,
          loans: formatMoney(pr.loans, locale),
        }),
      )}${pr.startComplete ? "" : ` ${esc(t.rps.startPartial)}`}</p>` +
      table(
        [t.col.horizon, t.col.projected, t.col.lowPoint, t.col.negative],
        pr.horizons.map(
          (h) =>
            // QA11-09: the horizon never breaks inside « 3 mois / חודשים »; the negative-period cell is text (wraps), not a figure
            `<tr><td class="rp-nw">${esc(t.col.months(h.months))}</td>${td(money(h.end, { est: true }), true)}${td(money(h.low, { est: true }) + (h.lowMonth ? `<div class="rp-muted">${esc(formatMonth(h.lowMonth, locale))}</div>` : ""), true)}${td(negCell(h))}</tr>`,
        ),
      ) +
      `<p class="rp-muted">${esc(t.rps.asOf(day(pr.asOf)))} ${esc(t.rps.est)} ${pr.missing ? esc(t.rps.miss(pr.missing)) : ""} ${pr.endings.length ? esc(t.rps.endings(pr.endings.map((e) => `${commitmentDisplayName(e.name, t.rps.installmentLabel, (iso) => day(iso)).text} (${formatMonth(e.date.slice(0, 7), locale)})`).join(", "))) : ""} · ${esc(t.reliability[pr.reliability] ?? pr.reliability)}</p>` +
      missingList
    : `<p class="rp-muted">${esc(t.empty.projection)}</p>`;
  const limitationText = (l: ClosingSnapshot["limitations"][number]) => {
    const parts: string[] = [];
    if (l.names.length && l.kind !== "review-warnings") parts.push(l.names.join(", "));
    if (l.percent !== null) parts.push(formatPercent(l.percent / 100, locale));
    else if (l.count && !l.names.length) parts.push(String(l.count));
    if (l.amount !== null && l.amount !== 0) parts.push(formatMoney(l.amount, locale));
    return t.limitationLine(t.limitations[l.kind], parts.join(" · "), l.at ? day(l.at.slice(0, 10)) : "—");
  };
  const adjLabel = (a: ClosingSnapshot["adjustments"][number]) => (a.entity === "account" ? t.adjustments.balanceCorrection : a.action === "delete" ? t.adjustments.transactionDelete : t.adjustments.transactionUpdate);
  const p6 =
    sec(t.sections.projections, projSec) +
    sec(
      t.sections.quality,
      `<p>${esc(t.indicators.statements)}${colon} ${esc(stLine)} · ${esc(t.indicators.reconciliation)}${colon} ${esc(recLine)}</p>` +
        `<h3>${esc(t.limitationsTitle)}</h3>` +
        (s.limitations.length ? `<ul class="rp-list">${s.limitations.map((l) => `<li>${esc(limitationText(l))}</li>`).join("")}</ul>` : `<p>${esc(t.noLimitations)}</p>`) +
        (s.adjustments.length
          ? `<h3>${esc(t.adjustments.title)}</h3>` +
            table(
              [t.col.adjDate, t.col.adjItem, t.col.before, t.col.after, t.col.reason],
              s.adjustments.map((a) => `<tr>${td(esc(day(a.at.slice(0, 10))))}${td(esc(adjLabel(a)))}${td(money(a.before), true)}${td(a.action === "delete" ? na : money(a.after), true)}${td(a.reason ? user(a.reason) : esc(t.empty.noReason))}</tr>`),
              undefined,
              "rp-small",
            )
          : "") +
        `<h3>${esc(t.notesTitle)}</h3>${s.notes ? `<div class="rp-notes" dir="auto">${esc(s.notes)}</div>` : `<p>${esc(t.noNotes)}</p>`}`,
    );

  const head = `${t.frame.title} · ${monthLabel}`;
  const css = REPORT_CSS.replace("/*@PAGE*/", `@top-left { content: ${cssStr(`Expenses · ${head}`)}; } @top-right { content: ${cssStr(`${t.frame.version} ${meta.revision}`)}; } @bottom-left { content: ${cssStr(t.frame.confidential)}; } @bottom-center { content: ${cssStr(`${join(t.frame.generated, gen.date)} ${t.frame.at} ${gen.hm}`)}; } @bottom-right { content: ${cssStr(`${t.frame.page} `)} counter(page) ${cssStr(` ${t.frame.of} `)} counter(pages); }`);
  return `<!doctype html><html lang="${locale}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(`Expenses · ${head}`)}</title><style>${input.fontCss}${css}</style></head><body><main class="rp-doc" lang="${locale}" dir="${dir}">${[p1, p2, p3, p4, p5, p6].map((b, i) => page(i + 1, b)).join("")}</main></body></html>`;
}

/** Print stylesheet (design report.css, adapted to paged media). */
export const REPORT_CSS = `
@page { size: A4; margin: 17mm 15mm 15mm; /*@PAGE*/
  @top-left { font: 400 7.5pt/1.2 "IBM Plex Sans", "IBM Plex Sans Hebrew", sans-serif; color: #4f5956; }
}
@page { @top-right { font: 400 7.5pt/1.2 "IBM Plex Sans", "IBM Plex Sans Hebrew", sans-serif; color: #4f5956; } @bottom-left { font: 400 7pt/1.2 "IBM Plex Sans", "IBM Plex Sans Hebrew", sans-serif; color: #4f5956; } @bottom-center { font: 400 7pt/1.2 "IBM Plex Sans", "IBM Plex Sans Hebrew", sans-serif; color: #4f5956; } @bottom-right { font: 400 7pt/1.2 "IBM Plex Sans", "IBM Plex Sans Hebrew", sans-serif; color: #4f5956; } }
* { box-sizing: border-box; }
html, body { margin: 0; background: #fff; }
.rp-doc { --rp-ink: #17211f; --rp-muted: #4f5956; --rp-line: #d9d6cc; --rp-soft: #f3f1ea; --rp-brand: #0e5e57; color: var(--rp-ink); font: 400 9.5pt/1.42 "IBM Plex Sans", "IBM Plex Sans Hebrew", sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp-doc[lang="he"] { font-family: "IBM Plex Sans Hebrew", "IBM Plex Sans", sans-serif; }
.rp-page { break-before: page; }
.rp-page:first-child { break-before: auto; }
.rp-body { display: flex; flex-direction: column; gap: 5mm; }
@media screen { .rp-doc { max-width: 210mm; margin: 0 auto; padding: 12mm 15mm; } .rp-page { border-bottom: 1px dashed var(--rp-line); padding-bottom: 8mm; margin-bottom: 8mm; } }
.rp-cover { padding: 0 0 5mm; border-bottom: 1.5pt solid var(--rp-brand); }
.rp-cover__t { font-size: 10pt; color: var(--rp-muted); text-transform: uppercase; letter-spacing: .06em; }
.rp-cover__m { font-size: 22pt; font-weight: 600; line-height: 1.15; margin: 2mm 0 3mm; }
.rp-cover__meta { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: center; font-size: 8.5pt; color: var(--rp-muted); }
.rp-status { display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px; border: 1pt solid currentColor; border-radius: 999px; font-weight: 600; font-size: 8.5pt; }
.rp-status--full { color: #0b6b5e; } .rp-status--limits { color: #8a5800; } .rp-status--rev { color: #45608a; margin-inline-start: 6px; }
.rp-sec { break-inside: auto; }
.rp-sec h2 { font-size: 12pt; font-weight: 600; margin: 0 0 3mm; padding-bottom: 1.5mm; border-bottom: 0.75pt solid var(--rp-line); break-after: avoid; }
.rp-sec h3 { font-size: 10pt; font-weight: 600; margin: 3mm 0 1.5mm; break-after: avoid; }
.rp-sec p { margin: 0 0 2mm; }
.rp-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 3mm; }
.rp-kpis--3 { margin-top: 3mm; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.rp-kpi { border: 0.75pt solid var(--rp-line); border-radius: 3px; padding: 2.5mm 3mm; display: flex; flex-direction: column; gap: 1mm; background: var(--rp-soft); break-inside: avoid; }
.rp-kpi__l { font-size: 7.5pt; text-transform: uppercase; letter-spacing: .04em; color: var(--rp-muted); }
.rp-kpi__v { font-size: 13pt; font-weight: 600; font-variant-numeric: tabular-nums; }
.rp-kpi__m { font-size: 7.5pt; color: var(--rp-muted); }
.rp-t { width: 100%; border-collapse: collapse; font-size: 8.8pt; margin-bottom: 3mm; }
.rp-t thead { display: table-header-group; }
.rp-t tfoot { display: table-row-group; }
.rp-t th { text-align: start; font-weight: 600; font-size: 7.2pt; text-transform: uppercase; letter-spacing: .03em; color: var(--rp-muted); border-bottom: 0.75pt solid var(--rp-ink); padding: 1.4mm 2mm; }
.rp-t td { padding: 1.3mm 2mm; border-bottom: 0.5pt solid var(--rp-line); vertical-align: top; overflow-wrap: anywhere; }
.rp-t tr { break-inside: avoid; }
.rp-t tfoot td { font-weight: 600; border-top: 0.75pt solid var(--rp-ink); border-bottom: 0; }
.rp-t .rp-n { text-align: end; white-space: nowrap; font-variant-numeric: tabular-nums; }
/* QA11-09: headings may wrap (a long heading is never cut at the page edge); values keep their line */
.rp-t th.rp-n { white-space: normal; overflow-wrap: normal; hyphens: manual; }
.rp-t .rp-nw { white-space: nowrap; }
.rp-half { width: 60%; }
.rp-small { font-size: 7.8pt; }
.rp-sub td { color: var(--rp-muted); font-size: 8.2pt; padding-top: .8mm; padding-bottom: .8mm; }
.rp-sub td:first-child { padding-inline-start: 7mm; }
.rp-cat td { font-weight: 500; }
.rp-over td { background: repeating-linear-gradient(135deg, transparent 0 4px, rgba(0,0,0,.05) 4px 6px); }
.rp-sym { display: inline-block; width: 0.85em; height: 0.85em; vertical-align: -0.08em; flex: none; }
.rp-tag { font-size: 7pt; font-weight: 600; border: 0.75pt solid currentColor; border-radius: 2px; padding: 0 3px; }
.rp-bar { display: inline-block; width: 30mm; height: 2.4mm; background: var(--rp-soft); border: 0.5pt solid var(--rp-line); vertical-align: middle; }
.rp-bar > span { display: block; height: 100%; background: var(--rp-brand); }
.rp-amt { direction: ltr; unicode-bidi: isolate; }
.rp-neg { font-weight: 600; }
.rp-est { font-style: italic; }
.rp-unk { font-style: italic; color: var(--rp-muted); }
.rp-muted { color: var(--rp-muted); font-size: 8pt; }
.rp-list { margin: 0; padding-inline-start: 5mm; display: flex; flex-direction: column; gap: 1mm; }
.rp-ind { display: grid; grid-template-columns: max-content 1fr; gap: 1mm 4mm; margin: 2mm 0 0; }
.rp-ind dt { font-weight: 600; }
.rp-ind dd { margin: 0; }
.rp-notes { white-space: pre-wrap; border-inline-start: 2pt solid var(--rp-line); padding-inline-start: 3mm; }
.rp-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 6mm; }
`;
