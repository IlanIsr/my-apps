import { storeChoices } from "@/server/commerce";

import { settingsContext } from "../_components/load";
import { ShoppingSettingsView } from "../_components/ShoppingSettings";

/** Settings › Courses et prix. */
export default async function ShoppingSettingsPage() {
  const s = await settingsContext();
  const stores = await storeChoices(s.db, s.ctx);
  return (
    <ShoppingSettingsView
      config={s.prefs.shopping}
      freshness={{ priceRecentDays: s.prefs.freshness.priceRecentDays, priceVerifyDays: s.prefs.freshness.priceVerifyDays }}
      stores={stores.map((x) => ({ id: x.id, label: `${x.merchant} · ${x.name}` }))}
      {...s.chrome}
    />
  );
}
