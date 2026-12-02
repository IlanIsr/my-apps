import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { merchantSummaries } from "@/server/commerce";
import { listReceipts } from "@/server/receipts";

import { StoresView } from "../_components/StoresView";

/** Commerce › Magasins: merchants and stores, or receipts (`?view=receipts`). */
export default async function StoresPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  const [merchants, receipts] = await Promise.all([merchantSummaries(s.db, s.ctx), listReceipts(s.db, s.ctx)]);
  return (
    <StoresView
      view={sp.view === "receipts" ? "receipts" : "merchants"}
      merchants={merchants}
      receipts={receipts.map((r) => ({ id: r.id, kind: r.kind, status: r.status, date: r.date, store: r.store, merchant: r.merchant, total: r.total, lineCount: r.lineCount, transactionId: r.transactionId }))}
      fig={v1Dictionary(s.locale).common.figures}
      today={s.today}
    />
  );
}
