import { listAccountsWithCards, listPaymentMethods } from "@/server/accounts";

import { AccountsView } from "../_components/AccountsView";
import { settingsContext } from "../_components/load";

export default async function AccountsSettingsPage() {
  const s = await settingsContext();
  const [tree, methods] = await Promise.all([listAccountsWithCards(s.db, s.ctx), listPaymentMethods(s.db, s.ctx)]);
  return (
    <AccountsView
      accounts={tree.map(({ account: a }) => ({
        id: a.id,
        name: a.name,
        type: a.type,
        institution: a.institution,
        numberLast4: a.numberLast4,
        liquid: a.liquid,
        archived: a.archivedAt !== null,
      }))}
      cards={tree.flatMap(({ cards }) =>
        cards.map(({ card, versions }) => ({
          id: card.id,
          accountId: card.accountId,
          name: card.name,
          last4: card.last4 ?? "",
          archived: card.archivedAt !== null,
          versions: versions.map((v) => ({ effectiveMonth: v.effectiveMonth, debitType: v.debitType, debitDay: v.debitDay })),
        })),
      )}
      methods={methods.map((m) => ({ id: m.id, name: m.name, accountId: m.accountId, archived: m.archivedAt !== null }))}
      defaults={{ payment: s.prefs.transactionDefaults.payment, accountId: s.prefs.transactionDefaults.accountId }}
      t={s.t.accounts}
      {...s.chrome}
    />
  );
}
