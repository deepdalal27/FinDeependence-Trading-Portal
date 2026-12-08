# Web app (Phase 7)

`apps/web` is the portal's terminal: a private, read-only Next.js app over the database that the daily jobs fill.
It computes nothing of its own: every score, call, plan and backtest figure is read from the tables written by
`apps/ingest` (analytics, forward record, backtest), and every page says where its numbers come from and how old
they are.

## Pages

| Page | What it shows |
|---|---|
| Command center (`/`) | Market regime and its components, breadth, indices, leading and lagging sectors, the top swing and positional ideas, unusual volume, recent changes of call, the hard filters in force and the risks of the day (including the backtest verdict of each horizon) |
| Trade ideas (`/ideas`) | Buy candidates by horizon with entry zone, stop, two targets, risk/reward, confidence and the backtest verdict beside each horizon |
| Scanner (`/scanner`) | Every scored stock: search, filters for sector, size, swing and positional call, risk level and hard filters, sorting by any column, 50 rows at a time (the data is sent once, compactly, and filtered in the browser) |
| Stock (`/stock/[symbol]`) | Candles adjusted for splits and bonuses (stored prices stay unadjusted) with moving averages and volume; the call and plan of each horizon on a price ladder; the score and its components; risk; supports, resistances and returns; fundamentals where stored; the signal log and the paper record |
| Markets (`/markets`) | Broad indices over a session, a month, a quarter and a year; trend scores; a year of breadth; the session's biggest rises and falls; sector rotation against Nifty 50 for NSE sector and thematic indices and for equal-weight composites of each sector's stocks |
| Backtests (`/backtests`, `/backtests/[id]`) | Each horizon's latest point-in-time run against Nifty 50, every stored run, and one run in full: trade statistics with intervals, the portfolio against Nifty 50 with drawdowns and calendar years, quarterly folds, calibration of confidence, splits by regime, size, entry and call, costs and known biases |
| Methodology (`/methodology`) | Data sources and delays, how scores, calls and plans are made (weights and thresholds read from the code's defaults), how backtests work, and the portal's limits |
| More (`/more`) | Links to the pages above that the phone menu has no room for, and sign-out |

Confidence is shown as agreement of evidence, never as a probability, and both horizons carry their backtest
verdict ("not validated") wherever a call is shown. When fundamentals are missing the investment horizon shows
insufficient data rather than a guess.

## Data, freshness and database cost

- Pages are rendered on the server and kept for an hour (`revalidate = 3600`); stock and backtest pages are rendered
  the first time someone opens them and kept the same way. `POST /api/revalidate` with
  `Authorization: Bearer <REVALIDATE_SECRET>` rebuilds them at once; the daily load calls it after each run once the
  repository secrets `WEB_URL` and `REVALIDATE_SECRET` are set. Without the secret the endpoint answers 404.
- Every query selects only the columns a page shows; long series are thinned in SQL (the equity curve to about 640
  points, keeping both drawdown troughs). The free Neon plan allows 5 GB of transfer a month, and a page is read from
  the database at most once an hour, so a single user stays far below it.
- The app should connect with a role that can only `SELECT`. Without `DATABASE_URL` every page says the database is
  not connected; with a database that has no analysed session yet, the pages say so.
- Development data: `apps/ingest/scripts/seed-dev.ts` fills a local database with 120 made-up stocks ("Dev data …")
  through the real jobs. It refuses any database that is not on the same machine, and every page shows a banner
  while the database holds it.

## Sign-in and security

- One password for the whole portal (`PORTAL_PASSWORD`, at least 12 characters) and a signing secret
  (`SESSION_SECRET`, at least 32). Without both, nobody can sign in: the app fails closed.
- `src/proxy.ts` checks the session before anything is served, cached pages included; only the sign-in page, the
  sign-in endpoint, the revalidation hook (which checks its own secret) and static files are open.
- The session is a cookie (`fd_session`: HttpOnly, SameSite=Lax, Secure in production) holding an expiry and an
  HMAC-SHA256 signature, valid 30 days. The signing key is derived from both the secret and the password, so
  changing either signs every device out. Signing out deletes the cookie on that device only.
- A wrong password waits a second before answering, and a sign-in posted from another site is refused. The page to
  return to after signing in must be a path on this site.
- Headers on every response: a content security policy (same-origin scripts, styles, fonts and connections; no
  framing), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: same-origin`, HSTS and `noindex`. Scripts are
  allowed inline because static pages cannot carry per-request nonces.
- No secret reaches the browser: CI checks every page and every script it loads for the configured secrets.

## Run it locally

```bash
# a local Postgres, then:
DATABASE_URL=postgres://fd@localhost:5432/fd_dev pnpm --filter @fd/ingest exec tsx scripts/seed-dev.ts
# apps/web/.env.local (never committed): DATABASE_URL, PORTAL_PASSWORD, SESSION_SECRET, optionally REVALIDATE_SECRET
pnpm --filter @fd/web dev
```

`pnpm --filter @fd/web typecheck` runs `next typegen` first, so typed routes are checked.

## Tests

- Unit tests (`pnpm test`): sign-in tokens and redirects, backtest verdicts, the day's risks, backtest formatting,
  and the database queries against an in-memory Postgres (PGlite).
- Smoke test (`apps/web/src/pages.smoke.test.ts`, CI job "web"): seeds a fresh Postgres with the development data,
  builds the app, starts it and checks sign-in protection on every page, sign-in and sign-out, forged and expired
  cookies, every page rendering with data, 404s, the revalidation hook, and that no secret appears in a page or a
  script.

## Module setup

The workspace packages are ES modules that import TypeScript sources with `.js` specifiers. The web app is
type-checked with `module`/`moduleResolution` NodeNext, which Turbopack needs to map those specifiers to `.ts`
files, and its package has no `"type": "module"` so that Next's generated files and `next.config.ts` type-check as
CommonJS. A test that passes a `@fd/db` handle to the app's queries casts it to the app's `Db` type: TypeScript sees
drizzle's classes once per module system, though they are the same objects at run time.

## Hosting (Vercel, free Hobby plan)

Not set up yet: it needs the owner's accounts. Vercel's Hobby plan is free for personal, non-commercial use only;
a business use of the portal needs a paid plan or another host. Its monthly allowance (a million function calls,
four hours of active CPU, 100 GB of transfer) is far above one person's use. The steps:

1. **A read-only database role.** Create it through Neon's API or CLI with read-only access to schema `public`
   (`neon roles create --access read_only`), not in the console: console roles can write to every table. Then, in
   the Neon console, reset that role's password and copy its pooled connection string.
2. **The Vercel project.** Sign up with GitHub, import this repository, set the root directory to `apps/web`, and
   add the environment variables `DATABASE_URL` (that connection string), `PORTAL_PASSWORD` (a long generated
   password), `SESSION_SECRET` and `REVALIDATE_SECRET` (each at least 32 random characters). `apps/web/vercel.json`
   deploys `main` only, so pull requests make no preview deployments.
3. **The daily refresh.** Add the repository secrets `WEB_URL` (the site's address) and `REVALIDATE_SECRET` (the
   same value as on Vercel) under Settings, Secrets and variables, Actions. The daily load then refreshes the pages
   after each run; without them the pages refresh within the hour.

Vercel runs the app's server code in Washington, D.C. by default, the same AWS region (us-east-1) as the Neon
database, which keeps the database reads fast.

## Not done yet

- Portfolio monitor, watchlists, alerts and settings (Phase 8).
- Pages the brief lists that are not built: a fundamental research page and the investment horizon (both need
  fundamentals in the pipeline, which waits on StockScans access), a multi-timeframe technical page, per-index and
  per-sector pages with constituents, the research desk, and a backtest builder (backtests run on GitHub from the
  command line; the app shows their results).
