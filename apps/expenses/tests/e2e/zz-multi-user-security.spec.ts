/**
 * Multi-user security audit (2026-12-15), through the real stack: Clerk session, proxy, pages, API routes and server
 * actions, on the guarded `e2e` database (synthetic data only).
 *
 * Owner A is the signed-in Clerk development test user. Owner B is a second, independent synthetic owner whose rows
 * are planted directly (account, category, merchant, store, product, receipt, operation, saved view, commitment,
 * recurring rule, import batch and line, closed month with a ready report). A knows every identifier of B and:
 * - opens every page that takes an identifier, with B's → never B's content;
 * - asks the API for B's report (PDF, HTML) and exports → never B's content;
 * - calls the server actions directly with B's identifiers (what a modified client would send) → refused;
 * - afterwards every row of B is unchanged.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { neon } from "@neondatabase/serverless";
import { type Page, expect, test } from "@playwright/test";

import { e2eEnv, target } from "./env";

const sql = neon(e2eEnv().databaseUrl);
const B = "e2e_synthetic_owner_b";
const MARK = "E2E-OWNER-B";
const MONTH = "2019-04";
const b = {} as Record<string, string>;

const OWNED = ["accounts", "categories", "merchants", "stores", "products", "receipts", "transactions", "transaction_settlements", "transaction_allocations", "saved_views", "commitments", "recurring_rules", "import_batches", "statement_lines", "month_closings", "closing_versions", "report_versions"];
async function digestOfB() {
  const parts: string[] = [];
  for (const t of OWNED) {
    const [r] = await sql.query(`select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) h, count(*)::int n from fin."${t}" x where owner_id = $1`, [B]);
    parts.push(`${t}:${r!.n}:${r!.h}`);
  }
  return parts.join("\n");
}

async function plantB() {
  const one = async (q: Promise<Record<string, unknown>[]>) => String((await q)[0]!.id);
  // complete from an earlier run (its report is the last row planted, and is immutable): reuse it
  const [done] = await sql`select id from fin.report_versions where owner_id = ${B} limit 1`;
  if (done) {
    for (const [k, q] of Object.entries({
      account: sql`select id from fin.accounts where owner_id = ${B} limit 1`,
      category: sql`select id from fin.categories where owner_id = ${B} limit 1`,
      merchant: sql`select id from fin.merchants where owner_id = ${B} limit 1`,
      store: sql`select id from fin.stores where owner_id = ${B} limit 1`,
      product: sql`select id from fin.products where owner_id = ${B} limit 1`,
      receipt: sql`select id from fin.receipts where owner_id = ${B} limit 1`,
      tx: sql`select id from fin.transactions where owner_id = ${B} limit 1`,
      view: sql`select id from fin.saved_views where owner_id = ${B} limit 1`,
      commitment: sql`select id from fin.commitments where owner_id = ${B} limit 1`,
      rule: sql`select id from fin.recurring_rules where owner_id = ${B} limit 1`,
      batch: sql`select id from fin.import_batches where owner_id = ${B} limit 1`,
      line: sql`select id from fin.statement_lines where owner_id = ${B} limit 1`,
      report: sql`select id from fin.report_versions where owner_id = ${B} limit 1`,
    }))
      b[k] = await one(q);
    return;
  }
  // an interrupted earlier run: start again from nothing (owner B is synthetic and exists only on this database)
  for (const t of [...OWNED].reverse()) await sql.query(`delete from fin."${t}" where owner_id = $1`, [B]);
  b.account = await one(sql`insert into fin.accounts (owner_id, name, type) values (${B}, ${`${MARK} compte`}, 'bank') returning id`);
  b.category = await one(sql`insert into fin.categories (owner_id, kind, name) values (${B}, 'expense', ${`${MARK} catégorie`}) returning id`);
  b.merchant = await one(sql`insert into fin.merchants (owner_id, name, name_key) values (${B}, ${`${MARK} marchand`}, ${"e2e-owner-b marchand"}) returning id`);
  b.store = await one(sql`insert into fin.stores (owner_id, merchant_id, name, name_key) values (${B}, ${b.merchant}, ${`${MARK} magasin`}, ${"e2e-owner-b magasin"}) returning id`);
  b.product = await one(sql`insert into fin.products (owner_id, name, name_key) values (${B}, ${`${MARK} produit`}, ${"e2e-owner-b produit"}) returning id`);
  b.receipt = await one(sql`insert into fin.receipts (owner_id, kind, status, date, note) values (${B}, 'personal', 'draft', ${`${MONTH}-10`}, ${`${MARK} ticket`}) returning id`);
  b.tx = await one(sql`insert into fin.transactions (owner_id, kind, date, amount, method, account_id, note) values (${B}, 'expense', ${`${MONTH}-05`}, 4321, 'bank', ${b.account}, ${`${MARK} opération`}) returning id`);
  await sql`insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, account_id) values (${B}, ${b.tx}, ${`${MONTH}-05`}, 4321, 'confirmed', ${b.account})`;
  await sql`insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount, position) values (${B}, ${b.tx}, ${b.category}, 4321, 0)`;
  const config = { v: 1, range: "all", perspective: "transaction", showIncoming: false, showNonBudgetary: false, sort: "date_desc", group: "day", filters: { q: "", from: null, to: null, min: null, max: null, categoryIds: [b.category], merchantIds: [], store: null, payments: [], accountIds: [], cardIds: [], kinds: [], nature: null, recurring: null, settlement: null, reconciliation: null } };
  b.view = await one(sql`insert into fin.saved_views (owner_id, scope, name, name_key, config) values (${B}, 'transactions', ${`${MARK} vue`}, ${"e2e-owner-b vue"}, ${JSON.stringify(config)}::jsonb) returning id`);
  b.commitment = await one(sql`insert into fin.commitments (owner_id, type, name) values (${B}, 'debt', ${`${MARK} dette`}) returning id`);
  b.rule = await one(sql`insert into fin.recurring_rules (owner_id, name) values (${B}, ${`${MARK} règle`}) returning id`);
  const sha = createHash("sha256").update(MARK).digest("hex");
  b.batch = await one(
    sql`insert into fin.import_batches (owner_id, source_kind, source_key, account_id, file_name, file_sha256, file_size, format, mapping, headers) values (${B}, 'bank', ${`acc:${b.account}`}, ${b.account}, ${`${MARK}.csv`}, ${sha}, 100, 'csv', '{}'::jsonb, ${JSON.stringify(["date", MARK])}::jsonb) returning id`,
  );
  b.line = await one(
    sql`insert into fin.statement_lines (owner_id, batch_id, source_key, row_index, raw, date, amount, description, fingerprint, occurrence, kind) values (${B}, ${b.batch}, ${`acc:${b.account}`}, 1, ${JSON.stringify([MARK])}::jsonb, ${`${MONTH}-07`}, -4321, ${`${MARK} ligne`}, ${sha}, 1, 'debit') returning id`,
  );
  await sql`insert into fin.month_closings (owner_id, month, status, revision) values (${B}, ${MONTH}, 'closed', 1)`;
  const cv = await one(sql`insert into fin.closing_versions (owner_id, month, revision, quality, origin, snapshot, snapshot_sha256) values (${B}, ${MONTH}, 1, 'limited', 'user', ${JSON.stringify({ mark: MARK })}::jsonb, ${sha}) returning id`);
  b.report = await one(
    sql`insert into fin.report_versions (owner_id, closing_version_id, month, revision, locale, status, pdf, pdf_sha256, pdf_bytes, pages, generated_at) values (${B}, ${cv}, ${MONTH}, 1, 'fr', 'ready', ${Buffer.from(`%PDF-1.7 ${MARK}`)}, ${sha}, 20, 1, now()) returning id`,
  );
}

async function signIn(page: Page) {
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, signInParams: { strategy: "email_code", identifier: target.testUserEmail } });
}

/**
 * The server action ids of this dev build, by exported name, with a page whose worker holds the action (the manifest
 * Next writes as pages compile) — an action posted to a page that does not hold it would be « not found », not refused.
 */
