# Coding standards

Read at review time. Only judgement calls live here: what a tool can check is checked by a tool (ESLint, the type checker, the tests, the commit guard in `apps/expenses/scripts/privacy/`), and working preferences are in `TECHNICAL_RULES.md`.

## Privacy — the repository is public

One machine holds both this repository and real personal data (financial statements, a family calendar). The commit guard catches exact values; a reviewer catches what resembles them.

- **Synthetic means invented.** A fixture, an example or a seed never restates a real record, even reworded: no paraphrased merchant, no real date shifted by a day, no amount rounded from a real one. Invented data reads as invented — a made-up shop name, a round or obviously arbitrary amount.
- **No profile of the real data.** Counts by month, merchant or category, totals, balances, ranges of dates, names of banks, lenders or people, and what the data reveals about someone's life do not belong in code, comments, docs, test names or commit messages. Describe the rule the code implements, not the case that motivated it.
- **Dataset-specific values come from outside the repository.** A one-time script that needs an account name, a merchant pattern or a corrected amount reads it from a private configuration file; the code holds the mechanism only.
- **Reports with figures are private.** What a script prints to the terminal or writes into the repository is pass / fail and counts; the detailed report goes to the protected folder.

## Claims a check makes

- **A check asserts what the user needs, not a step on the way.** A smoke check loads the page itself rather than accepting the redirect that leads to it; a verification reads the persisted state rather than the return value of the write.
- **A test name states the rule**, in the domain's words, so that a failure reads as the broken rule.

## Scope

- **Temporary tooling stays temporary.** A one-time migration or acceptance script is not generalised into a framework, gets no user interface, and says in its header when it is deleted.
- **A financial rule has one implementation.** A screen, a report, an export and the CLI reach it through the same service; a second computation of the same figure is a defect even when it agrees today.
