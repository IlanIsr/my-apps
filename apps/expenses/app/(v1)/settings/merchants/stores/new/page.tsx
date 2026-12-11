import { notFound } from "next/navigation";

import { listMerchantsWithStores } from "@/server/merchants";

import { settingsContext } from "../../../_components/load";
import { StoreEditor } from "../../../_components/MerchantEditor";

export default async function NewStorePage({ searchParams }: { searchParams: Promise<{ merchant?: string }> }) {
  const [s, q] = await Promise.all([settingsContext(), searchParams]);
  const row = (await listMerchantsWithStores(s.db, s.ctx)).find((x) => x.merchant.id === q.merchant);
  if (!row || row.merchant.archivedAt) notFound();
  const merchant = { id: row.merchant.id, name: row.merchant.name, online: row.merchant.online, storeNames: row.stores.filter((x) => !x.store.archivedAt).map((x) => x.store.name) };
  return <StoreEditor store={null} merchant={merchant} t={s.t.merchantEditor.store} {...s.chrome} />;
}
