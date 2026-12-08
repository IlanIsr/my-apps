# Expenses CLI (Phase 10, DECISIONS D-024, D-025)

The CLI runs the **same services** as the app (validation, locks, audit, owner isolation, closing invalidation). It never bypasses a rule and embeds no AI assistant.

```
pnpm --filter expenses cli <command> --env <preprod|e2e|test|real|prod> --owner <Clerk user id> [--json] [--apply]
```

- `--env` is mandatory. The database URL of that environment (`scripts/cli-targets.json`: `DATABASE_URL` from `apps/expenses/.env` for preprod, `.env.e2e.local`, `.env.test.local`, `EXPENSES_PROD_DATABASE_URL`; `real` = the Phase 12 real-data branch, `EXPENSES_REAL_DATABASE_URL`, kept only in the protected folder) is refused unless its Neon endpoint is the environment's. Production also needs `--confirm-prod`.
- `--owner` is mandatory: every command reads and writes that owner's data only.
- **Read-only by default**: a command that changes data only says what it would do; add `--apply` to do it.
- `--json` prints one JSON object per command on stdout. By default the output contains no amount, no email address and no credential; files are written only where `--out` / `--plan` say.
- **Financial output, explicitly asked** (D-025): `--amounts --json` adds the amounts an analysis or a monthly review needs (integer agorot, `moneyUnit: "agorot"`): see the table. It is owner-scoped like everything else and each such output is recorded in the audit (`entity = cli`, `action = financial-output`: the command and its scope, never the figures).
- Operational messages and errors go to **stderr** as codes only (`error: …`, `refused: …`, `failed: <type>`): never an amount, an address, a credential or a connection string.
- Audit origin `script`; `--claude` records the run as a Claude-assisted correction (`claude_cli`).

| Command | What it does |
|---|---|
| `status [--amounts --json]` | Months with their closing state, revision, coverage, report state; with `--amounts`, each validated version's headline figures (income, net, net flow, potential savings, budget balance) |
| `month <month> --amounts --json` | The month for an analysis: the validated version (frozen snapshot) and the live computation by the canonical engines (`validated: false`; `partial` for the current month), with what changed since the validation |
| `register --from YYYY-MM-DD --to YYYY-MM-DD [--perspective purchase\|settlement] --amounts --json` | The operations of the period, one row per category line (dates, kind, status, funding, category, amount, merchant, store, payment, reconciled) |
| `quality [--amounts --json]` | Open « À vérifier » points (kind, severity, months, counts; with `--amounts`, their amounts and subjects) |
| `closing start <month> [--apply]` | Starts the month's closing |
| `closing review <month> --steps budgets,envelopes,allocations,savings,summary [--apply]` | Marks review steps |
| `closing notes <month> --text "…" [--apply]` | Sets the closing notes |
| `closing preview <month> [--plan file] [--amounts --json]` | Steps, blocks, warnings, confirmability; `--plan` writes the plan (data revision + content hash, warning keys and fingerprints — no figure); with `--amounts`, the **impact** of confirming: new version or not, the envelope allocations it would record (virtual), the change of allocated savings, deficits needing a resolution, the figures it would freeze, the differences from the version in force |
| `closing ack <month> --plan file [--apply]` | Acknowledges the warnings listed in the plan (refused if one changed) |
| `closing confirm <month> --plan file [--apply] [--amounts --json]` | Confirms — refused when the month changed since the plan (stale) or is not confirmable; the dry run (no `--apply`) shows the same impact with `--amounts` |
| `closing revalidate <month> [--reason "…"] [--apply]` | Reopens a closed / changed month for a new version |
| `reports list` | Report versions, languages, states, deliveries |
| `reports run [--apply]` | Runs the owner's due jobs (PDFs with a local Chromium: `EXPENSES_CHROME_PATH`; emails with `RESEND_API_KEY`) |
| `reports download --id <report> --out file.pdf` | Writes an archived PDF |
| `export json\|csv\|xlsx --out file --unmasked [--from YYYY-MM-DD --to YYYY-MM-DD --perspective purchase\|settlement]` | Exports (amounts unmasked: `--unmasked` required) |

Typical closing from the terminal:

```
pnpm --filter expenses cli closing preview 2026-11 --env preprod --owner user_… --plan /tmp/p.json
pnpm --filter expenses cli closing ack 2026-11 --env preprod --owner user_… --plan /tmp/p.json --apply
pnpm --filter expenses cli closing review 2026-11 --steps savings,summary --env preprod --owner user_… --apply
pnpm --filter expenses cli closing preview 2026-11 --env preprod --owner user_… --plan /tmp/p.json
pnpm --filter expenses cli closing confirm 2026-11 --env preprod --owner user_… --plan /tmp/p.json --apply
```

A monthly review with an external Claude session (read-only, then explicit changes):

```
pnpm --filter expenses cli month 2026-11 --env preprod --owner user_… --amounts --json
pnpm --filter expenses cli register --from 2026-11-01 --to 2026-11-30 --env preprod --owner user_… --amounts --json
pnpm --filter expenses cli closing preview 2026-11 --env preprod --owner user_… --plan /tmp/p.json --amounts --json
# a correction decided with the user, recorded as Claude-assisted:
pnpm --filter expenses cli closing revalidate 2026-11 --reason "…" --env preprod --owner user_… --claude --apply
```

Exit codes: 0 done, 1 refused by a service rule or failed, 2 usage error.
