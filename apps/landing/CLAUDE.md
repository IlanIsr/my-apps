@AGENTS.md

# landing (:3002) — myappshub.dev

`landing` (:3002) — myappshub.dev, one button per app (Anniversaries, Classeur Panini, Training, Expenses, Sournois, Atelier de traduction); app list hardcoded in `app/page.tsx` — add new apps there. Gated like the rest (only `/privacy` is public).

## Deployment

### landing → Vercel (`myappshub.dev`)

Vercel project **`myappshub`** (root directory `apps/landing`, production branch `main`, Node 24, "skip unaffected projects" on, no database). Domain **`myappshub.dev`** (registered outside Vercel, DNS at **Cloudflare**); `www.myappshub.dev` 308-redirects to the apex. The other sub-apps go on subdomains of it (`panini.myappshub.dev`, …) — except app-1, which keeps `anniversaries.dev`. Clerk: Production (and Preview) use the **Clerk production instance for `myappshub.dev`** (`pk_live`, Frontend API `clerk.myappshub.dev`, DNS CNAMEs `clerk`/`accounts`/`clkmail` at Cloudflare). Paste `CLERK_SECRET_KEY` in full — a key copied from Clerk's masked display (`sk_live_X…`) makes every Clerk call throw `Cannot convert argument to a ByteString … value of 8230` and the server always sees signed-out (redirect loop to a blank `/sign-in`).
