/**
 * V1 messages: assembled from the texts types each component owns (the
 * repo's i18n pattern). Add a string to the component's `XxxTexts` type,
 * then to fr.ts, en.ts and he.ts.
 */

import type { AccountsTexts } from "@/app/(v1)/settings/_components/AccountsView";
import type { CategoriesTexts } from "@/app/(v1)/settings/_components/CategoriesView";
import type { CommonTexts } from "@/app/(v1)/settings/_components/common";
import type { GeneralTexts } from "@/app/(v1)/settings/_components/GeneralView";
import type { MerchantsTexts } from "@/app/(v1)/settings/_components/MerchantsView";
import type { SettingsNavTexts } from "@/app/(v1)/settings/_components/SettingsNav";
import type { ShellTexts } from "@/app/(v1)/_ui/Shell";

export interface V1Messages {
  shell: ShellTexts;
  common: CommonTexts;
  settingsNav: SettingsNavTexts;
  general: GeneralTexts;
  categories: CategoriesTexts;
  merchants: MerchantsTexts;
  accounts: AccountsTexts;
}
