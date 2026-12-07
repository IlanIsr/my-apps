import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { merchantSummaries } from "@/server/commerce";
import { listListViews } from "@/server/list-views";
import { listReceipts } from "@/server/receipts";

import { StoresView } from "../_components/StoresView";

/** Commerce › Magasins: merchants and stores, or receipts (`?view=receipts`). */
export default async function StoresPage({ searchParams }: { searchParams: Promise<{ view?: string; saved?: string }> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  const [merchants, receipts, views] = await Promise.all([merchantSummaries(s.db, s.ctx), listReceipts(s.db, s.ctx), listListViews(s.db, s.ctx, "receipts")]);
  return (
    <StoresView
      view={sp.view === "receipts" ? "receipts" : "merchants"}
      merchants={merchants}
      receipts={receipts.map((r) => ({ id: r.id, kind: r.kind, status: r.status, date: r.date, store: r.store, merchant: r.merchant, total: r.total, lineCount: r.lineCount, transactionId: r.transactionId }))}
      fig={v1Dictionary(s.locale).common.figures}
      today={s.today}
      receiptViews={views.map((v) => ({ id: v.id, name: v.name, config: v.config as never }))}
      opened={(views.find((v) => v.id === sp.saved)?.config as never) ?? null}
    />
  );
}
