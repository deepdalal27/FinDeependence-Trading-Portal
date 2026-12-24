# Data pipeline and methodology (Phase 2)

## Sources and NSE's terms

The scheduled jobs call **only NSE's official MCP feeds** (nse-bhavcopy: end-of-day history, indices, breadth,
corporate actions; cm-market: the delayed live snapshot), which NSE offers free "for information and learning"
(not for real-time trading, investment advice or commercial products: [nseindia.com/nse-mcp](https://www.nseindia.com/nse-mcp)).
NSE's website terms forbid "any systematic or automated data collection" (terms of use, "Use of website",
item 9), so since 9 December 2026 nothing here downloads from nseindia.com, its archives or niftyindices.com: the
classification, index-archive and company-filings steps left the daily load, and the filings backfill workflow and
the backtest's archive universe were removed. What those steps stored before stays in the database as of that day
(the stock classification, index history from December 2020, the filings of the first 26 companies). The code that
read them stays in the repository, unused. Company fundamentals come from StockScans through the owner's own login,
by a sync on the owner's computer ([StockScans sync](#stockscans-sync-on-the-owners-computer)), from DalalOS
on its free plan ([DalalOS](#dalalos-fundamentals-free-plan)), and optionally from Upstox's fundamentals
API ([Upstox](#upstox-fundamentals-optional)). The sections below on NSE's files
describe how those steps worked.

## What the logs show

This repository is public, and so are its GitHub Actions logs. On Actions the load prints counts, dates, field names
and the market as a whole (`apps/ingest/src/log-summary.ts`): no company's call, entry, stop or score, no change of
recommendation, and no figure a company reported. `pnpm ingest analytics` on the owner's computer prints the lists.

## StockScans sync on the owner's computer

StockScans lets "an MCP app on your computer" connect with the person's own login and refuses the hosted portal,
so the fundamentals sync runs on the owner's computer (`apps/ingest/src/stockscans-sync.ts`) and writes to the
portal's database. The daily analytics then use the bundles even while the computer is off.

1. Once: put the portal's database address in `.env` at the repository root (`DATABASE_URL=`; the owner pastes it,
   it is never committed or shared), then run `pnpm ingest stockscans-sync --sign-in`. It registers the sync with
   StockScans once (shown there as "FinDeependence sync (on your computer)"), opens StockScans' Allow page and waits
   on `http://127.0.0.1:53917/callback` (RFC 8252 loopback redirect; PKCE, state and issuer checked). The client and
   tokens go to `~/.findeependence/stockscans.json` (override: `FD_STOCKSCANS_FILE`), readable by the owner only.
2. Each evening, before the daily load (20:47 IST): `pnpm ingest stockscans-sync`, for example from Windows Task
   Scheduler. It refuses to run without `DATABASE_URL`, so it never fills a local stand-in by mistake.

Which companies: holdings, watchlists and the latest BUY calls first (every 3 days), then companies never read, most
traded first, then the oldest reads (every 14 days); a company StockScans does not list is asked again after 30
days, a failed one after 20 hours (`apps/ingest/src/fundamentals-due.ts`, shared with Upstox). Each company is about
6 tool calls (annual and quarterly statements, ratios, shareholding, peers, and asset quality for lenders), paced to
40 calls a minute of StockScans' 60 across all the owner's apps, for at most 30 minutes a run. On StockScans' free
plan the day's usage ran out after about 100 calls on the first run (10 December 2026): about 15 to 20 companies a
day, shared with the owner's own StockScans use in other apps. The run stops for the
day when StockScans says the day's allowance is used up (no read is recorded, so the company comes first next
time), waits a minute once when asked to slow down, renews a refused token once, and when StockScans refuses the
renewal raises an alert in the portal asking the owner to sign in again. Bundles from another source with later
results are kept; an unchanged company is not written again. A company another source (DalalOS) stored within the
refresh window is skipped without a call, so StockScans' allowance goes to companies nothing has read lately
(`--symbols` and `--force` read anyway). Where StockScans and another source have the same latest period,
StockScans' bundle wins (more years, shareholding, peers). The log shows counts only. StockScans' terms ask for
consent to store its data: the owner takes that on (data-policy, 9 December 2026), and its data never goes into
this repository or the public Actions logs.

## DalalOS fundamentals (free plan)

DalalOS ([dalalos.in](https://dalalos.in), run by BeyondNow, Bengaluru) reads companies' exchange filings (BSE XBRL)
and serves them as statements over an MCP server and a REST API. With the repository secret `DALALOS_API_KEY` (a key
the owner makes at dalalos.in, Dashboard, Keys), the daily load's `fundamentals (DalalOS)` step reads each company's
annual periods and last 12 quarters (the MCP tool `get_financials`, or `GET /v1/stocks/{symbol}/financials`, which
answers the same; `packages/data/src/dalalos/`, `apps/ingest/src/fundamentals-dalalos.ts`) and stores its bundle
(source DALALOS_API). Without the key it does nothing.

- **Credits.** The free plan (checked 24 December 2026) counts two allowances apart, both reset on the 1st: 500 MCP
  credits a month (30 calls a minute) and 50 REST credits (10 a minute), with 3 years of history. A company costs 2
  (annual + quarterly), one DalalOS does not know costs none: about 275 companies a month. The step uses the MCP
  allowance first, then the REST one, and spreads each evenly over the month's days left, counted from what its runs
  record in `ingestion_runs.stats` (`mcpCredits`, `credits`) and from what the answers say they cost.
  `DALALOS_MONTHLY_MCP_CREDITS` and `DALALOS_MONTHLY_CREDITS` change the allowances (a paid plan). An allowance
  DalalOS says is used up rests until the 1st; the other goes on.
- **Which companies.** Holdings, watchlists and the latest BUY calls first, then the most traded. A company is due
  when no source has its results, or when the quarter after its stored results should be out (60 days after that
  quarter's end); one whose results were not there yet is looked at again after 30 days. So the credits first bring
  in the most traded companies, then keep about 800 of them current each quarter.
- **Mapping.** Rupees become ₹ crore. `ebitda` (before other income) is the operating profit; capex and dividends
  paid are stored as outflows. For lenders (banks, NBFCs) interest income is the revenue and interest expense
  or finance costs the interest expended; their borrowings and EBITDA are not used. The share count is DalalOS's
  `shares_outstanding` when its unit agrees with profit ÷ EPS, else the count implied by profit ÷ EPS. EPS is restated from the share basis on
  each period's filing date to today's with the stored bonus issues and splits, and left out where the implied
  share count still disagrees with the latest period's by more than half. Quarters on another basis than the annual
  periods are left out. Shareholding (a third credit) is not read. Fields the mapping does not know are kept as
  reported, and their names (never values) are listed in the log.
- **Refusals.** A refused key (401) or a plan that does not allow the read (403) closes that allowance for the run;
  when neither is left, an alert in the portal says so. A 429 waits a minute once. An answer in an unknown shape is a
  failure, never "no data".
- **Terms.** DalalOS allows internal use on every plan, calls from one's own scripts within the plan's limits, and
  keeping the statements read; showing its data to the public needs a paid plan. The
  portal is private; DalalOS's data never goes into this repository or the public Actions logs (counts only).

`pnpm ingest dalalos [--symbols A,B] [--force]` runs it alone (it still keeps to the day's credits).

## Upstox fundamentals (optional)

With the repository secret `UPSTOX_ANALYTICS_TOKEN` (Upstox's free, read-only analytics token, valid a year; needs
an Upstox account), the daily load's `fundamentals (Upstox)` step reads statements, results, shareholding and
ratios from Upstox's fundamentals API (`packages/data/src/upstox/`, `apps/ingest/src/fundamentals-upstox.ts`) by
the same refresh rules, one request every 1.1 seconds, at most 25 minutes. Without the token it does nothing. Alerts
warn 30, 7 and 1 days before the token runs out and when Upstox refuses it. Upstox's data is for the account
holder's private use: never shown to others, never in the repository or logs. `pnpm ingest fundamentals` runs it alone.

## Macro readings and news headlines (open data)

Two steps of the daily load, before analytics, read free public files (`packages/data/src/open/`,
`apps/ingest/src/open-data.ts`). No key or account is needed.

| Data | Source | Terms |
|---|---|---|
| Rupees per US dollar (from the euro rates) | European Central Bank | free with attribution |
| US 10-year and 2-year yields | US Treasury | public domain |
| Brent crude | US EIA, through the `datasets/oil-prices` repository | public domain |
| RBI repo rate, India CPI inflation | Bank for International Settlements (bulk files) | free with attribution |
| Headlines of Indian news sites | GDELT Article List | free with citation and link |

- **Macro** (`macro_points`): five years on the first run, then what is new; the BIS files are read every three days
  (the policy-rate file is about 480 MB unpacked, so it is streamed, not held). The repo rate lags by weeks at BIS and inflation by a month or
  more; the pages show each reading's own date and mark an old one.
- **News** (`news_items`, `news_mentions`): GDELT publishes a file of the articles it saw for each minute. The step
  reads the ones since the last run (ten days on the first), keeps those from a fixed list of Indian outlets that name a covered
  company or the economy, and stores title, link, outlet and time only, never the article. Companies are matched
  by name with fixed rules, so some headlines are missed. Share-price and forum pages are not kept. When the rules change
  (`MATCHER_VERSION`), the next load applies them to the headlines already stored.
- NSE's, SEBI's and RBI's own sites are not read: their terms forbid collection or need written permission.
- Neither step can fail the load, and only seriously adverse headlines count as a changed input for analytics.

## Flow

1. **Fetch** — `packages/data` providers call the MCP servers from the backend (`McpHttpToolCaller`):
   client-side throttle (`MCP_MAX_RPS`, default 3/s; `MCP_MAX_CONCURRENCY`, default 2), 30 s timeout,
   up to 3 retries with exponential backoff for transport failures. A tool that answers with an error body is
   **never** treated as "no data".
2. **Validate shape** — every response is checked with a zod schema of the observed raw format. Unknown shapes
   fail loudly (`ProviderResponseError`).
3. **Normalise** — into `@fd/core` domain types. Placeholders the feeds publish as 0 (delivery quantity,
   52-week fields, some index volumes, open/high/low before the open) become `null`. Daily VWAP is derived
   as traded value ÷ volume. NSE timestamps (IST) are converted to UTC ISO strings.
4. **Quality checks** (`validateDailySeries`, `validateIndexSeries`):
   - duplicates (identical → dropped; conflicting → error, later row kept),
   - OHLC consistency and non-positive prices (row rejected),
   - VWAP outside the day's range (warning), zero volume (info),
   - close-to-close moves > 20 %: explained if a split/bonus ex-date falls in between (and still checked after
     adjustment), otherwise `UNEXPLAINED_JUMP`,
   - demergers / rights issues: `UNADJUSTED_PRICE_EVENT` (the source gives no factor),
   - missing sessions against the exchange calendar derived from Nifty 50's actual trading dates (no hardcoded
     holiday list). The MCP keeps index history for two years only (see below); older index sessions come from
     NSE's daily index files.
5. **Store** — idempotent upserts into Postgres. Every row carries `source`, `tool`, `retrieved_at`,
   `exchange_ts` and `run_id`; each job writes an `ingestion_runs` row (status SUCCEEDED / PARTIAL / FAILED,
   stats) and its `data_quality_issues`.
6. **Incremental updates** — `ingestion_watermarks` stores the queried range per dataset and key; later runs fetch
   only older history still missing and new sessions.
7. **Corporate-action lookups** — NSE's lookup sometimes answers "could not be fetched … try again". The provider
   retries such answers twice with a delay; if it still fails, the bars are stored anyway (they are unadjusted),
   a `CA_UNAVAILABLE` issue is logged, and the corporate-action watermark is not advanced, so the next run fetches
   the actions again. An error is never read as "no corporate actions".
   Each symbol's list is refreshed weekly; in between, any new bar that moves more than 8 % from the previous
   stored close triggers an immediate refresh before validation, so a split or bonus is on record the day it
   takes effect (a 1:10 bonus moves the price 9.1 %).
8. **Append checks** — a daily update usually adds one bar per symbol. It is validated together with the last
   stored bar (as context only), so the jump and missing-session checks also cover the boundary between runs.
9. **Budgets** — every job checks a shared budget before each unit (an index, a symbol, a day): `--max-minutes`
   and `--max-db-mb` / `MAX_DB_MB`. When one is reached the run stops cleanly and is recorded as PARTIAL with
   `stopReason` and `remaining`; 20 consecutive failures stop it as `SOURCE_UNAVAILABLE`. Watermarks are exact,
   so the next run resumes where this one stopped. Market breadth fills newest days first and its watermark only
   grows from its edges, so a stopped or failed run never marks unfetched days as done.

## Source limits found on real loads

- **Index history covers two years** (from 2024-12-06), against five years for stocks: `get_index_history` and
  `get_index_snapshot` both answer "No data" before that. The index walk stops there, records the range as
  covered (no daily re-asking) and notes `HISTORY_STARTS_LATER`. Market breadth does go back five years.
  Older index sessions come from NSE's daily index files (next section).
- **T+0 rows instead of EQ.** On some dates the source returns only a T+0 settlement row for a stock, with its
  close outside its own high–low range (RELIANCE 2026-04-23, IDEA 2025-12-23). The OHLC check rejects it, so the
  EQ bar for that day is missing and logged. NSE's daily bhavcopy archive has the EQ row (below): backtests on the
  archive universe use it; repairing the stored bars from it is an open item.
- **"Symbol not found" before a symbol's first session.** The server gives this answer for any range before a
  stock's first session under its current name, even when it holds later history (ADANIENSOL, renamed in 2023;
  AGARWALEYE, listed in February 2025). The newest-first walk therefore stops there and keeps what it has read,
  notes `HISTORY_STARTS_LATER` (info) with the first date, and records the range as covered. Until 6 Dec 2026 the
  pipeline treated this answer as "unknown symbol" and skipped every stock listed or renamed inside the window
  (554 symbols by the time it was found); those are loaded by the next run.
- **Unknown symbols.** When even the newest range answers "Symbol not found" (a listing or rename too recent for
  the history server), the symbol is logged as `SYMBOL_NOT_IN_HISTORY_SOURCE` (info) and retried next run, not
  counted as a failure. A stock suspended for the whole newest three months looks the same.
- **Renames split a history.** Sessions before a rename stay under the old symbol (ADANITRANS before ADANIENSOL),
  which the live feed no longer lists, so a stored renamed stock's history starts at its rename. The archive
  universe joins them with NSE's list of symbol changes (below); the stored bars are not joined yet (open item).

## Older index history: NSE's daily index files

*Not run since 9 December 2026 (NSE's website terms, see [Sources](#sources-and-nses-terms)); the history it
stored stays.*

NSE publishes one file per session with the closing values of every index (about 150):
`https://nsearchives.nseindia.com/content/indices/ind_close_all_DDMMYYYY.csv` (mirror
`archives.nseindia.com`). Columns: index name, date (DD-MM-YYYY; the files of 6 to 11 April 2023 write it month
first, which is read by the file's own date and noted as `ARCHIVE_DATE_ORDER`), open, high, low, close, points
change, change %,
volume, turnover (₹ crore), P/E, P/B, dividend yield; "-" where nothing is published (India VIX has no volume or
valuation). The names are the ones the bhavcopy MCP uses ("Nifty 50", "NIFTY Midcap 100", "India VIX").

`pnpm ingest index-archive` (also a step of `daily`, before analytics) loads the tracked indices from these files:

- from ten days after the MCP's first Nifty 50 session back to six years ago (`--archive-years`), one file a
  second, newest first; a day without a file is a holiday, unless stocks traded that day (then
  `ARCHIVE_FILE_MISSING`). Weekend dates are tried only when stocks traded (special sessions);
- bars already stored are kept: the MCP stays the primary source. On the overlapping days both closes are compared
  and a difference over 0.01% is logged (`ARCHIVE_MISMATCH`);
- an error page or a changed header stops the job (`ARCHIVE_FORMAT`) rather than reading it blindly; a row with
  the wrong number of columns is skipped (a stray comma shifts every value after it);
- the dates visited are one contiguous range in `ingestion_watermarks` (`index_archive`/`ind_close_all`), so a
  stopped run resumes where it stopped and a finished one does nothing. `--force` with `--from`/`--to` revisits;
- a session inside that range on which stocks traded but Nifty 50 has no bar (no file then, or one that could not
  be read) is fetched again first on every run, until it loads.

About 1,000 files for the first load (≈ 20 minutes), ≈ 50,000 rows (≈ 10 MB). Rows carry source
`NSE_PUBLIC_FILES`, tool `ind_close_all`.

## NSE bhavcopy archive: point-in-time universe

*Not used since 9 December 2026 (NSE's website terms, see [Sources](#sources-and-nses-terms)): backtests run on the
stored universe.*

Backtests need the stocks that traded on each past session, not only today's listed stocks (survivorship bias). NSE
publishes one zipped file per session with every security traded on its capital-market segment that day, stocks
since delisted or merged away included. Checked from GitHub's runners on 2026-12-08:

| Sessions | File |
|---|---|
| to 5 July 2024 | `https://nsearchives.nseindia.com/content/historical/EQUITIES/YYYY/MON/cmDDMONYYYYbhav.csv.zip`: SYMBOL, SERIES, OPEN, HIGH, LOW, CLOSE, LAST, PREVCLOSE, TOTTRDQTY, TOTTRDVAL (₹), TIMESTAMP (08-DEC-2021), TOTALTRADES, ISIN |
| from 8 July 2024 | `https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_YYYYMMDD_F_0000.csv.zip` (UDiFF): TradDt (2024-07-08), ISIN, TckrSymb, SctySrs, OpnPric, HghPric, LwPric, ClsPric, LastPric, PrvsClsgPric, TtlTradgVol, TtlTrfVal (₹), TtlNbOfTxsExctd, among others |

Each format answers 404 for the other's sessions, and both for a day without a session. Prices are unadjusted;
`PREVCLOSE` is not adjusted for a split or bonus either (IMFA's 1:1 bonus on 7 Jan 2022, IPCALAB's split on 10 Jan
2022), so adjustment factors still come from the corporate actions. A face-value split changes a stock's ISIN.

Read by `packages/data/src/nse/bhavcopy-archive.ts`:

- kept: equity shares (ISIN `INE`/`IN9` + issuer + security type `01`) in the EQ, BE and BZ series, the series the
  pipeline stores; not kept: SME (SM, ST), ETFs and fund units (`INF` ISINs), bonds, government securities, gold
  bonds, REITs and InvITs. A file holds about 1,800 such rows in 2022 and 2,650 in 2026;
- columns are read by name; a row dated otherwise than its file, with an unreadable number, or whose prices do not
  form a bar is skipped and logged; an equity without a trade that session (volume 0) is left out; an error page or
  an unknown header stops the run;
- each archive's size and CRC-32 are checked when it is unzipped (`packages/data/src/zip.ts`), so a truncated or
  damaged download fails instead of giving a short day.

**Symbol changes.** `https://nsearchives.nseindia.com/content/equities/symbolchange.csv` (company, old symbol, new
symbol, effective date; about 1,090 rows, 327 since 2021) links a renamed stock's rows to its current symbol: a row
under an old symbol dated before the change belongs to the new symbol, through every later change (LTI → LTIM in
December 2022 → LTM in February 2026). A symbol given up and later used by another company keeps its later rows.

Other files there, not used yet: `sec_bhavdata_full_DDMMYYYY.csv` under `/products/content/` (each stock's
**delivery quantity and percentage**, from at least December 2021, which the MCP gives as 0), and the daily
`PRddmmyy.zip` bundle under `/archives/equities/bhavcopy/pr/` (corporate actions due, and from July 2024 a
market-capitalisation file, `MCAPddmmyyyy.csv`). NSE's `delisted.csv` stops in 2020 and is of no use here.

The backtest's archive universe ([BACKTEST.md](BACKTEST.md#universe-point-in-time)) keeps the files in a cache
directory between runs (the backtest workflow keeps it in GitHub's Actions cache), so each is downloaded once, one
request every 0.3 seconds. Nothing from these files is stored in the database: only the corporate actions fetched
for stocks no longer listed, and the backtest's summary.

## Company filings: fundamentals from NSE (XBRL)

*Not run since 9 December 2026 (NSE's website terms, see [Sources](#sources-and-nses-terms)): the job is no longer
in the CLI or the daily load, and its backfill workflow is gone. The reader is kept and tested on synthetic files.*

`pnpm ingest filings` (`apps/ingest/src/filings.ts`) reads the companies' own results filings, shareholding patterns
and promoter pledges from NSE's public listings and XBRL files. How a filing becomes the fundamentals the scores use
is in [FUNDAMENTALS.md](FUNDAMENTALS.md#exchange-filings-the-daily-pipelines-source); this section is the loading.

- **Reaching NSE.** `www.nseindia.com/api/...` answers scripts only with the cookies its corporate-filings page sets
  (the home page refuses them); the client opens that page first and renews the cookies when they expire (HTTP 401
  or 403). The XBRL files come from `nsearchives.nseindia.in` without cookies. Calls are spaced out: three a second
  to the site, five to the archive. Requests go through curl: NSE's site stalls Node's own HTTP client (no answer,
  no error), so Node's client is used only on a machine without curl. BSE refuses
  GitHub's runners, so only NSE is used. All of this was probed from GitHub's runners in December 2026.
- **Each run:** (1) the filings of every company since the last run (two days of overlap; the first run looks back a
  week), both formats, plus new shareholding patterns and NSE's promoter-pledge list; (2) the history of up to
  `--backfill N` more companies, most traded first, resumable (`filing_backfill` records which are done); (3) every
  filing due is read and its periods stored; (4) the fundamentals bundle of each company whose inputs changed is
  assembled. A filing that cannot be fetched stays pending for the next run; a missing (404) or unreadable one is
  marked failed with the reason. 15 failures in a row stop the job as `SOURCE_UNAVAILABLE`.
- **Schedule.** The daily load runs it after the stock history, with `--filings-backfill 100` by default, so the
  whole universe's history is read within a few weeks of daily runs. `.github/workflows/filings-backfill.yml`
  ("Company filings backfill", started by hand) reads every remaining company's history in one long run; it shares
  the daily load's concurrency group, so the two never write at the same time.
- **Log.** Counts only (the repository's Actions logs are public): filings listed, read, failed, periods, holdings,
  pledges, bundles.
- **Storage.** Measured on synthetic filings of the real shape: about 60 KB a company including indexes (the filings
  read and the skipped ones of the last two years, about 30 statement periods, four years of shareholding, and the
  compressed bundle of about 5 KB), so roughly 140 MB for every listed company. Older skipped filings are counted,
  not stored. The `MAX_DB_MB` budget stops the job like any other.
- **Transfer.** The analytics reads every bundle once a run (about 10 MB for the whole universe).

## Corporate-action adjustment

Stored prices are exactly as published (unadjusted). `adjustForCorporateActions` produces a split/bonus-adjusted
series on read: each bar before an ex-date is multiplied by that action's factor (cumulatively), and volume divided
by it. Factor: bonus *a:b* → b/(a+b); split from face value F₁ to F₂ → F₂/F₁. Dividends are **not** adjusted
(price-return basis); total-return series are a later addition. Adjusted and unadjusted values are always labelled.

## Scheduled loads (GitHub Actions)

`.github/workflows/nse-daily-load.yml` runs `pnpm ingest daily` on GitHub's servers at 20:47 IST on weekdays (with a
backup run at 23:13 IST) and 07:41 IST daily, plus on demand ("Run workflow"). GitHub starts scheduled runs late or
drops them when busy, above all on the hour (on 7 Dec 2026 one started 8.5 hours late and another never started),
hence the odd minutes and the backup; a run with nothing new to fetch takes a few minutes and skips analytics. It stores data in the Postgres database named by the repository
secret `DATABASE_URL`; without it the run does nothing. `daily` works in priority order: index history, the
delayed live snapshot (which registers the universe and each stock's turnover), the 1,000 most traded stocks with
5 years, market breadth with 5 years, every other active stock with 2 years, then analytics (breadth, market regime,
sector strength from the stored classification, every recently traded stock's composite score, see
[SCORING.md](SCORING.md), and its signals, see
[SIGNALS.md](SIGNALS.md), from the stored data; no source calls, so it runs even when the time budget has been
used), the forward (paper) record of every new buy signal (see [BACKTEST.md](BACKTEST.md)), and last the alerts
for the owner's holdings and watchlists and their Telegram message (see [WEB.md](WEB.md#alerts-phase-8b); these
always run, because the owner's levels can change between loads). Analytics, and the forward record with it, is
skipped when the commit and its inputs are the same as at the last successful
run: reading the bars (≈ 90 MB for the whole universe) is most of the network transfer that Neon's free plan
limits to 5 GB a month.
A step that fails does not stop the ones after it; the run is marked failed at the end. The first backfill
(≈ 43,000 calls at about 3 per second) takes three or four 100-minute runs; after that a day's update takes about
20 minutes. `.github/workflows/nse-live-check.yml` repeats a scaled-down run into a throwaway database whenever
the data code changes.

Storage, measured: a daily bar takes ≈ 274 bytes in Postgres including its indexes. The default plan above is
≈ 2.2 million bars ≈ 0.6 GB, inside Neon's free 1 GB; full 5-year history for all ~3,150 active stocks would be
≈ 1.1 GB. `MAX_DB_MB` (default 900 in the workflow, overridable with a repository variable) stops loads before a
plan's cap: on Neon Free, writes are blocked above 1 GB. NSE data is never committed to this repository.

## Commands

```bash
pnpm ingest status                       # source cache window, live feed status, row counts
pnpm ingest indices --years 5            # Nifty 50 first: it defines the session calendar
pnpm ingest live                         # delayed snapshot; registers the mainboard universe
pnpm ingest history --symbols RELIANCE,HDFCBANK --years 5
pnpm ingest history --top 500 --years 5 # the 500 most traded (by the latest live snapshot)
pnpm ingest history --all --years 2      # whole universe, most traded first (~3,150 symbols ≈ 8 calls each)
pnpm ingest breadth --years 1
pnpm ingest analytics [--full]           # breadth, regime, sector strength, scores, signals (stored data only)
pnpm ingest backtest --horizon SWING     # replays the signal rules over the stored history (see BACKTEST.md)
pnpm ingest forward                      # paper record: what every new buy signal went on to do (see BACKTEST.md)
pnpm ingest alerts                       # checks the owner's holdings, watchlists and the regime (see WEB.md)
pnpm ingest notify [--test]              # sends the new alerts by Telegram; --test sends a test message only
pnpm ingest daily --max-minutes 100      # scheduled update + resumable backfill (see above)
pnpm ingest fundamentals                 # company results from Upstox (needs UPSTOX_ANALYTICS_TOKEN)
pnpm ingest dalalos                      # company results from DalalOS within the day's credits (needs DALALOS_API_KEY)
pnpm ingest stockscans-sync --sign-in    # on the owner's computer, once: connect StockScans
pnpm ingest stockscans-sync              # on the owner's computer: company results from StockScans
pnpm ingest macro                        # rupee, oil, US yields, repo rate, inflation (open data)
pnpm ingest news                         # headlines naming covered companies or the economy (GDELT)
pnpm ingest quality                      # recent runs, database size and data-quality issues
pnpm test:live                           # proves the NSE endpoints are reachable from this machine
```

Without `DATABASE_URL` the CLI uses an embedded PGlite database in `./.data/pglite` (development only).
