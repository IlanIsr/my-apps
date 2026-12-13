/**
 * Root layout of the V1 interface (route group `(v1)`; the legacy pages
 * keep their own root layout in `(legacy)`). Everything that affects the
 * first paint comes from the user's saved preferences and is rendered on the
 * server: language and direction, theme, privacy level — so no amount ever
 * flashes and nothing reflows at load.
 */

import "./v1.css";

import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans, IBM_Plex_Sans_Hebrew } from "next/font/google";

import { AuthProvider } from "@repo/auth/provider";

import { DIR, v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";

import { PRIVACY_ATTR, startPrivacy } from "@/domain/preferences";
import { V1Providers } from "./_ui/Providers";
import { SectionsProvider } from "./_ui/Section";
import { Shell } from "./_ui/Shell";
import { QuickAdd } from "./transactions/_components/QuickAdd";

const plexSans = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-plex-sans", display: "swap" });
const plexHebrew = IBM_Plex_Sans_Hebrew({ subsets: ["hebrew"], weight: ["400", "500", "600"], variable: "--font-plex-hebrew", display: "swap" });
const plexMono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-plex-mono", display: "swap" });

const ENV_TITLE_PREFIX = process.env.VERCEL_ENV === "preview" ? "[preprod] " : process.env.VERCEL_ENV === "production" ? "" : "[dev] ";

/**
 * The title, and the commit this deployment serves as `<meta name="expenses-build">` (public — the repository is
 * public): an independent reviewer reads which commit a Preview runs from the page itself. Read per request.
 */
export function generateMetadata(): Metadata {
  const build = process.env.VERCEL_GIT_COMMIT_SHA;
  return { title: `${ENV_TITLE_PREFIX}Expenses`, ...(build ? { other: { "expenses-build": build } } : {}) };
}

export default async function V1RootLayout({ children }: { children: React.ReactNode }) {
  const { prefs, locale } = await v1Session();
  const t = v1Dictionary(locale);
  const initial = startPrivacy(prefs.privacy);
  return (
    <html
      lang={locale}
      dir={DIR[locale]}
      data-theme={prefs.theme}
      data-privacy={PRIVACY_ATTR[initial]}
      data-density={prefs.display.density}
      className={`ex-app ${plexSans.variable} ${plexHebrew.variable} ${plexMono.variable}`}
    >
      <body>
        <AuthProvider>
          <V1Providers locale={locale} initialLevel={initial} eyeLevel={prefs.privacy.eyeLevel} decimals={prefs.display.decimals}>
            <Shell t={t.shell} reviewCount={0} quickAdd shortcuts={prefs.shortcuts.enabled}>
              {/* collapsible sections everywhere (À vérifier, Transactions, Commerce…) get their names and remembered state */}
              <SectionsProvider value={{ collapsed: prefs.sections.collapsed, mode: prefs.sections.mode, labels: t.common.sections }}>{children}</SectionsProvider>
            </Shell>
            <QuickAdd t={t.quickAdd} c={t.common} />
          </V1Providers>
        </AuthProvider>
      </body>
    </html>
  );
}
