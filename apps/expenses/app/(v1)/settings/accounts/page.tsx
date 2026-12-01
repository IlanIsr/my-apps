import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { listAccountsWithCards } from "@/server/accounts";

import { type AccountItem, AccountsView } from "../_components/AccountsView";

export default async function AccountsSettingsPage() {
  const { db, ctx, locale, today } = await v1Session();
  const t = v1Dictionary(locale);
  const tree = await listAccountsWithCards(db, ctx);
  const items: AccountItem[] = tree.map(({ account, cards }) => ({
    id: account.id,
    name: account.name,
    type: account.type,
    archived: account.archivedAt !== null,
    cards: cards.map(({ card, versions }) => ({
      id: card.id,
      name: card.name,
      last4: card.last4,
      archived: card.archivedAt !== null,
      versions: versions.map((v) => ({ effectiveMonth: v.effectiveMonth, debitType: v.debitType, debitDay: v.debitDay })),
    })),
  }));
  return <AccountsView items={items} t={t.accounts} c={t.common} today={today} />;
}
