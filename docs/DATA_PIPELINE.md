# Data pipeline and methodology (Phase 2)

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
     holiday list).
5. **Store** — idempotent upserts into Postgres. Every row carries `source`, `tool`, `retrieved_at`,
   `exchange_ts` and `run_id`; each job writes an `ingestion_runs` row (status SUCCEEDED / PARTIAL / FAILED,
   stats) and its `data_quality_issues`.
6. **Incremental updates** — `ingestion_watermarks` stores the queried range per dataset and key; later runs fetch
   only older history still missing and new sessions.
7. **Corporate-action lookups** — NSE's lookup sometimes answers "could not be fetched … try again". The provider
   retries such answers twice with a delay; if it still fails, the bars are stored anyway (they are unadjusted),
   a `CA_UNAVAILABLE` issue is logged, and the corporate-action watermark is not advanced, so the next run fetches
   the actions again. An error is never read as "no corporate actions".

## Corporate-action adjustment

Stored prices are exactly as published (unadjusted). `adjustForCorporateActions` produces a split/bonus-adjusted
series on read: each bar before an ex-date is multiplied by that action's factor (cumulatively), and volume divided
by it. Factor: bonus *a:b* → b/(a+b); split from face value F₁ to F₂ → F₂/F₁. Dividends are **not** adjusted
(price-return basis); total-return series are a later addition. Adjusted and unadjusted values are always labelled.

## Commands

```bash
pnpm ingest status                       # source cache window, live feed status, row counts
pnpm ingest indices --years 5            # Nifty 50 first: it defines the session calendar
pnpm ingest live                         # delayed snapshot; registers the mainboard universe
pnpm ingest history --symbols RELIANCE,HDFCBANK --years 5
pnpm ingest history --all --years 2      # whole universe (~3,150 symbols ≈ 8 calls each at 3/s ≈ 2–3 h)
pnpm ingest breadth --years 1
pnpm ingest daily                        # end-of-day incremental update of everything
pnpm test:live                           # proves the NSE endpoints are reachable from this machine
```

Without `DATABASE_URL` the CLI uses an embedded PGlite database in `./.data/pglite` (development only).
