import { notFound } from "next/navigation";

import { activeCategories, categoryUsage, listCategories } from "@/server/categories";

import { CategoryEditor } from "../../_components/CategoryEditor";
import { categoryLabel } from "../../_components/labels";
import { settingsContext } from "../../_components/load";

export default async function EditCategoryPage({ params }: { params: Promise<{ id: string }> }) {
  const [s, { id }] = await Promise.all([settingsContext(), params]);
  const [rows, active, usage] = await Promise.all([listCategories(s.db, s.ctx), activeCategories(s.db, s.ctx), categoryUsage(s.db, s.ctx)]);
  const c = rows.find((x) => x.id === id);
  if (!c || c.archivedAt) notFound();
  const parent = c.parentId ? rows.find((x) => x.id === c.parentId) : null;
  const label = (x: { name: string | null; defaultKey: string | null }) => categoryLabel(x, s.t.categories.names);
  return (
    <CategoryEditor
      category={{
        id: c.id,
        kind: c.kind,
        parentId: c.parentId,
        parentLabel: parent ? label(parent) : null,
        label: label(c),
        icon: c.icon,
        fixedVariable: c.fixedVariable,
        recurringDefault: c.recurringDefault ?? false,
        transactions: usage[c.id]?.transactions ?? 0,
      }}
      initialKind={c.kind}
      initialParent={c.parentId}
      parents={active.filter((x) => !x.parentId).map((x) => ({ id: x.id, kind: x.kind, label: label(x) }))}
      t={s.t.categoryEditor}
      {...s.chrome}
    />
  );
}
