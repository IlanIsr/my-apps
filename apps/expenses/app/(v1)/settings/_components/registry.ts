/**
 * Settings structure (design `SGROUPS` / `SPAGES`): nine groups, each page
 * tagged with its change kind. Only pages that exist are listed; a group
 * appears once one of its pages is built.
 */
import {
  Bookmark,
  CalendarClock,
  ListChecks,
  Star,
  ChartPie,
  Database,
  Download,
  FileText,
  Gauge,
  History,
  HandCoins,
  Landmark,
  Mail,
  type LucideIcon,
  Repeat,
  Target,
  Wallet,
  Settings,
  ShoppingBasket,
  Store,
  Tags,
} from "lucide-react";

export type ChangeKind = "configuration" | "calculation" | "reference" | "sensitive";

export const SETTINGS_GROUPS = [
  { key: "general", icon: Settings },
  { key: "refs", icon: Landmark },
  { key: "budget", icon: Gauge },
  { key: "commit", icon: HandCoins },
  { key: "auto", icon: CalendarClock },
  { key: "shop", icon: ShoppingBasket },
  { key: "analytics", icon: ChartPie },
  { key: "admin", icon: Database },
  { key: "reports", icon: FileText },
] as const satisfies readonly { key: string; icon: LucideIcon }[];

export type SettingsGroup = (typeof SETTINGS_GROUPS)[number]["key"];

export const SETTINGS_PAGES = [
  { key: "general", group: "general", href: "/settings/general", icon: Settings, kind: "configuration" },
  { key: "categories", group: "refs", href: "/settings/categories", icon: Tags, kind: "reference" },
  { key: "merchants", group: "refs", href: "/settings/merchants", icon: Store, kind: "reference" },
  { key: "accounts", group: "refs", href: "/settings/accounts", icon: Landmark, kind: "reference" },
  { key: "budgets", group: "budget", href: "/settings/budgets", icon: Gauge, kind: "calculation" },
  { key: "envelopes", group: "budget", href: "/settings/envelopes", icon: Wallet, kind: "calculation" },
  { key: "goals", group: "budget", href: "/settings/goals", icon: Target, kind: "configuration" },
  { key: "commitments", group: "commit", href: "/settings/commitments", icon: HandCoins, kind: "reference" },
  { key: "recurring", group: "auto", href: "/settings/recurring", icon: Repeat, kind: "calculation" },
  { key: "favorites", group: "auto", href: "/settings/favorites", icon: Star, kind: "configuration" },
  { key: "importRules", group: "auto", href: "/settings/import-rules", icon: ListChecks, kind: "calculation" },
  { key: "shopping", group: "shop", href: "/settings/shopping", icon: ShoppingBasket, kind: "calculation" },
  { key: "views", group: "analytics", href: "/settings/views", icon: Bookmark, kind: "configuration" },
  { key: "projections", group: "analytics", href: "/settings/projections", icon: CalendarClock, kind: "calculation" },
  { key: "admin", group: "admin", href: "/settings/admin", icon: Database, kind: "configuration" },
  { key: "history", group: "admin", href: "/settings/history", icon: History, kind: "configuration" },
  { key: "bulk", group: "admin", href: "/settings/bulk", icon: ListChecks, kind: "sensitive" },
  { key: "data", group: "admin", href: "/settings/data", icon: Download, kind: "sensitive" },
  { key: "reports", group: "reports", href: "/settings/reports", icon: Mail, kind: "configuration" },
] as const satisfies readonly { key: string; group: SettingsGroup; href: string; icon: LucideIcon; kind: ChangeKind }[];

export type SettingsPage = (typeof SETTINGS_PAGES)[number]["key"];

export const pageOf = (key: SettingsPage) => SETTINGS_PAGES.find((p) => p.key === key)!;
