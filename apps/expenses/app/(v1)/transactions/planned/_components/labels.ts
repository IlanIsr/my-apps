/** Wording of a rule's schedule (« Mensuel · le 15 », « Tous les 10 jours »), shared by the planned page and Settings. */
import type { RuleVersion } from "@/domain/occurrences";

export interface FrequencyTexts {
  w1: string;
  m1: string;
  m2: string;
  m3: string;
  y1: string;
  custom: string;
  every: (n: number, unit: "day" | "week" | "month") => string;
  onDay: (day: number) => string;
  lastDay: string;
}

export function frequencyLabel(v: Pick<RuleVersion, "frequency" | "every" | "unit" | "day" | "anchor">, t: FrequencyTexts): string {
  const monthBased = ["m1", "m2", "m3", "y1"].includes(v.frequency) || (v.frequency === "custom" && v.unit === "month");
  const base = v.frequency === "custom" ? t.every(v.every, v.unit) : t[v.frequency];
  if (!monthBased) return base;
  const day = v.day ?? Number(v.anchor.slice(8));
  return `${base} · ${day === 31 ? t.lastDay : t.onDay(day)}`;
}
