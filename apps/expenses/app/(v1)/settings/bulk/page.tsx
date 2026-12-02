import { listMerchantsWithStores } from "@/server/merchants";

import { BulkRecategorizeView } from "../_components/BulkRecategorizeView";
import { categoryOptions, settingsContext } from "../_components/load";

export default async function BulkSettingsPage() {
  const s = await settingsContext();
  const [expense, income, merchants] = await Promise.all([categoryOptions(s, "expense"), categoryOptions(s, "income"), listMerchantsWithStores(s.db, s.ctx)]);
  return (
    <BulkRecategorizeView
      categories={[...expense.map((x) => ({ ...x, kind: "expense" as const })), ...income.map((x) => ({ ...x, kind: "income" as const }))]}
      merchants={merchants.map((m) => ({ id: m.merchant.id, name: m.merchant.name }))}
      t={s.t.bulkPage}
      b={s.t.register.bulk}
      {...s.chrome}
    />
  );
}
