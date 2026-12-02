import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";

import { TransactionsTabs } from "./_components/TransactionsTabs";

export default async function TransactionsLayout({ children }: { children: React.ReactNode }) {
  const { locale } = await v1Session();
  return (
    <>
      <TransactionsTabs t={v1Dictionary(locale).register.tabs} />
      {children}
    </>
  );
}
