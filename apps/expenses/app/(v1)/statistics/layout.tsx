import { Suspense } from "react";

import { StatsTabs } from "./_components/kit";

/** Statistics: the seven sub-tabs (design SUBS) above every Statistics screen; folded widgets are remembered. */
export default function StatisticsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Suspense fallback={null}>
        <StatsTabs />
      </Suspense>
      {children}
    </>
  );
}
