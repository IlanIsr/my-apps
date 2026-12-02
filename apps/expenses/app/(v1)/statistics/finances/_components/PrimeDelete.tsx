"use client";

import { Trash2 } from "lucide-react";

import { Button } from "../../../_ui/controls";
import type { CommonTexts } from "../../../settings/_components/common";
import { deletePrimeAction } from "../actions";
import { useRun } from "./kit";

/** Removes a Prime value entered by mistake (the loans' effective rate follows the history again). */
export function PrimeDelete({ id, label, done, c }: { id: string; label: string; done: string; c: CommonTexts }) {
  const { run, pending } = useRun(c);
  return <Button variant="ghost" size="sm" iconOnly label={label} disabled={pending} icon={<Trash2 className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => void run(() => deletePrimeAction(id), done)} />;
}
