import { notFound } from "next/navigation";

import { listMerchantsWithStores } from "@/server/merchants";

import { settingsContext } from "../../../_components/load";
import { StoreEditor } from "../../../_components/MerchantEditor";

export default async function EditStorePage({ params }: { params: Promise<{ id: string }> }) {
  const [s, { id }] = await Promise.all([settingsContext(), params]);
  const row = (await listMerchantsWithStores(s.db, s.ctx)).find((x) => x.stores.some((y) => y.store.id === id));
  const store = row?.stores.find((y) => y.store.id === id)?.store;
  if (!row || !store || store.archivedAt) notFound();
  const merchant = { id: row.merchant.id, name: row.merchant.name, online: row.merchant.online, storeNames: row.stores.filter((x) => !x.store.archivedAt).map((x) => x.store.name) };
  return <StoreEditor store={{ id: store.id, name: store.name, kind: store.kind, address: store.address }} merchant={merchant} t={s.t.merchantEditor.store} {...s.chrome} />;
}
