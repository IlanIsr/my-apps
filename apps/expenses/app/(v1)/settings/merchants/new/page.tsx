import { MERCHANT_KINDS } from "@/db/fin/core";

import { categoryOptions, settingsContext } from "../../_components/load";
import { MerchantEditor } from "../../_components/MerchantEditor";

export default async function NewMerchantPage() {
  const s = await settingsContext();
  const categories = await categoryOptions(s, "expense");
  return <MerchantEditor merchant={null} merchantKinds={MERCHANT_KINDS} kindLabels={s.t.merchants.kinds} categories={categories} t={s.t.merchantEditor} {...s.chrome} />;
}
