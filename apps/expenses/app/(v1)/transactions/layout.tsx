import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { loadRules, planned } from "@/server/recurring";

import { TransactionsTabs } from "./_components/TransactionsTabs";

export default async function TransactionsLayout({ children }: { children: React.ReactNode }) {
  const s = await v1Session();
  // occurrences waiting for the user's confirmation (the count on the « Opérations prévues » tab)
  const awaiting = planned(await loadRules(s.db, s.ctx), s.today, s.today, s.today).filter((o) => o.state === "awaiting").length;
  return (
    <>
      <TransactionsTabs t={v1Dictionary(s.locale).register.tabs} awaiting={awaiting} />
      {children}
    </>
  );
}
