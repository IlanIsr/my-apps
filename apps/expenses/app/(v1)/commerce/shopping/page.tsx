import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { listGroups, listProducts } from "@/server/products";
import { shoppingPlan } from "@/server/shopping";

import { ShoppingView } from "../_components/ShoppingView";

export default async function ShoppingPage() {
  const s = await v1Session();
  const t = v1Dictionary(s.locale);
  const [p, prods, groups] = await Promise.all([shoppingPlan(s.db, s.ctx, s.today), listProducts(s.db, s.ctx), listGroups(s.db, s.ctx)]);
  const g = t.commerce.products.groups;
  return (
    <ShoppingView
      items={p.items.map((i) => ({ id: i.id, name: i.name, productId: i.productId, groupId: i.groupId, quantityMilli: i.quantityMilli, checked: i.checked, unit: i.unit, aisle: i.aisle as never, per: i.per }))}
      priced={p.priced}
      stores={p.stores}
      plans={p.plans}
      common={p.common}
      config={p.config}
      choices={[...groups.map((x) => ({ key: `g:${x.id}`, label: `${x.name} · ${g.pers[x.per]}` })), ...prods.map((x) => ({ key: `p:${x.id}`, label: x.name }))]}
      fig={t.common.figures}
      c={t.common}
    />
  );
}
