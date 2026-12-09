"use client";

/** « Afficher les archivés » toggle kept in the URL (`?archived=1`). */

import { usePathname } from "next/navigation";

import { Toggle } from "../../../_ui/controls";
import { useAppRouter } from "../../../_ui/navigation";

export function ShowArchived({ on, label }: { on: boolean; label: string }) {
  const router = useAppRouter();
  const path = usePathname();
  return (
    <Toggle checked={on} onChange={(v) => router.replace(v ? `${path}?archived=1` : path)}>
      {label}
    </Toggle>
  );
}
