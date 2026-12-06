# Expenses CLI (Phase 10, DECISIONS D-024)

The CLI runs the **same services** as the app (validation, locks, audit, owner isolation, closing invalidation). It never bypasses a rule and embeds no AI assistant.

```
pnpm --filter expenses cli <command> --env <preprod|e2e|test|prod> --owner <Clerk user id> [--json] [--apply]
```

- `--env` is mandatory. The database URL of that environment (`scripts/cli-targets.json`: `DATABASE_URL` from `apps/expenses/.env` for preprod, `.env.e2e.local`, `.env.test.local`, `EXPENSES_PROD_DATABASE_URL`) is refused unless its Neon endpoint is the environment's. Production also needs `--confirm-prod`.
- `--owner` is mandatory: every command reads and writes that owner's data only.
- **Read-only by default**: a command that changes data only says what it would do; add `--apply` to do it.
- `--json` prints one JSON object per command. Output never contains an amount, an email address or a credential; files are written only where `--out` / `--plan` say.
- Audit origin `script`; `--claude` records the run as a Claude-assisted correction (`claude_cli`).

| Command | What it does |
|---|---|
| `status` | Months with their closing state, revision, coverage, report state |
| `quality` | Open « À vérifier » points (kind, severity, months, counts) |
| `closing start <month> [--apply]` | Starts the month's closing |
| `closing review <month> --steps budgets,envelopes,allocations,savings,summary [--apply]` | Marks review steps |
| `closing notes <month> --text "…" [--apply]` | Sets the closing notes |
| `closing preview <month> [--plan file]` | Steps, blocks, warnings, confirmability; `--plan` writes the plan (data revision + content hash, warning keys and fingerprints — no figure) |
| `closing ack <month> --plan file [--apply]` | Acknowledges the warnings listed in the plan (refused if one changed) |
| `closing confirm <month> --plan file [--apply]` | Confirms — refused when the month changed since the plan (stale) or is not confirmable |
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

Exit codes: 0 done, 1 refused by a service rule or failed, 2 usage error.
