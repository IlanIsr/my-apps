# Expenses V1 — Phase 13 QA checklist (independent QA by ChatGPT Work, and physical devices)

For an independent reviewer who has the public repository and the Preview, but neither the real data nor the protected folder. Report each item as **pass / fail / not checked**, with the evidence: file and line, URL, screenshot. Results that carry figures go to the user privately, never into the repository.

**Boundaries:**
- No production URL is used for anything but reading the sign-in page.
- On the Preview, read and navigate only. Its `preprod` data is the accepted synthetic dataset; a write would change it.
- Interaction checks that write are listed in §4, for the user.

## 1. Documents (repository, branch `expenses-v1`)

- [ ] `docs/v1/CUTOVER.md` is consistent:
  - every window step has an owner, a command or action, and a pass condition;
  - every **[user]** and **[approval]** step is one a human performs or authorises;
  - the rollback names both the application and the database;
  - the go / no-go list matches §7 of the same file.
- [ ] The readiness corrections (D-055) are in the runbook:
  - **B1:** step 10 sets `AI_PHOTO_ENABLED=0`.
  - **R1:** the final recovery point (step 7) comes after maintenance, freeze, draining and the manifest check, and is verified before going on.
  - **R2:** the candidate stays frozen through steps 10–14, and its writes come back at step 15 only, on the user's explicit approval, immediately before reopening.
  - **R3:** the rollback:
    - names the deployment to return to (recorded at step 4) and its maintenance state;
    - restores the Production variables;
    - reverts the merge commit without rewriting `main`;
    - relies on Vercel's assignment pause after a rollback, and on the build check, against an unintended deployment.
  - **R4:** the post-cutover export is preserved and checked complete. Its replay needs the user's confirmation, and the runbook says it was not rehearsed.
  - **R5:** the six other applications have a recorded baseline, a check at step 12, and a recovery (§5.3).
- [ ] The final QA findings (D-056) are in the runbook:
  - §5 is a decision matrix by the cutover's actual state (1–6), identified by `cutover-state.mjs`. It has no unconditional `vercel rollback`, and no revert of an unpushed merge. A legacy deployment opens only after its database is unfrozen and checked.
  - §5.2 preserves post-cutover writes in order: maintenance, freeze, revocation, draining, export, verification export, comparison of business content, record.
  - `freeze.mjs status` exits 1 on any failed check.
  - Step 11 merges the exact accepted SHA after `merge-preflight`.
- [ ] `docs/v1/INCIDENT-2026-12-10.md` states the root cause, impact, contributing factors, recovery checks and preventive measures, and holds no amount, no credential and no personal detail.
- [ ] `INFRASTRUCTURE_BUDGET.md` (repository root) applies to every app: preflight, stopping rules, the per-project / per-organization facts. The repository's `CLAUDE.md` points to it.
- [ ] Nothing in the diff `expenses-v1-phase12-accepted..expenses-v1-phase13-candidate` profiles the real data: no counts by month or category, no merchant, no amount (`CODING_STANDARDS.md` § Privacy).

## 2. Code prerequisites (read the code and its tests)

- [ ] **P13-1, the build never migrates.**
  - `package.json` `build` starts with `scripts/db/build-check.mjs`, a read-only transaction; it fails unless the journal equals the code's.
  - `scripts/db/migrate.mjs` is a dry run unless `--apply`; production also needs `--confirm-prod`.
  - Tests: `tests/unit/db-migrations.test.ts`.
