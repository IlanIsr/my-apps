"use client";

/** Transactions sub-tabs (design `TSUBS`): Registre, Opérations prévues, Imports. */

import Link from "next/link";
import { usePathname } from "next/navigation";

export interface TransactionsTabsTexts {
  label: string;
  register: string;
  planned: string;
  imports: string;
}

export function TransactionsTabs({ t }: { t: TransactionsTabsTexts }) {
  const path = usePathname();
  const tabs = [
    { href: "/transactions", label: t.register, active: path === "/transactions" },
    { href: "/transactions/planned", label: t.planned, active: path.startsWith("/transactions/planned") },
    { href: "/transactions/imports", label: t.imports, active: path.startsWith("/transactions/imports") },
  ];
  return (
    <div className="ov-pagehead">
      <nav className="ex-subtabs" aria-label={t.label}>
        {tabs.map((x) => (
          <Link key={x.href} href={x.href} className="ex-subtab" aria-current={x.active ? "page" : undefined} aria-selected={x.active}>
            {x.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
