import { notFound } from "next/navigation";

import { MERCHANT_KINDS } from "@/db/fin/core";
import { listMerchantsWithStores } from "@/server/merchants";

import { categoryOptions, settingsContext } from "../../_components/load";
import { MerchantEditor } from "../../_components/MerchantEditor";

export default async function EditMerchantPage({ params }: { params: Promise<{ id: string }> }) {
  const [s, { id }] = await Promise.all([settingsContext(), params]);
  const [tree, categories] = await Promise.all([listMerchantsWithStores(s.db, s.ctx), categoryOptions(s, "expense")]);
  const row = tree.find((x) => x.merchant.id === id);
  if (!row || row.merchant.archivedAt) notFound();
  const m = row.merchant;
  return (
    <MerchantEditor
      merchant={{ id: m.id, name: m.name, kind: m.kind, online: m.online, defaultCategoryId: m.defaultCategoryId, aliases: row.aliases.map((a) => a.alias), transactions: row.transactions }}
      merchantKinds={MERCHANT_KINDS}
      kindLabels={s.t.merchants.kinds}
      categories={categories}
      t={s.t.merchantEditor}
      {...s.chrome}
    />
  );
}
