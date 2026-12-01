# Expenses V1: decisions

The sources of truth, in priority order:
1. The user's implementation specification (2026-12-01).
2. The functional decisions in the design handoff.
3. The approved designs.
4. Existing app behaviour.

Every decision is dated. "Approved" means the user decided it explicitly. "Technical" means it falls within the delegated implementation autonomy.

## Approved by the user

### D-001 Refund recognition (2026-12-01)

**When a refund counts**
- A refund is recognised in the month it is **received**. It reduces that month's net expenses and budget consumption.
- A pending refund doesn't reduce confirmed net expenses.

**Link to the purchase**
- The original purchase is kept, and the refund links to it (`transaction_links.refund_of`).
- It inherits the original category allocations.
- A partial refund is allocated per item, or proportionally with manual adjustment.
- Full, partial and multiple refunds are all supported.

**What a refund never does**
- It is never income.
- It never generates extra envelope funding or savings allocations.
- A month's or a category's net figure can go below zero; that is valid.

**Effect on closings**
- A refund does **not** invalidate the closing of the purchase's month.
- A refund whose own date falls in an already-closed month does invalidate that month's closing, when appropriate.
- Correcting an erroneous historical transaction is a retroactive correction, so it invalidates the closing of the affected month.

### D-002 Envelope deficit policy (2026-12-01)

**Policies**
- The deficit policy is set per envelope, independently of the surplus policy (`savings` by default, `carry_over`, `reset`). The deficit policies are:
  - `carry_deficit`: the next month's available allocation is reduced by the deficit.
  - `deduct_from_savings`: the deficit is taken from allocated general savings.
  - `record_only` (**default**): overspending is recorded and nothing else changes.

**Constraints**
- Overspending is always visible in statistics and reports, whatever the policy.
- Policies move virtual allocations only. They never create an accounting expense or a bank transfer.
- If allocated savings are insufficient, closing requires an explicit resolution. Savings never silently go negative.
- Policy versions are historised by effective month.
- Closing shows the impact before confirmation, and closing and revalidation stay idempotent.
- Historical corrections propagate to the months that depend on them.

### D-003 PDF engine (2026-12-01)

**Engine**
- `puppeteer-core` + `@sparticuz/chromium`, or `-min` if the full package exceeds Vercel limits. Versions are pinned and compatible.
- It runs in a Node runtime route, not Edge, and is validated on a Vercel preprod deployment.

**Rendering**
- The report reuses the approved HTML/CSS design, with IBM Plex fonts (Latin and Hebrew) bundled.
- Fonts and charts must finish rendering before printing.
- A4 print CSS, page breaks, repeated table headers and page numbers.
- French, English and Hebrew (RTL).

**Generation**
- Reports are generated only from immutable closing snapshots, once per report version, and stored privately. They are never regenerated for a download or a resend.
- Chromium may not load any external or untrusted resource; request interception allows only inline content.
- The browser is always closed, including on failure.
- Generation is independent from closing validity and from email delivery.

**Tests**
- Long tables, mixed Hebrew and Latin text, negative amounts, multiple pages, grayscale printing.

### D-004 Production cutover (2026-12-01)

The cutover is controlled and runs under maintenance mode. Production migrations are decoupled from the Vercel build. The application version and the database state roll back together. The full procedure is rehearsed on preprod. See PLAN.md, Phase 13.

### D-005 Testing environments (2026-12-01)

**Tools**
- Vitest, fast-check, PGlite (fast integration) and Playwright.

**Real-Postgres tests**
- Critical tests also run on a real, isolated Neon `test` branch:
  - migrations and driver behaviour
  - atomicity
  - concurrency (closing, imports, mutations)
  - constraints and composite foreign keys
  - locking
  - idempotence
  - rollback
  - CLI ↔ service parity
- Environment selection is guarded. Tests never run against production.

### D-006 Receipt invariants (2026-12-01)

**External receipts**
- An external receipt can never create, or keep, a link to a personal transaction.
- This is enforced in the database (composite foreign key on `receipt_kind`, plus a CHECK) and in the domain services.

**Draft receipts**
- A draft receipt has no confirmed financial effect and produces no confirmed price observation.

**Tests**
- Integration tests attempt each invalid relationship.

### D-007 Envelope closing history (2026-12-01)

- There is one *effective* allocation per envelope and month. Every revision's allocation rows are kept.
- Reports show the allocation of the revision they validated.
- Only the effective allocation feeds later calculations.

### D-008 Sensitive data handling (2026-12-01)

**Where real data lives**
- Backups, extracted datasets and `restore-decisions.json` live outside the repo, in `~/expenses-backups/`. The folder is `chmod 700` and its dumps are encrypted with AES-256 (`openssl enc -pbkdf2`). The key is `~/.expenses-backup-key` (mode 600), outside that folder.

**Where it never appears**
- No real financial data in git, in docs, in commit messages, in logs or in test fixtures.
- Repo validation reports carry counts, pass/fail and hashes only.

### D-009 Prototype source access (2026-12-01)

**Problem**
- The Artifact read tool refuses any path containing "prototype".
- The design is rendered in a cross-origin iframe, so the files can't be fetched from the artifact page in Chrome either.

**Decision**
- The user downloads `project/` from the artifact's Files pane to a local folder outside the repo.
- Until then, the values that only the prototype defines stay **open** (O-001..O-006 below) and are implemented last within their phase.

## Conflicts between design documents, resolved

