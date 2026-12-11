import { listAccountsWithCards, listPaymentMethods } from "@/server/accounts";
import { listFavorites } from "@/server/favorites";
import { listMerchantsWithStores } from "@/server/merchants";

import { FavoritesView } from "../_components/FavoritesView";
import { categoryOptions, settingsContext } from "../_components/load";
import { merchantStoreLabel } from "@/domain/format";

export default async function FavoritesSettingsPage() {
  const s = await settingsContext();
  const [favorites, categories, merchants, tree, methods] = await Promise.all([
    listFavorites(s.db, s.ctx),
    categoryOptions(s),
    listMerchantsWithStores(s.db, s.ctx),
    listAccountsWithCards(s.db, s.ctx),
    listPaymentMethods(s.db, s.ctx),
  ]);
  const payments = [
    ...tree.flatMap((a) => a.cards.filter((x) => !x.card.archivedAt).map((x) => ({ value: `card:${x.card.id}`, label: x.card.last4 ? `${x.card.name} ••${x.card.last4}` : x.card.name }))),
    { value: "cash", label: s.t.common.payments.cash },
    { value: "cibus", label: s.t.common.payments.cibus },
    ...methods.filter((m) => !m.archivedAt).map((m) => ({ value: `pm:${m.id}`, label: m.name })),
  ];
  return (
    <FavoritesView
      favorites={favorites.map((f) => ({ id: f.id, name: f.name, template: f.template }))}
      opts={{
        today: s.today,
        defaultPayment: s.prefs.transactionDefaults.payment,
        categories,
        merchants: merchants.filter((m) => !m.merchant.archivedAt).map((m) => ({ id: m.merchant.id, name: m.merchant.name })),
        stores: merchants.flatMap((m) => m.stores.map((x) => ({ id: x.store.id, name: merchantStoreLabel(m.merchant.name, x.store.name) ?? x.store.name }))),
        accounts: tree.map((a) => ({ id: a.account.id, name: a.account.name })),
        payments,
      }}
      t={s.t.favorites}
      q={s.t.quickAdd}
      {...s.chrome}
      c={{ ...s.chrome.c, figures: s.t.common.figures }}
    />
  );
}
