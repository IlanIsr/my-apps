import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { listMerchantsWithStores } from "@/server/merchants";

import { categoryLabel } from "../_components/CategoriesView";
import { type MerchantItem, MerchantsView } from "../_components/MerchantsView";

export default async function MerchantsSettingsPage() {
  const { db, ctx, locale } = await v1Session();
  const t = v1Dictionary(locale);
  await ensureDefaultCategories(db, ctx);
  const [tree, cats] = await Promise.all([listMerchantsWithStores(db, ctx), activeCategories(db, ctx)]);
  const items: MerchantItem[] = tree.map(({ merchant, stores, aliases }) => ({
    id: merchant.id,
    name: merchant.name,
    defaultCategoryId: merchant.defaultCategoryId,
    archived: merchant.archivedAt !== null,
    merged: merchant.mergedIntoId !== null,
    aliases: aliases.map((a) => ({ id: a.id, alias: a.alias })),
    stores: stores.map((s) => ({ id: s.id, name: s.name, kind: s.kind, address: s.address, archived: s.archivedAt !== null, merged: s.mergedIntoId !== null })),
  }));
  const categories = cats.filter((x) => x.kind === "expense").map((x) => ({ id: x.id, label: categoryLabel(x, t.categories.names) }));
  return <MerchantsView items={items} categories={categories} t={t.merchants} c={t.common} />;
}
