import { notFound } from "next/navigation";

import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { ServiceError } from "@/server/core";
import { draftOf, getReceipt } from "@/server/receipts";

import { PageHead } from "../../../../statistics/finances/_components/head";
import { UUID, editorOptions } from "../../../_components/load";
import { ReceiptEditor } from "../../../_components/ReceiptEditor";

export default async function EditReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const [s, { id }] = await Promise.all([v1Session(), params]);
  if (!UUID.test(id)) notFound();
  const t = v1Dictionary(s.locale);
  const [g, opts] = await Promise.all([
    getReceipt(s.db, s.ctx, id).catch((e: unknown) => {
      if (e instanceof ServiceError && e.code === "not-found") notFound();
      throw e;
    }),
    editorOptions(s),
  ]);
  const d = draftOf(g.receipt, g.items);
  const names = new Map(opts.products.map((p) => [p.id, p.name]));
  return (
    <div className="ov-page cm-page">
      <PageHead back={{ href: `/commerce/receipts/${id}`, label: t.commerce.crumbs.receipts }} crumbs={[t.commerce.crumbs.commerce, t.commerce.crumbs.receipts]} title={t.commerce.editor.editTitle} />
      <ReceiptEditor
        opts={opts}
        c={t.common}
        fig={t.common.figures}
        initial={{
          id,
          revision: g.receipt.revision,
          status: g.receipt.status,
          kind: g.receipt.kind,
          storeId: g.receipt.storeId,
          date: g.receipt.date,
          declaredTotal: g.receipt.declaredTotal,
          globalDiscount: g.receipt.globalDiscount,
          defaultCategoryId: g.receipt.defaultCategoryId,
          payment: g.receipt.payment,
          payer: g.receipt.payer,
          cashPart: g.receipt.otherPayment === "cash" ? g.receipt.otherAmount : null,
          note: g.receipt.note,
          source: g.receipt.source,
          lines: d.lines.map((l) => ({ ...l, productName: l.productId ? (names.get(l.productId) ?? null) : null })),
        }}
      />
    </div>
  );
}
