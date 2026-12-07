"use server";

/**
 * V1 server actions (Settings and the shell). Each one is a thin wrapper:
 * owner from the session, input validated by the service, result as
 * `{ ok, data | error }`.
 */

import { type ActionResult, runAction } from "@/lib/v1/action";
import * as accounts from "@/server/accounts";
import * as categories from "@/server/categories";
import * as merchants from "@/server/merchants";
import * as preferences from "@/server/preferences";

type Prefs = preferences.Preferences;

// ── preferences ──────────────────────────────────────────────────────────────

export async function savePreferencesAction(patch: preferences.DeepPartial<Prefs>): Promise<ActionResult<Prefs>> {
  return runAction(({ db, ctx }) => preferences.updatePreferences(db, ctx, patch), { revalidate: "/settings" });
}

/** The eye: current masking state and / or the eye level. */
export async function setPrivacyAction(patch: { active?: Prefs["privacy"]["active"]; eyeLevel?: Prefs["privacy"]["eyeLevel"] }) {
  return runAction(({ db, ctx }) => preferences.updatePreferences(db, ctx, { privacy: patch }), { readOnly: true });
}

export async function setSectionCollapsedAction(section: string, collapsed: boolean): Promise<ActionResult<Prefs>> {
  return runAction(({ db, ctx }) => preferences.updatePreferences(db, ctx, { sections: { collapsed: { [section]: collapsed } } }), { readOnly: true });
}

/** Resets whole preference sections (general reset, collapsed-section reset). */
export async function resetPreferencesAction(keys: (keyof Prefs)[]): Promise<ActionResult<Prefs>> {
  return runAction(({ db, ctx }) =>
    preferences.replacePreferenceSections(db, ctx, Object.fromEntries(keys.map((k) => [k, preferences.DEFAULT_PREFERENCES[k]]))),
  );
}

// ── categories ───────────────────────────────────────────────────────────────

export async function createCategoryAction(input: Parameters<typeof categories.createCategory>[2]) {
  return runAction(({ db, ctx }) => categories.createCategory(db, ctx, input));
}
export async function updateCategoryAction(id: string, input: Parameters<typeof categories.updateCategory>[3]) {
  return runAction(({ db, ctx }) => categories.updateCategory(db, ctx, id, input));
}
export async function archiveCategoryAction(id: string, archived: boolean) {
  return runAction(({ db, ctx }) => categories.setCategoryArchived(db, ctx, id, archived));
}
export async function reorderCategoriesAction(ids: string[]) {
  return runAction(({ db, ctx }) => categories.reorderCategories(db, ctx, ids));
}
/** The merge preview; `choices` (budget / envelope decisions, SET-06) give the resulting budget and totals. */
export async function previewCategoryMergeAction(sourceId: string, targetId: string, choices: unknown = {}) {
  return runAction(({ db, ctx }) => categories.previewCategoryMerge(db, ctx, sourceId, targetId, undefined, choices), { readOnly: true });
}
export async function mergeCategoriesAction(sourceId: string, targetId: string, expected: { token: string }, choices: unknown, reason: string) {
  return runAction(({ db, ctx }) => categories.mergeCategories(db, { ...ctx, reason: reason.trim().slice(0, 200) || undefined }, sourceId, targetId, { token: String(expected?.token ?? "") }, choices));
}

// ── merchants and stores ─────────────────────────────────────────────────────

export async function saveMerchantAction(id: string | null, input: Parameters<typeof merchants.saveMerchant>[3]) {
  return runAction(({ db, ctx }) => merchants.saveMerchant(db, ctx, id, input));
}
export async function archiveMerchantAction(id: string, archived: boolean) {
  return runAction(({ db, ctx }) => merchants.setMerchantArchived(db, ctx, id, archived));
}
export async function previewMerchantMergeAction(sourceId: string, targetId: string) {
  return runAction(({ db, ctx }) => merchants.previewMerchantMerge(db, ctx, sourceId, targetId), { readOnly: true });
}
export async function mergeMerchantsAction(sourceId: string, targetId: string, expected: { transactions: number; transactionsTotal: number }) {
  return runAction(({ db, ctx }) => merchants.mergeMerchants(db, ctx, sourceId, targetId, expected));
}
export async function createStoreAction(input: Parameters<typeof merchants.createStore>[2]) {
  return runAction(({ db, ctx }) => merchants.createStore(db, ctx, input));
}
export async function updateStoreAction(id: string, input: Parameters<typeof merchants.updateStore>[3]) {
  return runAction(({ db, ctx }) => merchants.updateStore(db, ctx, id, input));
}
export async function archiveStoreAction(id: string, archived: boolean) {
  return runAction(({ db, ctx }) => merchants.setStoreArchived(db, ctx, id, archived));
}
export async function previewStoreChangeAction(storeId: string) {
  return runAction(({ db, ctx }) => merchants.previewStoreChange(db, ctx, storeId), { readOnly: true });
}
export async function moveStoreAction(storeId: string, merchantId: string, expected: merchants.StoreImpact) {
  return runAction(({ db, ctx }) => merchants.moveStore(db, ctx, storeId, merchantId, expected));
}
export async function mergeStoresAction(sourceId: string, targetId: string, expected: merchants.StoreImpact) {
  return runAction(({ db, ctx }) => merchants.mergeStores(db, ctx, sourceId, targetId, expected));
}
export async function dismissDuplicateAction(entity: "merchant" | "store", a: string, b: string) {
  return runAction(({ db, ctx }) => merchants.dismissDuplicate(db, ctx, entity, a, b));
}

// ── accounts, cards, payment methods ─────────────────────────────────────────

export async function createAccountAction(input: Parameters<typeof accounts.createAccount>[2]) {
  return runAction(({ db, ctx, today }) => accounts.createAccount(db, ctx, input, today));
}
export async function updateAccountAction(id: string, input: Parameters<typeof accounts.updateAccount>[3]) {
  return runAction(({ db, ctx }) => accounts.updateAccount(db, ctx, id, input));
}
export async function archiveAccountAction(id: string, archived: boolean) {
  return runAction(({ db, ctx }) => accounts.setAccountArchived(db, ctx, id, archived));
}
export async function createCardAction(input: Parameters<typeof accounts.createCard>[2]) {
  return runAction(({ db, ctx, today }) => accounts.createCard(db, ctx, input, today));
}
export async function updateCardAction(id: string, input: Parameters<typeof accounts.updateCard>[3]) {
  return runAction(({ db, ctx }) => accounts.updateCard(db, ctx, id, input));
}
export async function archiveCardAction(id: string, archived: boolean) {
  return runAction(({ db, ctx }) => accounts.setCardArchived(db, ctx, id, archived));
}
export async function changeCardConfigAction(
  cardId: string,
  config: Parameters<typeof accounts.changeCardConfig>[3],
  from: Parameters<typeof accounts.changeCardConfig>[4],
) {
  return runAction(({ db, ctx, today }) => accounts.changeCardConfig(db, ctx, cardId, config, from, today));
}
export async function createPaymentMethodAction(input: Parameters<typeof accounts.createPaymentMethod>[2]) {
  return runAction(({ db, ctx }) => accounts.createPaymentMethod(db, ctx, input));
}
export async function archivePaymentMethodAction(id: string, archived: boolean) {
  return runAction(({ db, ctx }) => accounts.setPaymentMethodArchived(db, ctx, id, archived));
}