| # | Conflict | Resolution | Source used |
|---|---|---|---|
| C-01 | Mobile breakpoint is 760 px (DLV-04) or 720 px elsewhere | 720 px | README, architecture §2, tokens `bp-tablet` |
| C-02 | Discount/rounding residuals: CM-18 gives the "last cents to the main category"; DEC-23 and architecture §9 give largest remainder | Largest remainder, agorot, stable tie-break | Spec §10.3, DEC-23 |
| C-03 | Receipt type change: architecture §9 keeps a reconciled transaction "by default"; DEC-21 says never preselected | Nothing is ever preselected; an explicit decision is required | Spec §17.6, DEC-21 |
| C-04 | Receipts sit under Produits (architecture §1 tree) or under Magasins › Tickets | Commerce › Magasins › Tickets | Architecture §9, CM-01 |
| C-05 | Privacy levels are named off/standard/strict, visible/standard/strict, or "two levels" (README) | Three levels: visible / standard / strict | Spec §30 |
| C-06 | Sort and group options differ between handoff §3 and TX-03/04 | Sort by date / amount / category; group by day / week / month / category / merchant / none | Spec §24 |
| C-07 | Import has 11 stages in the design, 10 actions on its card | The 12 steps of spec §20.2 | Spec §20.2 |
| C-08 | Closing has 16 steps in the design | The 18 steps of spec §34.1 (the design's 16 plus report generation and sending) | Spec §34.1 |
| C-10 | "213 requirements" (handoff, spec) vs 212 in TRACEABILITY.md | 212: the design's row FD-01 is the header of the deliverables §13 table, not a requirement | `traceability.md` line FD-01, `deliverables.md` §13 |
| C-09 | The handoff counts 81 regression journeys; the results file holds 76 | Journeys are behavioural references only; production journeys are rewritten | Spec §42.3 |

## Technical decisions

| # | Decision | Why |
|---|---|---|
| T-001 | Everything stays in `apps/expenses`: `domain/` (pure), `server/` (services), `db/`, `scripts/expenses.ts` (CLI). No new workspace package. | Only one app uses it (CLAUDE.md: a package only when shared). |
| T-002 | Money is integer agorot stored as `bigint`, mapped to `number` behind a safe-integer guard. Quantities are integer milli-units. Interest rates are integer millionths of a percent (1e-4 %, so 4.5 % = 45 000). | Spec §7.1. Exact arithmetic. |
| T-003 | Business dates are date-only strings `YYYY-MM-DD` in the Asia/Jerusalem calendar. Event timestamps are `timestamptz`. | Spec §7.2. No shift through UTC. |
| T-004 | The drivers are `neon-http` for reads and simple writes, and `neon-serverless` `Pool` (WebSocket) for interactive transactions: closing, import, rollback, merges. | Interactive transactions and locks are needed. |
| T-005 | Report PDFs are stored in Postgres (`bytea`) and served through an authenticated route. | Small and private, with no new infrastructure. |
| T-006 | Durable work goes in a `jobs` table: claimed atomically, processed through `after()`, then swept by a Vercel cron route guarded by `CRON_SECRET`. | Spec §36: no untracked asynchronous work. |
| T-007 | Icons come from `lucide-react`; charts are hand-built SVG components with a table alternative. | Design: Lucide; no chart library in the repo. |
| T-008 | Two root layouts via route groups: `app/(legacy)` (the current UI, URLs unchanged) and `app/(v1)` (the new UI). New V1 sections use new URLs (`/statistics`, `/transactions`, `/commerce`, `/review`, `/settings`); the legacy pages are removed at the UI switch. | Build V1 on preprod without breaking the legacy app; a full reload between groups keeps the CSS isolated. |
| T-009 | Design CSS: the approved `bundle.css` copied as `app/(v1)/ex/components.css`, tokens scoped to `html.ex-app`; the design's `--accent` renamed `--ex-accent` (HeroUI uses `--accent` as its primary colour, mapped to `--brand`). | The exact approved styles, without leaking into legacy pages or fighting HeroUI. |
| T-010 | Controls stay HeroUI through `@repo/ui` (repo rule) and wear the design's `ex-*` classes; new HeroUI re-exports: dropdown, drawer, tooltip. | CLAUDE.md rule + design fidelity; unlayered `ex-*` CSS wins over HeroUI's layered defaults. |
| T-011 | Theme, language, direction and privacy level come from the user's preferences (database) and are rendered by the server on `<html>`; masked figures render **no digits** (Amount / Percent / Sensitive), the design CSS gives the mask look. | No flash at load; nothing to copy or read aloud when masked (spec §30); no DOM text replacement. |
| T-012 | V1 i18n: component-owned `XxxTexts`, dictionaries `i18n/v1/{fr,en,he}.ts` (`satisfies V1Messages`), locale from preferences (rendered by the server). | The repo's i18n pattern, without the legacy localStorage flash. |
| T-013 | Sections not built yet show an honest placeholder ("coming in a later step"), never a fake screen. | Never claim unimplemented functionality. |

## Open: requires the prototype source (or a user decision)

| # | Topic | Needed by |
|---|---|---|
| O-001 | The 6 default dashboard KPIs | Phase 8 |
| O-002 | The 12 dimensions and 5 metrics of Custom Analysis | Phase 8 |
| O-003 | The content of the 6 report pages | Phase 10 |
| O-004 | Projection scenario defaults and their units | Phase 9 |
| O-005 | The third shopping price reference (spec §19.2 says "historical average"; this is probably settled by the spec) | Phase 6 |
| O-006 | Display labels for the closing steps | Phase 10 |