function actionIds(): Map<string, { id: string; path: string }> {
  const m = JSON.parse(readFileSync(".next/dev/server/server-reference-manifest.json", "utf8")) as { node: Record<string, { workers: Record<string, { exportedName?: string }>; exportedName?: string }> };
  const out = new Map<string, { id: string; path: string }>();
  for (const [id, v] of Object.entries(m.node)) {
    // a static page when one holds the action, else a dynamic one with a placeholder segment
    const pages = Object.keys(v.workers).filter((w) => w.startsWith("app/(v1)/") && w.endsWith("/page") && !w.includes("[..."));
    const worker = pages.find((w) => !w.includes("[")) ?? pages[0];
    if (!worker) continue;
    const path = "/" + worker.replace(/^app\/\(v1\)\//, "").replace(/\/page$/, "").replace(/\[[a-zA-Z]+\]/g, "00000000-0000-4000-8000-000000000000");
    for (const n of [v.exportedName, ...Object.values(v.workers).map((w) => w.exportedName)]) if (n) out.set(n, { id, path });
  }
  return out;
}

test.describe.configure({ mode: "serial" });
test.skip(({ isMobile }) => isMobile, "one pass is enough: the checks are not about layout");

let before = "";
test.beforeAll(async () => {
  await plantB();
  before = await digestOfB();
});

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test("pages that take an identifier never show B's rows", async ({ page }) => {
  const urls = [
    `/statistics/finances/accounts/${b.account}`,
    `/settings/categories/${b.category}`,
    `/settings/merchants/${b.merchant}`,
    `/settings/merchants/stores/${b.store}`,
    `/commerce/stores/${b.merchant}`,
    `/commerce/products/${b.product}`,
    `/commerce/receipts/${b.receipt}`,
    `/settings/recurring/${b.rule}`,
    `/statistics/finances/commitments/${b.commitment}`,
    `/transactions/imports/${b.batch}`,
    `/transactions/imports/lines/${b.line}`,
    `/statistics/reports/${b.report}`,
    `/statistics/closings/${MONTH}`,
    `/transactions?view=${b.view}&open=${b.tx}`,
    `/transactions?tx=${b.tx}`,
    `/settings/views`,
    `/transactions`,
  ];
  const seen: string[] = [];
  for (const url of urls) {
    const r = await page.request.get(url, { maxRedirects: 0 });
    const body = await r.text();
    seen.push(`${url.replace(/[0-9a-f-]{36}/g, ":id")} → ${r.status()}${body.includes(MARK) ? " SHOWS B" : ""}`);
    expect(body, url).not.toContain(MARK);
    expect(r.status(), url).toBeLessThan(500);
  }
  console.info(`[multi-user pages]\n${seen.join("\n")}`);
  // the rendered page too (client-side fetches included)
  await page.goto(`/transactions?view=${b.view}&open=${b.tx}`);
  await expect(page.locator(".tx-list")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByText(MARK)).toHaveCount(0);
});

test("the API never serves B's report or data", async ({ page }) => {
  for (const url of [`/api/reports/${b.report}/pdf`, `/api/reports/${b.report}/pdf?inline=1`, `/api/reports/${b.report}/html`]) {
    const r = await page.request.get(url);
    const body = await r.text();
    expect([url, r.status()]).toEqual([url, 404]);
    expect(body).not.toContain(MARK);
    expect(body).not.toContain("%PDF");
  }
  for (const kind of ["json", "csv", "products", "prices"]) {
    const r = await page.request.get(`/api/exports?confirm=1&kind=${kind}&from=2019-01-01&to=2019-12-31&perspective=transaction`);
    expect(r.status(), kind).toBe(200);
    expect(await r.text(), kind).not.toContain(MARK);
  }
  const r = await page.request.get(`/api/exports?confirm=1&kind=analysis&id=${b.view}`);
  expect(await r.text()).not.toContain(MARK);
});

test("server actions called directly with B's identifiers are refused, and B's rows stay as they were", async ({ page, baseURL }) => {
  // compile the pages whose actions are exercised, then read their ids
  for (const p of ["/transactions", "/settings/views", "/settings/accounts", "/settings/categories", `/settings/categories/${b.category}`]) await page.goto(p);
  const ids = actionIds();
  const call = async (name: string, args: unknown[]) => {
    const a = ids.get(name);
    expect(a, `action id of ${name}`).toBeTruthy();
    const r = await page.request.post(a!.path, { headers: { "next-action": a!.id, accept: "text/x-component", "content-type": "text/plain;charset=UTF-8", origin: baseURL! }, data: JSON.stringify(args) });
    return { status: r.status(), body: await r.text() };
  };
  const attempts: [string, unknown[]][] = [
    ["transactionDetailAction", [b.tx]],
    ["deleteTransactionAction", [b.tx, 1]],
    ["updateEntryAction", [b.tx, 1, { kind: "expense", amount: "1", date: `${MONTH}-05` }, null]],
    ["bulkApplyAction", [[b.tx], { type: "note", value: "pris" }, { eligible: 1, total: 1 }]],
    ["bulkApplyAction", [[b.tx], { type: "delete" }, { eligible: 1, total: 1 }]],
    ["recategorizeReceiptAction", [b.receipt, 1, [{ itemId: b.receipt, categoryId: b.category }]]],
    ["updateViewAction", [b.view, { name: "pris" }]],
    ["duplicateViewAction", [b.view, "copie"]],
    ["deleteViewAction", [b.view]],
    ["updateAccountAction", [b.account, { name: "pris" }]],
    ["archiveAccountAction", [b.account, true]],
    ["updateCategoryAction", [b.category, { name: "pris" }]],
    ["archiveCategoryAction", [b.category, true]],
  ];
  const outcomes: string[] = [];
  for (const [name, args] of attempts) {
    const r = await call(name, args);
    outcomes.push(`${name} → ${r.status} ${/"ok":(true|false)(,"error":"[a-z-]+")?/.exec(r.body)?.[0] ?? r.body.slice(0, 80)}`);
    expect(r.body, name).not.toContain(MARK);
    // the application's own refusal (a stable code), not a missing action or a crash
    expect(r.body, name).toMatch(/"ok":false,"error":"[a-z-]+"/);
  }
  // a read with B's category as a filter selects nothing of B
  const reg = await call("registerAction", [{ perspective: "transaction", showIncoming: true, showNonBudgetary: true, sort: "date_desc", group: "day", filters: { categoryIds: [b.category], merchantIds: [b.merchant], accountIds: [b.account] }, offset: 0, limit: 100 }]);
  outcomes.push(`registerAction(B filters) → ${reg.status} ${/"total":\{[^}]*\}/.exec(reg.body)?.[0] ?? reg.body.slice(0, 80)}`);
  expect(reg.body).not.toContain(MARK);
  expect(reg.body).toMatch(/"ok":true/);
  console.info(`[multi-user actions]\n${outcomes.join("\n")}`);
  expect(await digestOfB()).toBe(before);
});
