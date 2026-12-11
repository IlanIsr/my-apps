import { v1Dictionary } from "@/i18n/v1";
import { safeReturn } from "@/lib/v1/return-to";
import { v1Session } from "@/lib/v1/session";
import { getTransaction } from "@/server/transactions";

import { PageHead } from "../../../statistics/finances/_components/head";
import { editorOptions } from "../../_components/load";
import { ReceiptEditor, type ReceiptLinkTarget } from "../../_components/ReceiptEditor";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A new receipt; `?for=<transaction>` enters the receipt of an existing personal expense (TX-09), saved linked to it; `&from=` is the page to come back to (UI-018). */
export default async function NewReceiptPage({ searchParams }: { searchParams: Promise<{ for?: string; from?: string }> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  const t = v1Dictionary(s.locale);
  const opts = await editorOptions(s);
  let linkTo: ReceiptLinkTarget | null = null;
  if (sp.for && UUID.test(sp.for)) {
    // owner-scoped: another owner's id is simply not found
    const v = await getTransaction(s.db, s.ctx, sp.for).catch(() => null);
    const x = v?.transaction;
    if (x && x.kind === "expense" && x.funding === "personal" && !x.receiptId) {
      const payment = x.cardId ? `card:${x.cardId}` : x.paymentMethodId ? `pm:${x.paymentMethodId}` : x.method === "bank" && x.accountId ? `bank:${x.accountId}` : (x.method ?? opts.defaultPayment);
      linkTo = { id: x.id, date: x.date, amount: x.amount, payment, storeId: x.storeId };
    }
  }
  // UI-018: opened from an operation, the page leads back to it (the register as it was, its detail open); otherwise to the receipts
  const from = linkTo ? (safeReturn(sp.from) ?? `/transactions?open=${linkTo.id}`) : null;
  return (
    <div className="ov-page cm-page">
      <PageHead
        back={from ? { href: from, label: t.commerce.crumbs.operation } : { href: "/commerce/stores?view=receipts", label: t.commerce.crumbs.receipts }}
        crumbs={from ? [t.commerce.crumbs.transactions, t.commerce.crumbs.operation] : [t.commerce.crumbs.commerce, t.commerce.crumbs.receipts]}
        title={t.commerce.editor.newTitle}
      />
      <ReceiptEditor opts={opts} initial={null} c={t.common} fig={t.common.figures} linkTo={linkTo} returnTo={from} />
    </div>
  );
}
