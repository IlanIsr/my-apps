import { activeCategories, ensureDefaultCategories } from "@/server/categories";

import { CategoryEditor } from "../../_components/CategoryEditor";
import { categoryLabel } from "../../_components/labels";
import { settingsContext } from "../../_components/load";

export default async function NewCategoryPage({ searchParams }: { searchParams: Promise<{ kind?: string; parent?: string }> }) {
  const [s, q] = await Promise.all([settingsContext(), searchParams]);
  await ensureDefaultCategories(s.db, s.ctx);
  const rows = await activeCategories(s.db, s.ctx);
  const parents = rows.filter((x) => !x.parentId).map((x) => ({ id: x.id, kind: x.kind, label: categoryLabel(x, s.t.categories.names) }));
  const parent = parents.find((p) => p.id === q.parent) ?? null;
  const kind = parent?.kind ?? (q.kind === "income" ? "income" : "expense");
  return <CategoryEditor category={null} initialKind={kind} initialParent={parent?.id ?? null} parents={parents} t={s.t.categoryEditor} {...s.chrome} />;
}
