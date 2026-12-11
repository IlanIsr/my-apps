# Infrastructure budget — preflight and stopping rules

Applies to every app of this repository. Origin: on 2026-12-10 an Expenses test campaign used up the Neon project's monthly quota and Neon suspended **every** compute of the project, production included (`apps/expenses/docs/v1/INCIDENT-2026-12-10.md`).

## The facts these rules rest on (Neon, December 2026)

- **Plans and billing are per organization; quotas are per project.** The personal organization (`expenses`, `training`, `panini`, `translation`, one unused 2023 project) is on **Launch** since 2026-12-10; `app-1` (anniversaries) is in a separate Vercel-managed organization on **Free**.
- **A project's branches share its quota and its compute bill**: production `main`, `preprod`, test and disposable branches draw on the same allowance.
- **Free**: 100 CU-hours and 5 GB public egress per project per month; reaching either suspends *all* the project's computes until the next month or an upgrade.
- **Launch**: pay as you go: $0.106 / CU-hour, $0.35 / GB-month storage, 500 GB egress per project included then $0.09 / GB, 10 branches per project included then $1.50 / branch-month. Spending notifications are email alerts only and never stop anything. Per-project consumption limits *do* suspend compute, so they reproduce the incident on a project that holds production.
- Check current prices on neon.com/pricing before estimating; this list goes stale.

## Preflight (before a campaign)

A **campaign** is any run that sustains database work: a full end-to-end suite, real-database tests, a rehearsal, branch copies, a verification reading every row, a bulk import or export, a load or concurrency test.

1. **Read the meter.** Read the project's consumption for the period: CU-seconds, public egress, branch count. Use `get_project_consumption` (paid plans) or `describe_project` (Free).
2. **Estimate the campaign.** Estimate CU-hours (computes × hours awake × size), egress (rows read across the network × passes), extra branches and storage. Reuse evidence already gathered instead of re-reading data that has not changed.
3. **Check headroom.**
   - **Free:** the campaign plus what is already used must stay under **50 %** of each quota. Production lives in the same project and needs the rest.
   - **Paid:** the estimate must fit the user's monthly spending threshold.
   - If either fails, ask the user before starting.
4. **Bound the computes.**
   - Non-production endpoints: autoscaling capped (2 CU), scale-to-zero on (5 min).
   - Disposable branches: created with a small fixed size, deleted as soon as their evidence is recorded.
   - Production's compute settings change only with the user's approval.
5. **Write the budget down** in the campaign's notes: the estimate, the meter reading at the start, and the stop thresholds below.

## Stopping rules (during a campaign)

- **Re-read the meter** after each heavy step: a suite, a rehearsal, a full verification.
- **Stop** when:
  - consumption reaches **twice** the step's estimate;
  - on Free, the project passes **60 %** of a quota;
  - on a paid plan, spending reaches the campaign's share of the threshold;
  - a database starts refusing connections for a quota or billing reason (HTTP 402, 423).
- **After a stop:**
  - leave the computes idle;
  - check that production still answers, with one read-only query and the site's sign-in page;
  - report to the user before anything else.

  Never work around the limit: no new project, no other credential.
- **No retry loops** against a database: a failed suite is diagnosed before it is run again, and a targeted rerun is reported as such.

## Isolation

Until production and engineering are separated (Trello https://trello.com/c/DDAkTzfM), every campaign runs in the same quota as production. Treat production's headroom as the first constraint of the preflight.
