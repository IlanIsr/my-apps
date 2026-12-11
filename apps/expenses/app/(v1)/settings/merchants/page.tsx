import { listDuplicateSuggestions, listMerchantsWithStores } from "@/server/merchants";

import { categoryOptions, settingsContext } from "../_components/load";
import { type MerchantItem, MerchantsView } from "../_components/MerchantsView";

export default async function MerchantsSettingsPage() {
  const s = await settingsContext();
  const [tree, dups, cats] = await Promise.all([listMerchantsWithStores(s.db, s.ctx), listDuplicateSuggestions(s.db, s.ctx), categoryOptions(s, "expense")]);
  const catLabel = new Map(cats.map((x) => [x.id, x.label]));
  const items: MerchantItem[] = tree.map(({ merchant: m, transactions, stores, aliases }) => ({
    id: m.id,
    name: m.name,
    kind: m.kind,
    online: m.online,
    categoryLabel: m.defaultCategoryId ? (catLabel.get(m.defaultCategoryId) ?? null) : null,
    archived: m.archivedAt !== null,
    mergedIntoId: m.mergedIntoId,
    transactions,
    aliases: aliases.map((a) => a.alias),
    stores: stores.map(({ store: x, transactions: n }) => ({
      id: x.id,
      name: x.name,
      kind: x.kind,
      address: x.address,
      archived: x.archivedAt !== null,
      mergedIntoId: x.mergedIntoId,
      transactions: n,
    })),
  }));
  return <MerchantsView items={items} duplicates={dups} t={s.t.merchants} {...s.chrome} />;
}
