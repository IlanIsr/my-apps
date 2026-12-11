import { and, asc, eq } from "drizzle-orm";
import { notFound } from "next/navigation";

import { transactionAllocations } from "@/db/fin";

import { receiptAllocations } from "@/domain/receipts";
import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { ServiceError } from "@/server/core";
import { draftOf, getReceipt } from "@/server/receipts";
import { listProducts } from "@/server/products";

import { UUID, editorOptions, expenseCategories } from "../../_components/load";
import { ReceiptDetail } from "../../_components/ReceiptDetail";

export default async function ReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const [s, { id }] = await Promise.all([v1Session(), params]);
  if (!UUID.test(id)) notFound();
  const t = v1Dictionary(s.locale);
  const [g, cats, prods, opts] = await Promise.all([
    getReceipt(s.db, s.ctx, id).catch((e: unknown) => {
      if (e instanceof ServiceError && e.code === "not-found") notFound();
      throw e;
    }),
    expenseCategories(s),
    listProducts(s.db, s.ctx, { archived: true }),
    editorOptions(s),
  ]);
  const cat = (cid: string | null) => (cid ? (cats.find((c) => c.id === cid)?.label ?? "—") : null);
  const name = new Map(prods.map((p) => [p.id, p.name]));
  const draft = draftOf(g.receipt, g.items);
  // the split shown is the transaction's own when there is one (frozen), else what finalising would give
  const own = g.transaction
    ? await s.db.select().from(transactionAllocations).where(and(eq(transactionAllocations.ownerId, s.ctx.ownerId), eq(transactionAllocations.transactionId, g.transaction.id))).orderBy(asc(transactionAllocations.position))
    : null;
  const allocations =
    g.receipt.kind === "external"
      ? []
      : (own ?? receiptAllocations(draft, new Map(prods.map((p) => [p.id, p.defaultCategoryId])))).map((a) => ({ category: cat(a.categoryId) ?? "—", amount: a.amount }));
  return (
    <ReceiptDetail
      c={t.common}
      fig={t.common.figures}
      today={s.today}
      payments={opts.payments}
      d={{
        id,
        revision: g.receipt.revision,
        kind: g.receipt.kind,
        status: g.receipt.status,
        source: g.receipt.source,
        date: g.receipt.date,
        store: g.store?.store ?? null,
        merchant: g.store?.merchant ?? null,
        merchantId: g.store?.merchantId ?? null,
        payer: g.receipt.payer,
        note: g.receipt.note,
        totals: { itemsTotal: g.totals.itemsTotal, adjustments: g.totals.adjustments, total: g.totals.total },
        globalDiscount: g.receipt.globalDiscount,
        declaredTotal: g.receipt.declaredTotal,
        errors: g.errors,
        items: g.items.map((i) => ({
          id: i.id,
          kind: i.kind,
          productId: i.productId,
          product: i.productId ? (name.get(i.productId) ?? null) : null,
          label: i.label,
          unit: i.unit,
          quantityMilli: i.quantityMilli,
          unitPrice: i.unitPrice,
          discount: i.discount,
          deposit: i.deposit,
          paid: i.paid,
          effectivePrice: i.effectivePrice,
          category: cat(i.categoryId),
          promo: i.promoNote,
        })),
        allocations,
        transaction: g.transaction ? { id: g.transaction.id, amount: g.transaction.amount, date: g.transaction.date, cashRounding: g.transaction.cashRounding } : null,
      }}
    />
  );
}
