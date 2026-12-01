import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { ensureDefaultCategories, listCategories } from "@/server/categories";

import { type CategoryItem, CategoriesView } from "../_components/CategoriesView";

export default async function CategoriesSettingsPage() {
  const { db, ctx, locale } = await v1Session();
  const t = v1Dictionary(locale);
  await ensureDefaultCategories(db, ctx);
  const rows = await listCategories(db, ctx);
  const items: CategoryItem[] = rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    parentId: r.parentId,
    defaultKey: r.defaultKey,
    name: r.name,
    icon: r.icon,
    position: r.position,
    fixedVariable: r.fixedVariable,
    recurringDefault: r.recurringDefault,
    archived: r.archivedAt !== null,
    mergedIntoId: r.mergedIntoId,
  }));
  return <CategoriesView items={items} t={t.categories} c={t.common} />;
}
