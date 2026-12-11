"use client";

/** Commerce sub-tabs (design `CSUBS`): Magasins, Produits, Liste de courses. */

import Link from "next/link";
import { usePathname } from "next/navigation";

import { useCommerceTexts } from "../../_ui/commerce-texts";
import { SubNav } from "../../_ui/SubNav";

export function CommerceTabs({ drafts = 0, duplicates = 0 }: { drafts?: number; duplicates?: number }) {
  const t = useCommerceTexts().tabs;
  const path = usePathname();
  const tabs = [
    { href: "/commerce/stores", label: t.stores, active: path.startsWith("/commerce/stores") || path.startsWith("/commerce/receipts"), count: drafts },
    { href: "/commerce/products", label: t.products, active: path.startsWith("/commerce/products"), count: duplicates },
    { href: "/commerce/shopping", label: t.shopping, active: path.startsWith("/commerce/shopping"), count: 0 },
  ];
  return (
    <div className="ov-pagehead">
      <SubNav label={t.label}>
        {tabs.map((x) => (
          <Link key={x.href} href={x.href} className="ex-subtab" aria-current={x.active ? "page" : undefined} aria-selected={x.active}>
            {x.label}
            {x.count > 0 ? <span className="ex-count ex-count--warning" style={{ marginInlineStart: 6 }}>{x.count}</span> : null}
          </Link>
        ))}
      </SubNav>
    </div>
  );
}