- [ ] **P13-2, maintenance.**
  - Implementation: `lib/v1/maintenance.ts`, with the gate in `proxy.ts` placed first.
    - Any unknown value means `closed`.
    - `read-only` lets GET/HEAD and the sign-in server action through.
    - It never lets through a GET with a persistent effect: the job routes, and the exports, whose downloads are audited. The export route also refuses by itself (`maintenanceRefusal`).
  - No other GET route or page writes, except the default categories, which are skipped during maintenance. The reviewer checks this claim in `app/api/**/route.ts` and the pages' server calls.
  - Writes are refused in the server actions (`lib/v1/action.ts`), the jobs (`server/jobs.ts`) and the CLI (`--maintenance-override` only).
  - A first visit creates no default categories.
  - Tests:
    - `tests/unit/maintenance.test.ts` and `tests/unit/export-route-maintenance.test.ts`: refused during maintenance; served and audited outside it.
    - Journeys: `tests/e2e-maintenance/maintenance.spec.ts`. They cover writes refused, and the essential read-only journeys, also against a write-frozen runtime role (`target.ts`).
    - `tests/e2e/zz-closing.spec.ts` (export audited).
- [ ] **Rollback safety.** `tests/unit/db-migrations.test.ts`: a V1 build refuses the legacy journal. `scripts/cutover/deployment-rules.mjs` and its test `tests/unit/cutover-deployments.test.ts` decide what each application's deployment became after the merge.
- [ ] **Legacy addresses.** `lib/v1-routes.ts` `legacyRedirect` sends every page of the previous application to its V1 equivalent with a temporary redirect. Test: `tests/unit/v1-routes.test.ts`, which covers every folder of `app/(legacy)`.
- [ ] **Email off (D-4).** Without a provider key, the report settings say nothing is sent (`data-testid="mail-off"`, fr / en / he). Tests: `tests/unit/mail-availability.test.ts`, `tests/e2e/zz-closing.spec.ts`.
- [ ] **Receipt photo (D-5).** It is refused without a session, while disabled, for non-images, and during maintenance; no image is kept. Test: `tests/unit/receipt-photo.test.ts`.

## 3. Preview (synthetic data), read-only

URL: the latest Preview of `expenses-v1` (Vercel Authentication, then the Clerk development test user).

- [ ] The deployment's build log shows « database current (34 / 34 migrations) — the build migrates nothing ».
- [ ] `/`, `/stats`, `/receipts`, `/products`, `/import`, `/export` redirect (307) to `/statistics`, `/commerce/…`, `/transactions/imports/new` and `/settings/data`.
- [ ] Statistics, register, commerce, projections, closings, settings: each opens without error in French, English and Hebrew (right to left), in light and dark mode, at 375 px and at 1440 px.
- [ ] Settings › Reports: the Preview has an email provider key, so the « email not available » notice is correctly **absent** there. Production has none (D-4). Check the notice through its test (`tests/unit/mail-availability.test.ts`) instead.
- [ ] A stored report's PDF opens: page numbers are present, the fonts are embedded, and Hebrew is readable.
- [ ] Privacy eye: the visible, standard and strict levels mask amounts everywhere on the page, charts included.

## 4. Physical devices (the user)

Deferred to the backlog (D-055), except the user's smoke tests at the cutover (`CUTOVER.md` step 14). The receipt photo reading stays off until its own production-specific check.

- [ ] **Android (Chrome).** Sign-in, quick add, register, statistics and a PDF download, on a phone.
- [ ] **iPhone (Safari).**
  - The same journeys.
  - The keyboard never hides the focused field.
  - Camera barcode scanning (ZXing on iPhone), including a refused permission and a cancel.
- [ ] **Android camera** (DEC-25): grant, refuse, a real scan, cancel; nothing is stored.
- [ ] **Receipt photo reading.** Only if the user enables `AI_PHOTO_ENABLED` (D-5): one synthetic receipt on the Preview, then once in production with a real receipt, never stored.
- [ ] **Screen readers.** TalkBack, a re-check deferred with approval (A11Y-001, Trello https://trello.com/c/nFx87loU), and VoiceOver: navigation landmarks, dialogs, the amount masking announcement.
- [ ] **Print.** A report PDF printed in grayscale stays readable.

## 5. What the reviewer reports

Report the following:
- one line per item, with pass, fail or not checked;
- for each fail: the steps, the expected result and the observed result;
- anything in the runbook that a person executing it on the day could misread.

A recommendation to go or not to go stays the user's decision (`CUTOVER.md` §7).
