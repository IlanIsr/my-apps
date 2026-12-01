import { categoryUsage, ensureDefaultCategories, listCategories } from "@/server/categories";

import { type CategoryItem, CategoriesView } from "../_components/CategoriesView";
import { settingsContext } from "../_components/load";

export default async function CategoriesSettingsPage() {
  const s = await settingsContext();
  await ensureDefaultCategories(s.db, s.ctx);
  const [rows, usage] = await Promise.all([listCategories(s.db, s.ctx), categoryUsage(s.db, s.ctx)]);
  const items: CategoryItem[] = rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    parentId: r.parentId,
    defaultKey: r.defaultKey,
    name: r.name,
    icon: r.icon,
    position: r.position,
    fixedVariable: r.fixedVariable,
    recurringDefault: r.recurringDefault ?? false,
    archived: r.archivedAt !== null,
    mergedIntoId: r.mergedIntoId,
    transactions: usage[r.id]?.transactions ?? 0,
    total: usage[r.id]?.total ?? 0,
  }));
  return <CategoriesView items={items} t={s.t.categories} {...s.chrome} />;
}
