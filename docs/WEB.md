# Web app (Phases 7 and 8)

`apps/web` is the portal's terminal: a private, invite-only Next.js app over the database that the daily jobs fill. It computes
no market figure of its own: every score, call, plan and backtest figure is read from the tables written by
`apps/ingest` (analytics, forward record, backtest), and every page says where its numbers come from and how old
they are. The one thing it writes is the owner's own data (Phase 8): trades, stops and targets for holdings,
watchlists, risk limits, which alerts to get, and which alerts have been read. The portfolio's figures are computed from those with the pure functions in
`packages/quant` (`portfolio/ledger.ts`, `risk`), the same ones the signals use. It places no orders.

## Pages

| Page | What it shows |
|---|---|
| Today (`/`) | Market regime and its components, breadth, indices, leading and lagging sectors, the top swing and positional ideas, the economy (rupee, oil, yields, repo rate, inflation) and its headlines with those on the day's ideas, unusual volume, recent changes of call, the hard filters in force and the risks of the day (including the backtest verdict of each horizon) |
| Trade ideas (`/ideas`) | Buy candidates by horizon with entry zone, stop, two targets, risk/reward, confidence and the backtest verdict beside each horizon |
| Scanner (`/scanner`) | Every scored stock: search, filters for sector, size, swing and positional call, risk level and hard filters, sorting by any column, 50 rows at a time (the data is sent once, compactly, and filtered in the browser) |
| Stock (`/stock/[symbol]`) | Candles adjusted for splits and bonuses (stored prices stay unadjusted) with moving averages and volume; a row of findings, one per subject, each opening its tab; then the tabs: Calls (the plan of each horizon on a price ladder), Technicals (the score, its components, risk, supports, resistances and returns), Fundamentals (how the stored results score; the figures themselves for the owner only, through `/api/company/fundamentals`), Corporate actions, News, and History (the signal log and the paper record). Links to `#news`, `#horizon-swing` and the like open the right tab |
| Markets (`/markets`) | Broad indices over a session, a month, a quarter and a year; trend scores; a year of breadth; the session's biggest rises and falls; sector rotation against Nifty 50 for NSE sector and thematic indices and for equal-weight composites of each sector's stocks |
| Backtests (`/backtests`, `/backtests/[id]`) | Each horizon's latest point-in-time run against Nifty 50, every stored run, and one run in full: trade statistics with intervals, the portfolio against Nifty 50 with drawdowns and calendar years, quarterly folds, calibration of confidence, splits by regime, size, entry and call, costs and known biases |
| How it works (`/methodology`) | Data sources and delays, how scores, calls and plans are made (weights and thresholds read from the code's defaults), how backtests work, and the portal's limits |
| Portfolio (`/portfolio`) | Holdings built from the trades entered on the page, valued at the latest close: average cost (buy charges included), unrealised and realised profit, each holding's stop and target (the owner's, or the swing signal's stop for reference) with warnings when a close is below the stop or at the target; the account's value against Nifty 50; closed positions; risk against the limits in Settings (open risk to the stops, drawdown, correlation, concentration, daily loss); allocation by sector and size; the trade ledger |
| Watchlists (`/watchlists`) | Named lists of stocks with the latest close, the day's and 21 sessions' change, the swing and positional calls, and optional price levels above and below that are marked once a close reaches them |
| Alerts (`/alerts`) | What changed for the stocks held and watched and for the market, from the checks after each daily load and during the session (see "Alerts"): the last 90 days by session, the most important first, with the unread ones marked and a button to mark them read; when the checks and the Telegram message last ran; what is checked and what is not |
| Settings (`/settings`) | The theme (dark, light or match the device); trading capital (the portfolio's cash starts from it) and the limits the portfolio is checked against: largest position and sector, total risk to the stops, daily loss, drawdown and the correlation counted as high; which alerts to get, the volume multiple counted as unusual, and the Telegram switch |
| More (`/more`) | Links to the pages above that the phone menu has no room for, and sign-out |

Confidence is shown as agreement of evidence, never as a probability, and both horizons carry their backtest
verdict ("not validated") wherever a call is shown. When fundamentals are missing the investment horizon shows
insufficient data rather than a guess.

## Themes and finding things

- **Two themes, chosen per device.** Dark is the default; light ("daylight") is drawn from the logo's original
  colours (charcoal lettering, leaf green, the teal line) on cool paper greys. "Match my device" follows the phone
  or computer and switches when it does. The choice is kept in the browser (`localStorage` key `fd:theme`), never
  in the database, so a phone and a computer can differ. The sun or moon button in the top bar, the Appearance
  section of Settings and the search box all switch it.
- **How it works.** Every colour is a CSS variable in `app/globals.css`: the dark values in `@theme`, the light ones
  under `:root[data-theme="light"]`, so components need no theme classes (the `light:` variant exists for the rare
  exception, such as the theme button's sun and moon). The server always sends `data-theme="dark"`; a script in the head
  (`lib/theme.ts`) applies the saved theme while the page is parsed, so there is no flash, and the pages stay static.
  The candle chart draws on a canvas, so it reads the variables when drawn and is drawn again after a switch.
- **The logo.** The round FinDeependence logo, exactly as the brand uses it (white disc, charcoal lettering, green
  leaves, teal line, "Freedom with finance"), the same in both themes: large at the top of the side menu, on the
  sign-in page and at the top of the phone's More page, small in the phone's top bar, and as the browser tab and
  home-screen icons. `components/Logo.tsx`; the files in `public/brand` come at four widths so each screen gets a
  sharp one.
- **Updates reach open pages.** A page left open keeps the look it loaded with. Links reload it by themselves once a
  newer version is live, but a page nobody clicks on would not, so `components/UpdateNotice.tsx` asks `/api/version`
  a few seconds after the page opens, when it is shown again and every ten minutes while it is visible, and offers
  "Reload" (or "Later") when the live build differs. `/api/version` is a file made at build time (no database read,
  no session check) naming the build: Vercel's commit id, or `FD_BUILD` in CI and local checks; without either the
  check is off (`next.config.ts`, `lib/update.ts`).
- **Built for long days.** No pure black or white surface, body text a step below full brightness, colour only for
  meaning. `lib/theme.test.ts` reads both palettes from `globals.css` and checks every text colour at 4.5:1 or more
  on every surface, the signal colours on their soft fills, and text on the gold, up and down fills.
- **Finding things.** The search box (`/` or Ctrl+K) finds stocks, pages and tasks: add a trade, create a
  watchlist, switch the theme, choose alerts, set risk limits, see the shortcuts; before anything is typed it lists
  recent stocks and the main tasks. Every stock page has "Add to a watchlist" (`/watchlists?add=SYMBOL`, one tap per
  list) and "Add a trade" (`/portfolio?symbol=SYMBOL`, the form starts with the symbol). Keyboard shortcuts: `g` then
  a letter changes page (`g t` Today, `g s` Scanner, `g p` Portfolio and so on), `?` lists them all; none fire while
  typing in a field. The beginner's guide has a "Getting around" section.

## Data, freshness and database cost

- Pages are rendered on the server and kept for an hour (`revalidate = 3600`); stock and backtest pages are rendered
  the first time someone opens them and kept the same way. `POST /api/revalidate` with
  `Authorization: Bearer <REVALIDATE_SECRET>` rebuilds them at once; the daily load calls it after each run once the
  repository secrets `WEB_URL` and `REVALIDATE_SECRET` are set. Without the secret the endpoint answers 404.
- Every query selects only the columns a page shows; long series are thinned in SQL (the equity curve to about 640
  points, keeping both drawdown troughs). The free Neon plan allows 5 GB of transfer a month, and a page is read from
  the database at most once an hour, so a single user stays far below it.
- The app should connect with a role that can read every table and write only the owner's own data (see "Hosting").
  Without `DATABASE_URL` every page says the database is not connected; with a database that has no analysed session
  yet, the pages say so.
- Portfolio, watchlists and settings are rendered on every visit (they change when the owner saves) and read only
  what they show: closes of each stock in the ledger over the sessions it was held (at most three years), 200 days
  of the stocks held now for correlations, the last 23 closes of watched stocks, Nifty 50 over the same span, and
  the latest session's calls for those stocks.
- **Live prices (delayed).** During the session the pages add NSE's live prices to the closes: the stock page shows
  today's price, the day's range and where the price sits in each plan; the Command Center's index board shows live
  levels and the day's change, and each top idea where its price sits in the plan; the portfolio shows what the
  holdings are worth now and any stop or target the price has reached; watchlists and the first page of ideas show
  live prices. They come from NSE's official cm-market feed (an MCP server, public, no key), which is delayed 1–3
  minutes and refreshed once a minute, through `GET /api/live?symbols=A,B&indices=Nifty 50` (signed-in sessions
  only, at most 40 stocks). The server reads each stock and the index list at most about once a minute per instance
  (`lib/server/live.ts`), and when the feed is down it waits 20 seconds before asking again; nothing is stored. An
  open page asks every minute while it is visible during the session (weekdays 09:15–15:30 IST), then waits for the
  next open; on a day whose values stay on an earlier date half an hour after the open (a holiday) it waits for the
  next day. A live value shows only when it is from a later date than the stored closes, with its time and "delayed";
  in the evening, once the day's closes are loaded, the pages show the closes alone. Calls, scores, charts and
  alerts use closing prices only.
- Development data: `apps/ingest/scripts/seed-dev.ts` fills a local database with 120 made-up stocks ("Dev data …")
  through the real jobs. It refuses any database that is not on the same machine, and every page shows a banner
  while the database holds it.

## The owner's data (Phase 8)

- Tables (migration `0006_user_data`): `portfolio_trades` (a ledger of buys and sells with charges), `holding_plans`
  (a stop and target per holding, with the session they were set in), `watchlists` and `watchlist_items` (with
  optional alert levels and their session), and `user_settings` (the risk limits, as JSON). Any job of
  `apps/ingest` applies migrations when it opens the database, so the daily load creates them; until then the pages
  say the tables are missing.
- Prices are entered as traded. Holdings, levels and closes are put in today's share terms with the split and bonus
  factors the rest of the portal uses, so a split after a trade, a stop or an alert level does not break it.
- Holdings use average cost: a sale realises its proceeds after charges less the average cost of the shares sold.
  The account's value at each close is the trading capital less purchases plus sales after charges, plus holdings
  at that close. Dividends, deposits and withdrawals are not recorded, so the value leaves them out.
- Saving is validated on the server (a stock the portal knows, a real date that is not in the future, positive
  numbers, limits within sensible ranges) and every message says what to change. A sale of more shares than were
  held at that date is kept but reported on the page, and only the shares held count. Removing a trade, a list or a
  stock needs a second tap.
- Alert levels and stop or target warnings are checked against the latest close each time a page is opened, after
  each daily load by the alert checks below, and in market hours by the checks during the session (also below).

## Alerts (Phase 8b)

The daily load (`pnpm ingest daily`) ends with two steps after the forward record, and both also run on their own:
`pnpm ingest alerts` checks the latest analysed session, and `pnpm ingest notify` sends what is new by Telegram.
They run after every load (weekdays after 20:47 IST, with the backup runs) on closing prices. A second, lighter job
checks a few of the rules during the session (below, "During the session"). The rules are pure functions
(`packages/quant/src/alerts`):

| Alert | When | Importance |
|---|---|---|
| Stop, target | A holding closes at or below the stop, or at or above the target, set on the Portfolio page | Stop: act on it; target: worth a look |
| Level above, below | A watched stock closes at or beyond a level set on a list | Worth a look |
| Change of call | The call on a stock held or watched changes on any horizon | Act on it for a holding cut to Reduce, Sell or Avoid; else worth a look |
| Market regime | The regime label changes between the last two sessions | Act on it when it turns bearish; else worth a look |
| Breakout, breakdown | A close beyond the 52-week high or low, or beyond the 20-session high or low on at least 1.5 times the average volume | Act on it for a holding's breakdown; else worth a look |
| Unusual volume | Volume at least the multiple set in Settings (2 by default) times the 20-session average | Worth a look for a holding; else for information |
| Entry zone | During the session only: a watched stock that is not held reaches the entry zone of its swing or positional buy call | Worth a look |

How noise is kept down:

- A level alerts when a close first reaches it and stays quiet while closes stay there; it alerts again only after
  a close moves back or the level is changed (each rule's state is kept in `alert_state`).
- Each alert is keyed by its rule and session (unique), so a second run on the same session, such as the backup
  run, adds nothing.
- A stock with no bar on the session (it did not trade, or its data is late) is not checked, so no alert comes
  from an old price.
- A 20-session break needs volume; a stock that broke out is not also reported for volume. A change of call
  compares the call before the session with the one after it, so a call that flips and flips back says nothing;
  first calls and changes to or from insufficient data are left out.
- Levels, stops and targets are compared in today's share terms, with the split and bonus factors the pages use.

Storage: migration `0007_alerts` adds `alert_events` (one row per alert: session, kind, stock, source, importance,
title, message, details as JSON, when it was read and when it went by Telegram) and `alert_state`. The site's
role `fd_web` may read both and change only `read_at`: the alerts themselves are written by the daily load.

### During the session

`.github/workflows/intraday-alerts.yml` runs `pnpm ingest live-alerts` about every 15 minutes from 09:22 to 15:22 IST
on weekdays (GitHub can start a scheduled run late, or drop one when it is busy). It checks, at NSE's live price from
the official cm-market feed (delayed 1–3 minutes, not tick data): a holding's stop and target, the watchlist levels
(each where its own switch is on), and a watched stock that is not held reaching the entry zone of its latest swing
or positional buy call. New alerts go out by Telegram at once, marked as coming from the session. Settings has one
switch for the whole job ("Check during market hours too", on by default). Rules: `packages/quant/src/alerts/live.ts`.

- A rule alerts at most once a day (its key is `LIVE:` plus the rule and the date), and only for a level the price
  reaches that day: when the previous close was already beyond it, the end-of-day alert covered it. The close still
  decides the end-of-day alerts, so a stop reached during the day can alert twice: once when the price reaches it,
  and again at the close if the close is there too.
- A price stamped on another day is not checked (the feed shows the last session's prices on a holiday), nor a
  stock without a previous close. When NSE's previous close is more than 15% away from the stored close, the stock
  is skipped: a split or bonus today that the database does not know yet would put the levels and the price in
  different share terms. Splits and bonuses that go ex after today never move today's levels.
- It only adds alerts (`saveLiveAlerts`): the state the end-of-day rules keep is never touched.
- Cost on the free plans: outside market hours, or when the feed shows no session today, the command stops after
  one call to the feed, before it opens the database. A check reads a few small tables and makes one call to the
  feed per stock checked (at most 150, holdings first), at the shared rate limit. It needs the same repository
  secrets as the daily load (`DATABASE_URL`, and the Telegram ones to send messages).

In the app: the Alerts page is rendered on every visit; the menu (desktop), the More tab (phone) and the status bar
show the unread count. Pages that are kept for an hour show the count as of their build: they are rebuilt after
each load (with the refresh secrets set) and at once when the alerts are marked read. The switches are saved under
`user_settings` key `alerts` and apply from the next check.

### Telegram

Optional, and free. Without it the alerts stay in the portal and the step reports "not set up".

1. In Telegram, open @BotFather, send `/newbot` and follow it: it gives the bot's token. Keep it private.
2. Send your new bot any message, then open `https://api.telegram.org/bot<token>/getUpdates` in a browser and read
   the number after `"chat":{"id":` (that is the chat id).
3. Add both as repository secrets (Settings, Secrets and variables, Actions): `TELEGRAM_BOT_TOKEN` and
   `TELEGRAM_CHAT_ID`. Optionally add `WEB_URL` (the site's address) so the message links to the Alerts page.
4. Run the "Telegram test" workflow from the Actions tab: it sends a test message and stores nothing.

Each load sends one plain-text message with up to 20 of the new alerts, the most important first (and how many
more are on the Alerts page), with the session and a reminder that the data is end of day and the portal gives no
investment advice. A check during the session that finds new alerts sends them the same way, saying they come from
NSE's live prices, delayed 1–3 minutes. It sends only alerts of the last three days that no message has carried, then marks them sent,
so a failed send is retried by the next load; it also marks that load failed on GitHub and shows on the Alerts page
and in Settings. The switch in Settings turns the message off.

This repository is public, and so are its Actions logs: the alert steps log counts only, never a stock, a level
or a message, and an error never shows the token.

Not covered: company announcements, new results and other changes in fundamentals (company fundamentals are not
connected yet). During the session only stops, targets, watchlist levels and entry zones are checked.

## StockScans

The owner's own StockScans account, connected once in **Settings → StockScans**, gives every stock page a
**Results and fundamentals** panel with a **Read from StockScans** button.

- **What a read shows.** The latest quarterly result (with the change on the last quarter and on a year ago, and
  links to the filings StockScans lists), corporate actions and results dates (an announced record date still ahead
  is marked "Upcoming"), and the portal's own fundamental analysis of StockScans' statements (growth, returns, debt
  and cash flow, working capital, quality of earnings, shareholding, valuation and red flags), valued at NSE's stored
  close. Parts StockScans could not give are named above the figures, never filled in.
- **Nothing is stored.** A read happens when the button is pressed, goes straight to the page and lives only in that
  page's memory (`Cache-Control: private, no-store`). The calls, scores and alerts do not use these figures yet.
- **Cost.** One read is 7 to 8 StockScans calls (statements, quarterly statements, ratios, shareholding, peers, latest
  result, events, and asset quality for a lender). StockScans allows 60 calls a minute across all of the owner's
  apps, so the portal allows 5 reads a minute per server instance. The daily allowance depends on the StockScans plan
  and resets at midnight IST; the panel says so when StockScans reports it used up.

How the connection works (`apps/web/src/lib/server/stockscans.ts`, `packages/data/src/stockscans/oauth.ts`):

- The portal connects the way MCP clients do (OAuth 2.1). It finds StockScans' sign-in from the MCP server's
  protected-resource metadata (`/.well-known/oauth-protected-resource/mcp`), registers itself once per redirect
  address (dynamic client registration, `client_secret_post`), and sends the owner to StockScans' own page with PKCE
  (S256), a `state` value and the MCP server as `resource`. The portal never sees the StockScans password.
- **Connect** is a button that asks `/api/stockscans/connect` for the sign-in address and opens it: the portal's
  `form-action 'self'` policy stops a form whose answer redirects to another site. The sign-in in progress (state and
  PKCE verifier) rides in a sealed, HTTP-only cookie limited to `/api/stockscans` for 15 minutes.
- `/api/stockscans/callback` checks the cookie's age, the `state` (in constant time) and the issuer StockScans names
  (`iss`, RFC 9207), then exchanges the code.
- The registration and tokens are kept in `oauth_connections` (migration 0009; `fd_web` may read and change it),
  sealed with AES-256-GCM under keys derived from `SESSION_SECRET` (HKDF-SHA256, one key per purpose, each value bound
  to its column). A copy of the database alone reveals nothing. Changing `SESSION_SECRET` means connecting again.
- Tokens are renewed 90 seconds before they run out, inside a transaction holding the row's lock, so two pages never
  spend one refresh token twice. When StockScans refuses an access token early, the portal renews it and tries once
  more. When StockScans refuses the renewal (`invalid_grant`), the tokens are forgotten and Settings says
  "Needs connecting again".
- **Disconnect** asks StockScans to withdraw both tokens (RFC 7009, best effort) and forgets them; the registration
  stays for the next connect.
- Until migration 0009 reaches the database (with the next data load), Settings shows "Not available yet".
- StockScans decides which apps may register. On 9 December 2026 it refused the portal ("connect from Claude,
  ChatGPT, Gemini, Grok, Perplexity or an MCP app on your computer"). Settings then shows StockScans' own words and
  the portal's address to allow (`<site>/api/stockscans/callback`); nothing is stored. Until StockScans allows the
  address, the panel cannot connect.

Local check: run a stand-in StockScans (sign-in and MCP server answering with made-up data such as the "Demo Cables
Ltd" fixture in `packages/data/src/__fixtures__/stockscans-demo.ts`) and start the app with `STOCKSCANS_MCP_URL`
pointing at it and `NO_PROXY=127.0.0.1,localhost`. Tests: `apps/web/src/lib/server/stockscans.test.ts` runs the whole
flow against `packages/data/src/__fixtures__/fake-oauth.ts` on an in-memory database.

## Invite-only access

The portal is free and invite-only (decided 12 December 2026: no paid plans, since selling calls needs SEBI
research-analyst registration and the data is licensed for private use).

- Public pages: `/welcome` (what the portal is and is not; signed-out visitors to `/` land here), `/plans` (who can
  open what: visitor, invited member, owner; all free) and `/invite/<link>`. Both static pages carry the disclosure.
- The owner invites someone in **Settings → People** (name and email). The portal sends no email: the link is shown
  once, to copy and send. It works once, for 7 days; only its SHA-256 is stored (`member_invites`). Opening it asks
  for a password (10+ characters, scrypt N=2^15, `src/lib/passwords.ts`) and makes a row in `members`.
- Members sign in on `/login` with their email and password; the owner leaves the email empty. A member can open the
  research pages (Today, ideas, scanner, markets, stock pages, backtests, guide, methodology, live prices) and
  `/account` (theme, password). Portfolio, watchlists, alerts, settings, the StockScans reader and every server
  action stay the owner's: the proxy sends members away from those pages (403 for `/api/stockscans`), and each
  action and endpoint checks the session again.
- Menus hide the owner's items for a member by a role cookie (`fd_role`) read by a head script before the first
  paint (`html[data-role="member"] .owner-only`); it decides nothing. Cached pages are the same for everyone, so a
  page may only hold what a member may see.
- Removing access (Settings → People) or a password change ends the member's other sessions: the proxy checks the
  member's row (`disabled_at`, `sessions_from`) at most once a minute per server instance, so it takes effect within
  a minute. Rows are never deleted; access can be given back.
- Migration 0011 adds both tables and grants the web role SELECT, INSERT and UPDATE on them. Until the daily load
  applies it, Settings says so and only the owner can sign in.

## Sign-in and security

- The owner's password for the portal (`PORTAL_PASSWORD`, at least 12 characters) and a signing secret
  (`SESSION_SECRET`, at least 32). Without both, nobody can sign in: the app fails closed.
- Members' sessions are `m1.<id>.<issued>.<expiry>.<signature>`, signed with a key derived from the secret alone;
  the signature is not enough on its own (see "Invite-only access").
- `src/proxy.ts` checks the session before anything is served, cached pages included; only the public pages
  (welcome, plans, invite links, sign-in), the sign-in and invite endpoints, the revalidation hook (which checks its
  own secret), the logo files under `/brand`, the app icons, `/api/version` (the build's commit id, for the reload
  notice) and static files are open.
- The session is a cookie (`fd_session`: HttpOnly, SameSite=Lax, Secure in production) holding an expiry and an
  HMAC-SHA256 signature, valid 30 days. The signing key is derived from both the secret and the password, so
  changing either signs every device out. Signing out deletes the cookie on that device only.
- A wrong password waits a second before answering, and a sign-in posted from another site is refused. The page to
  return to after signing in must be a path on this site.
- Headers on every response: a content security policy (same-origin scripts, styles, fonts and connections; no
  framing), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: same-origin`, HSTS and `noindex`. Scripts are
  allowed inline because static pages cannot carry per-request nonces.
- No secret reaches the browser: CI checks every page and every script it loads for the configured secrets.
- Saving goes through Next.js server functions. Their ids are in the public scripts, so anyone can post to one
  directly; each one therefore checks the session itself before touching the database, besides the proxy's check of
  the page it is posted to. Next.js refuses a call whose `Origin` is another site, and the session cookie is not sent
  with cross-site posts. The smoke test calls one with and without a session.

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
  and the database queries against an in-memory Postgres (PGlite); for Phase 8, the ledger and portfolio maths
  (splits and bonuses after a trade, average cost and partial sales, sales of shares not held, missing or old
  prices), validation messages, every write, and the server functions refusing to run without a session; for
  Phase 8b, the alert rules (crossings and their state, level changes, stale prices, switches, call flip-flops,
  regime, breakouts with and without volume), the alerts job and Telegram message against PGlite (a repeat run adds
  nothing, a message is sent once, the token never appears in an error), and the pages' reads and writes.
- Smoke test (`apps/web/src/pages.smoke.test.ts`, CI job "web"): seeds a fresh Postgres with the development data,
  builds the app, starts it and checks sign-in protection on every page, sign-in and sign-out, forged and expired
  cookies, every page rendering with data (the development data includes trades, plans, watchlists, settings and
  the alerts they raise), 404s, the revalidation hook, that a server function runs only with a session (adding a
  trade, marking alerts read, after which no page shows them as new), that every page is sent dark with the theme
  script, that the round logo and the app icons load before sign-in, that `/api/version` names the build the pages'
  code carries, that a stock page's buttons carry the symbol into the watchlist and trade forms, and that no secret
  appears in a page or a script.

## Module setup

The workspace packages are ES modules that import TypeScript sources with `.js` specifiers. The web app is
type-checked with `module`/`moduleResolution` NodeNext, which Turbopack needs to map those specifiers to `.ts`
files, and its package has no `"type": "module"` so that Next's generated files and `next.config.ts` type-check as
CommonJS. A test that passes a `@fd/db` handle to the app's queries casts it to the app's `Db` type: TypeScript sees
drizzle's classes once per module system, though they are the same objects at run time.

## Hosting (Vercel, free Hobby plan)

Live since 8 December 2026 (the address is in the owner's Vercel account). Vercel's Hobby plan is free for personal, non-commercial use only;
a business use of the portal needs a paid plan or another host. Its monthly allowance (a million function calls,
four hours of active CPU, 100 GB of transfer) is far above one person's use. The steps:

1. **A read-only database role.** Create it through Neon's API or CLI with read-only access to schema `public`
   (`neon roles create --access read_only`), not in the console: console roles can write to every table. Then, in
   the Neon console, reset that role's password and copy its pooled connection string. The portal's role is named
   `fd_web`: migration `0006_user_data` lets a role of that name insert, update and delete in the five tables of the
   owner's data, and nowhere else.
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

- Position sizes on the trade plans from the risk per trade and the traded value (the signals compute them; the
  pages do not show them yet).
- Pages the brief lists that are not built: a fundamental research page and investment calls on the trade-ideas
  page (investment calls exist only for the companies whose results have been read), a
  multi-timeframe technical page, per-index and
  per-sector pages with constituents, the research desk, and a backtest builder (backtests run on GitHub from the
  command line; the app shows their results).
