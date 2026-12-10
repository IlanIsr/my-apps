/**
 * Legacy page → its V1 replacement (the banner shown outside production
 * until the cutover, UI-004; reused by the cutover redirects). Pure.
 */
export function v1Equivalent(pathname: string): string {
  const p = pathname.replace(/\/+$/, "") || "/";
  const map: [RegExp, string][] = [
    [/^\/stats(\/|$)/, "/statistics"],
    [/^\/goals(\/|$)/, "/statistics/budgets"],
    [/^\/categories(\/|$)/, "/settings/categories"],
    [/^\/import(\/|$)/, "/transactions/imports/new"],
    [/^\/receipts(\/|$)/, "/commerce/stores"],
    [/^\/stores(\/|$)/, "/commerce/stores"],
    [/^\/products(\/|$)/, "/commerce/products"],
    [/^\/shopping(\/|$)/, "/commerce/shopping"],
  ];
  return map.find(([re]) => re.test(p))?.[1] ?? "/statistics";
}


/** The previous application's pages and routes (the sign-in page is shared and stays). */
const LEGACY = /^\/(stats|goals|categories|import|receipts|stores|products|shopping|export)(\/|$)/;

/**
 * Phase 13 — the UI switch (T-008): where a request for a page of the previous application goes instead (a temporary
 * redirect, applied by the proxy), or null for every other path. With V1 in production no legacy page is ever run:
 * they would write the previous application's tables.
 */
export function legacyRedirect(pathname: string): string | null {
  const p = pathname.replace(/\/+$/, "") || "/";
  if (p === "/") return "/statistics";
  if (!LEGACY.test(p)) return null;
  return p === "/export" ? "/settings/data" : v1Equivalent(p);
}
