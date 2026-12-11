/** Shared server loaders for the settings pages. */
import "server-only";

import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";

import { categoryLabel } from "./labels";

export async function settingsContext() {
  const s = await v1Session();
  const t = v1Dictionary(s.locale);
  return { ...s, t, chrome: { c: t.common, nav: t.settingsNav, kinds: t.common.changeKinds } };
}

/** Active categories of a kind as "Parent › Child" labels, in display order. */
export async function categoryOptions(s: Awaited<ReturnType<typeof settingsContext>>, kind?: "expense" | "income") {
  await ensureDefaultCategories(s.db, s.ctx);
  const rows = (await activeCategories(s.db, s.ctx)).filter((x) => !kind || x.kind === kind);
  const byId = new Map(rows.map((x) => [x.id, x]));
  const tops = rows.filter((x) => !x.parentId).sort((a, b) => a.position - b.position);
  return tops.flatMap((p) => [
    { id: p.id, label: categoryLabel(p, s.t.categories.names) },
    ...rows
      .filter((x) => x.parentId === p.id)
      .sort((a, b) => a.position - b.position)
      .map((x) => ({ id: x.id, label: `${categoryLabel(byId.get(p.id)!, s.t.categories.names)} › ${categoryLabel(x, s.t.categories.names)}` })),
  ]);
}
