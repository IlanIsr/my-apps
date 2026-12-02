import { notFound } from "next/navigation";

import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { merchantDetail } from "@/server/commerce";
import { ServiceError } from "@/server/core";

import { MerchantView } from "../../_components/MerchantView";

export default async function MerchantPage({ params }: { params: Promise<{ merchantId: string }> }) {
  const [s, { merchantId }] = await Promise.all([v1Session(), params]);
  const d = await merchantDetail(s.db, s.ctx, merchantId).catch((e: unknown) => {
    if (e instanceof ServiceError && e.code === "not-found") notFound();
    throw e;
  });
  return <MerchantView merchant={d.merchant} recent={d.recent} receipts={d.receipts} fig={v1Dictionary(s.locale).common.figures} today={s.today} />;
}
