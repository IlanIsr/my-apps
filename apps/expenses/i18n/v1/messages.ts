/**
 * V1 messages: assembled from the texts types each component owns (the
 * repo's i18n pattern). Add a string to the component's `XxxTexts` type,
 * then to fr.ts, en.ts and he.ts.
 */

import type { AccountsTexts } from "@/app/(v1)/settings/_components/AccountsView";
import type { CategoriesTexts } from "@/app/(v1)/settings/_components/CategoriesView";
import type { CategoryEditorTexts } from "@/app/(v1)/settings/_components/CategoryEditor";
import type { CommonTexts } from "@/app/(v1)/settings/_components/common";
import type { GeneralTexts } from "@/app/(v1)/settings/_components/GeneralView";
import type { MerchantEditorTexts } from "@/app/(v1)/settings/_components/MerchantEditor";
import type { MerchantsTexts } from "@/app/(v1)/settings/_components/MerchantsView";
import type { SettingsNavTexts } from "@/app/(v1)/settings/_components/SettingsNav";
import type { ShellTexts } from "@/app/(v1)/_ui/Shell";
import type { BulkPageTexts } from "@/app/(v1)/settings/_components/BulkRecategorizeView";
import type { FavoritesTexts } from "@/app/(v1)/settings/_components/FavoritesView";
import type { ViewsTexts } from "@/app/(v1)/settings/_components/ViewsView";
import type { QuickAddTexts } from "@/app/(v1)/transactions/_components/QuickAdd";
import type { RegisterTexts } from "@/app/(v1)/transactions/_components/RegisterView";
import type { RulesTexts } from "@/app/(v1)/settings/_components/RulesView";
import type { BudgetingTexts } from "@/app/(v1)/statistics/budgets/_components/texts";
import type { CommitmentSettingsTexts, FinanceTexts } from "@/app/(v1)/statistics/finances/_components/texts";
import type { FrequencyTexts } from "@/app/(v1)/transactions/planned/_components/labels";
import type { PlannedTexts } from "@/app/(v1)/transactions/planned/_components/PlannedView";
import type { CommerceTexts } from "@/app/(v1)/commerce/_components/texts";
import type { ImportTexts } from "@/app/(v1)/transactions/imports/_components/texts";

export interface V1Messages {
  shell: ShellTexts;
  common: CommonTexts;
  settingsNav: SettingsNavTexts;
  general: GeneralTexts;
  categories: CategoriesTexts;
  categoryEditor: CategoryEditorTexts;
  merchants: MerchantsTexts;
  merchantEditor: MerchantEditorTexts;
  accounts: AccountsTexts;
  quickAdd: QuickAddTexts;
  register: RegisterTexts;
  favorites: FavoritesTexts;
  views: ViewsTexts;
  bulkPage: BulkPageTexts;
  finance: FinanceTexts;
  planned: { page: PlannedTexts; frequency: FrequencyTexts };
  rules: RulesTexts;
  commitmentSettings: CommitmentSettingsTexts;
  budgeting: BudgetingTexts;
  commerce: CommerceTexts;
  imports: ImportTexts;
}
