import { listAccountsWithCards, listPaymentMethods } from "@/server/accounts";

import { GeneralView } from "../_components/GeneralView";
import { categoryOptions, settingsContext } from "../_components/load";

export default async function GeneralSettingsPage() {
  const s = await settingsContext();
  const [tree, methods, categories] = await Promise.all([listAccountsWithCards(s.db, s.ctx), listPaymentMethods(s.db, s.ctx), categoryOptions(s, "expense")]);
  const accounts = tree.filter((a) => !a.account.archivedAt).map((a) => ({ id: a.account.id, name: a.account.name }));
  const cards = tree.flatMap((a) => a.cards.filter((x) => !x.card.archivedAt).map((x) => ({ id: x.card.id, label: `${x.card.name} ••${x.card.last4}` })));
  return (
    <GeneralView
      initial={s.prefs}
      accounts={accounts}
      cards={cards}
      methods={methods.filter((m) => !m.archivedAt).map((m) => ({ id: m.id, name: m.name }))}
      categories={categories}
      t={s.t.general}
      {...s.chrome}
    />
  );
}
