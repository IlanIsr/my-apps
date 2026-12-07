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

