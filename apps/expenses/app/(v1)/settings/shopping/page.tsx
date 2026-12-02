import { storeChoices } from "@/server/commerce";
import { listLabels } from "@/server/products";

import { settingsContext } from "../_components/load";
import { ShoppingSettingsView } from "../_components/ShoppingSettings";

/** Settings › Courses et prix. */
export default async function ShoppingSettingsPage() {
  const s = await settingsContext();
  const [stores, labels] = await Promise.all([storeChoices(s.db, s.ctx), listLabels(s.db, s.ctx)]);
  return (
    <ShoppingSettingsView
      config={s.prefs.shopping}
      freshness={{ priceRecentDays: s.prefs.freshness.priceRecentDays, priceVerifyDays: s.prefs.freshness.priceVerifyDays }}
      stores={stores.map((x) => ({ id: x.id, label: `${x.merchant} · ${x.name}` }))}
      labels={labels.map((l) => ({ merchantId: l.merchantId, merchant: l.merchant, labelKey: l.labelKey, productId: l.productId, product: l.product, uses: l.uses, disabled: l.disabled, ambiguous: l.ambiguous }))}
      learnLabels={s.prefs.learning.productLabels}
      {...s.chrome}
    />
  );
}
