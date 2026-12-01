import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { listAccountsWithCards } from "@/server/accounts";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";

import { categoryLabel } from "../_components/CategoriesView";

import { GeneralView } from "../_components/GeneralView";

export default async function GeneralSettingsPage() {
  const { db, ctx, prefs, locale } = await v1Session();
  const t = v1Dictionary(locale);
  await ensureDefaultCategories(db, ctx);
  const [tree, cats] = await Promise.all([listAccountsWithCards(db, ctx), activeCategories(db, ctx)]);
  const categories = cats.map((x) => ({ id: x.id, label: categoryLabel(x, t.categories.names) }));
  const accounts = tree.filter((a) => !a.account.archivedAt).map((a) => ({ id: a.account.id, name: a.account.name }));
  const cards = tree.flatMap((a) => a.cards.filter((c) => !c.card.archivedAt).map((c) => ({ id: c.card.id, name: c.card.name })));
  return <GeneralView initial={prefs} accounts={accounts} cards={cards} categories={categories} t={t.general} c={t.common} />;
}
