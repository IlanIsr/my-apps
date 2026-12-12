# CLAUDE.md

See `TECHNICAL_RULES.md` for working preferences (conciseness, scope, styling).

## What this repo is

A personal pnpm + Turborepo monorepo holding **multiple independent web apps** plus shared packages. The apps are not one product and not one Next.js app with many routes — the separation is intentional. Each app is independently deployable, has its own backend resources (its own Neon project), and will eventually have its own subdomain, while still consuming shared workspace packages.

Each app's description, data model, routes and deployment are in **its own `apps/<app>/CLAUDE.md`** — read it before working on that app:

- `app-1` (:3000) — Hebrew-calendar tools; `/anniversaries` = family Hebrew-anniversary manager (Neon + Google Calendar sync), `/converter`. Lives on `anniversaries.dev`, its own Clerk application.
- `panini` (:3001) — Classeur Panini, a sticker-album tracker (`panini.myappshub.dev`).
- `landing` (:3002) — `myappshub.dev`, one button per app — add a new app to `app/page.tsx`.
- `training` (:3003) — personal exam trainer and study tracking (`training.myappshub.dev`).
- `expenses` (:3004) — personal finance tracker (`expenses.myappshub.dev`); **V1 in production since 2026-12-11 with the user's real financial data** — read `apps/expenses/CLAUDE.md` before any work (new work from `main` on a dedicated branch; production data changes and deployments only with explicit authorisation; never delete protected resources; public repo: no private financial data).
- `sournois` (:3005) — French word game, public — no Clerk, no backend (`sournois.myappshub.dev`).
- `translation` (:3006) — notarial translation workbench, Hebrew → French / English, with Claude (`translation.myappshub.dev`).

- Shared packages (`@repo/ui`, `@repo/auth`, `@repo/hebcal`, `@repo/anniversaries`, …), styling (Tailwind v4, HeroUI) and **Auth (Clerk v7)**: `packages/CLAUDE.md` — read it before touching a package, a sign-in page, `proxy.ts` or a HeroUI control.
- The i18n pattern every app follows (component-owned text types): `apps/app-1/CLAUDE.md` § i18n.
- Review standards (read at review time): `CODING_STANDARDS.md`.
- Before a database-heavy campaign (full e2e suite, real-database tests, rehearsal, branch copies, full-data verification): preflight and stopping rules in `INFRASTRUCTURE_BUDGET.md`, since a project's branches share production's quota.

All apps except `sournois` (public) are gated behind Clerk auth — see `packages/CLAUDE.md` § Auth.

GitHub: `IlanIsr/my-apps` (branch `main`). `gh` is installed and authenticated as `IlanIsr`; `gh auth setup-git` is configured, so git/gh over HTTPS work without prompting.

Requires Node >= 24 and pnpm 11 (`packageManager` is pinned to `pnpm@11.25.0`).

### Architecture rules to preserve

- Apps are independent and independently buildable/deployable, each with its own backend resources — do not merge them. (app-1, panini and training → Vercel + their own Neon project each; landing → Vercel `myappshub`, no backend.)
- Shared code lives in `packages/*`. An app must never import source from another app. A concern used by more than one app becomes a package.
- Don't over-engineer shared packages. **Every UI control comes from HeroUI through `packages/ui`** (`@repo/ui/*`) — never import `@heroui/react` from an app, and don't hand-roll a `<button>` / `<input>` / `<select>` / checkbox in app-1 or panini (each has `app/components/Button`, `TextInput`, `Select`, `Checkbox` — plus `Segmented` in app-1 — sitting on `@repo/ui`). Occurrences are never edited one by one (the per-event editor was removed); they follow from the Hebrew date.
- Prefer simple, maintainable solutions. Preserve the working pnpm + Turborepo setup and each app's deployment wiring (Vercel for app-1 and panini).

## Commands

Run from the repo root; Turborepo fans tasks out across the workspace.

- `pnpm dev` — run all apps (app-1 :3000, panini :3001, landing :3002, training :3003, expenses :3004, sournois :3005, translation :3006)
- `pnpm --filter app-1 dev` — run a single app
- `pnpm build` — build all (respects `^build` order)
- `pnpm lint` — ESLint across the workspace (`--max-warnings 0`, so warnings fail)
- `pnpm check-types` — `next typegen && tsc --noEmit` per package
- `pnpm format` — Prettier write over all `.ts/.tsx/.md`
- `pnpm test` — Vitest where an app defines it (today: `expenses`, unit + in-memory integration tests)

Guardrails: CI (`.github/workflows/ci.yml`) runs lint, types and tests on every push. Git hooks live in `.githooks/` — enable once per clone with `git config core.hooksPath .githooks`.

`next dev` writes each app's server log to `apps/<app>/.next/dev/logs/next-development.log`.

### Env vars

Next only reads `.env*` from an app's own directory. `@repo/env/load` (imported at the top of every `apps/*/next.config.js`) backfills from a **monorepo-root `.env`** with `override: false` — so **only values shared across apps** (the Clerk keys) live in root `.env` (git-ignored; see `.env.example`), and **app-specific values live in the app's own `apps/<name>/.env`** — notably each app's `DATABASE_URL` (app-1's in `apps/app-1/.env`, panini's in `apps/panini/.env`). Never put a `DATABASE_URL` in the root `.env`: it would leak into every app that doesn't set its own. Production sets vars per deployment (Vercel project env vars for app-1 / panini; App Hosting backend for landing), which also win (nothing is committed).

## Toolchain notes

- TypeScript `7.0.2` (native compiler) across apps and packages. `@repo/eslint-config` additionally aliases `typescript` to `npm:@typescript/typescript6@6.0.2` for `typescript-eslint` compatibility.
- ESLint 10 flat config only. Each app's `eslint.config.js` just re-exports `nextJsConfig` from `@repo/eslint-config/next-js`. Note `eslint-plugin-react-hooks` v7 flags the `useEffect(() => setMounted(true))` mount pattern — drive theme-dependent rendering off the `.dark` class in CSS instead.
- All apps: Next.js 16 App Router, React 19, `"type": "module"`, root `app/` dir. app-1 and panini also have `lib/` and `i18n/` dirs and a `@/*` → `./*` tsconfig path alias (landing is too small to need one).

## Domains

DNS for `myappshub.dev` and `anniversaries.dev` is at Cloudflare. `ilanisr.is-a.dev` is registered (is-a-dev/register#50502, merged 2026-09-03) and unused.

Before changing anything deploy/backend-related, inspect the actual current repo + Vercel + Neon state — setup may have progressed since this was written.
