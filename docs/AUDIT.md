# Phase 1 — Technical audit

_Audited 6 Dec 2026 (Sunday; the last session in the data is Friday 4 Dec 2026). Every capability below was
checked by calling the tool, not assumed from its description._

## 1. Existing architecture map

| Item | Finding |
|---|---|
| Repository | `deepdalal27/FinDeependence-Trading-Portal`, created 6 Dec 2026, **no commits, no files**, default branch `main` not yet created. |
| Visibility | **Public.** Anything committed is world-readable: no keys, tokens, `.env` files or proprietary model weights may ever be committed. Deep chose on 7 Dec 2026 to keep it public with the signal rules in it. |
| Framework / backend / database / integrations | None. This is a greenfield build; there is no existing functionality to preserve. |

## 2. MCP capability matrix

### A. NSE Historical ("bhavcopy") — `https://mcp.nseindia.in/bhavcopy/cm/mcp`, public, no auth

| Tool | Verified result | Limits / caveats |
|---|---|---|
| `get_cache_status` | 7,117 symbols, 1,234 sessions, **2021-12-06 → 2026-12-04** | Rolling 5-year window |
| `get_stock_history` | Daily OHLC, prevClose, LTP, volume, traded value, series | **Max 3 months per call** (chain `next_end_date`). **Unadjusted prices.** `deliveryQty` and `ch52WeekHigh/Low` are always 0 → treated as *not published* |
| `get_corporate_actions` | Ex-dates, type, factor (RELIANCE bonus 2024-10-28 → 0.5; HDFCBANK bonus 2025-08-26 → 0.5) | **Flaky upstream**: HDFCBANK first answered "could not be fetched from NSE right now … try again", then succeeded on retry → retried, and never read as "no actions". Demergers carry factor 1 (RELIANCE 2023-07-20) although the price changes → flagged, not adjusted; rights issues are treated the same way |
| `get_index_history` | OHLC, volume, turnover, P/E, P/B, div. yield | Max 12 months per call. Volume/turnover sometimes 0 (Nifty 50 on 2026-12-03) → missing |
| `get_index_snapshot` | 153 index names per session (recorded; the 51 tracked indices are checked against it in tests) | **No SENSEX** (BSE). Some newer indices publish close only (no open/high/low) |
| `get_market_breadth` | Advances/declines/unchanged, A/D ratio (4 Dec: 1,606 / 2,007) | Daily only |
| `get_bulk_quote`, `get_top_movers`, `get_52_week_high_low`, `get_volume_analysis`, `get_volatility`, `moving_average`, `get_price_performance`, `compare_*`, `get_index_valuation`, `search_symbols` | Listed; not called in the audit | Convenience analytics. We compute these ourselves from stored bars so the logic is tested and auditable; at most used for cross-checks |

### B. NSE Live (cm-market) — `https://mcp.nseindia.in/cmmkt/mcp`, public, no auth

| Tool | Verified result | Limits / caveats |
|---|---|---|
| `cm_get_allstocks_status` | All-stocks crawl every **1 min**; 3,159 equity, 591 SME, 758 call-auction | Snapshot, **not tick data** |
| `cm_get_stock_quote`, `cm_get_equity_stocks` | LTP, OHLC, volume, value (₹ Cr), 52-week range, 30-day %, exchange timestamp | Max 500 rows per call → universe enumerated by symbol prefix |
| `cm_get_live_indices`, `cm_get_index_quote` | ~140 indices with NSE timestamp | Outside 09:15–15:30 IST returns last published values. Live names differ from historical names ("NIFTY BANK" vs "Nifty Bank", "NIFTY MID SELECT" vs "Nifty Midcap Select") → explicit mapping needed in Phase 7 |
| `cm_get_market_wrap`, gainers/losers tools | Pre-computed market summary | Gainers/losers refresh every 5 min |
| — | **No intraday candle history at all** | Intraday bars can only be built by recording snapshots from now on |

LTP ≠ official close: e.g. WELINV on 4 Dec, live LTP ₹2,145.00 vs official close ₹2,177.40. Signals use the official close.

### C. StockScans MCP — OAuth (the account holder's sign-in), endpoint not published

| Tool group | Verified result | Limits / caveats |
|---|---|---|
| `getFinancials`, `getFinancialStatements` | 5y + TTM P&L, balance sheet, cash-flow quality; statements up to 12 years, consolidated **or** standalone; lender formats for banks/NBFCs | Responses are **Markdown text**, not JSON → parsed with tested parsers |
| `getRatios`, `getRatioHistory`, `getValuation`, `getPeers` | ~400 metrics, valuation vs own history, peer tables | Metric names must match StockScans' names |
| `getShareholding` | Promoter/FII/DII/public by quarter, **pledge %**, named holders | — |
| `screenStocks`, `getSectorStrength`, `getIndexProfile` | 2,064 stocks above ₹500 Cr; 247 industries; index constituents | Max 200 rows per screen |
| `getPriceHistory`, `getTechnicals`, `getMarketBreadth` | CSV candles (D/W/M, 260 bars), **BSE SENSEX** (`BSSENSEX`) | Index volume blank |
| `getCorporateEvents`, `getNews`, `searchDocuments`, `getConcallSummary` | Events, filings, concall summaries | Text; used for research context, never invented |

## 3. Data availability matrix

| Requirement | Source | Status | Notes |
|---|---|---|---|
| Daily OHLCV, 5 years | NSE bhavcopy | ✅ | Unadjusted; split/bonus adjustment applied on read |
| Weekly / monthly bars | Derived from daily | ✅ | |
| **Intraday candles** | — | ❌ | No source. Recording 1-min snapshots going forward is possible, so the intraday model stays **disabled** until enough recorded history exists to validate it |
| Delayed live quotes / indices | NSE live | ✅ | 1–3 min delay, labelled as delayed with exchange timestamp |
| Daily VWAP | Derived: traded value ÷ volume | ✅ | Intraday VWAP ❌ |
| **Delivery %** | — | ❌ | Field present but always 0 |
| 52-week high/low | Derived from adjusted history | ✅ | |
| Corporate actions | NSE bhavcopy | ✅ / ⚠️ | Splits/bonuses ✅; demergers and rights ⚠️ flagged as discontinuities; lookups fail transiently and are retried |
| NSE indices (NIFTY, BANK NIFTY, sectoral, cap-based, VIX) | NSE bhavcopy + live | ✅ | With P/E, P/B, dividend yield |
| SENSEX / BSE indices | StockScans | ⚠️ | Only via StockScans |
| Market breadth | NSE (A/D), StockScans (% above EMAs) | ✅ / ⚠️ | |
| Sector / industry, market cap | StockScans | ⚠️ | Not in NSE feeds |
| Index constituents (current) | StockScans | ⚠️ | |
| **Point-in-time index membership** | — | ❌ | Backtests use liquidity-defined universes, not today's index lists, to avoid survivorship bias |
| Fundamentals, ratios, shareholding, pledge, peers | StockScans | ⚠️ | Depends on server-side access (section 4) |
| Corporate announcements / news | StockScans | ⚠️ | |
| Derivatives (F&O, OI, PCR) | — | ❌ | No source among the three servers |

## 4. Can the app fetch data on its own?

**NSE (both servers): yes, in principle.** They are public Streamable-HTTP MCP endpoints with no login; this PR
includes a server-side client (`McpHttpToolCaller`) that calls them directly, with throttling, retries and timeouts.
Two things are still unverified:
1. **Reachability from the hosting region.** This cloud sandbox's egress proxy blocks `mcp.nseindia.in`, and NSE's
   website refuses some regions. Hosting the backend in India (e.g. Mumbai) is recommended; `pnpm test:live`
   proves it from any machine.
2. **Terms of use.** NSE reportedly describes this MCP service as informational/educational, *not for real-time
   trading, commercial deployment or training AI models* (second-hand, via marketcalls.in; NSE's page was not
   reachable from here). Personal, read-only research fits; a paid or public product needs NSE's written terms
   or a licensed data feed.

**StockScans: not yet.** Access runs through the account holder's OAuth sign-in in Claude, and the endpoint URL is
not public. Options:

| Option | Pros | Cons |
|---|---|---|
| A. Ask StockScans for API / OAuth-client access for the app | App fetches on its own | Depends on StockScans; check redistribution terms |
| B. Claude-assisted import: Claude pulls fundamentals through the connector on a schedule and writes them to the database with provenance | Works today | Claude in the loop; limited batch size |
| C. Another licensed fundamentals vendor | Independent | Cost, new integration |

The provider boundary (`StockScansProvider` over any MCP tool caller) is built so A plugs in without other changes;
until then fundamentals show as **unavailable**, never as zero or estimates.

*Update, December 2026:* for a few days the daily pipeline read fundamentals from the companies' own results filings
with NSE (public XBRL files), see [FUNDAMENTALS.md](FUNDAMENTALS.md). It stopped on 9 December 2026: NSE's website
terms forbid systematic or automated data collection. Fundamentals will come through the owner's StockScans login
instead (route A, with a one-time connect page in the portal).

*Update, 9 December 2026:* route A is built for stock pages. The owner connects their own StockScans account in
Settings (OAuth, as MCP clients connect), and a stock page reads the latest result, corporate actions and statements
when asked, without storing them; the daily calls do not use them yet. See [WEB.md](WEB.md#stockscans).

## 5. Gap analysis

- Everything must be built; there is no technical debt to carry, only data gaps to respect.
- Hard data gaps: intraday history, delivery data, F&O data, point-in-time index membership.
- Soft gaps: fundamentals/classification depend on StockScans access; BSE coverage only via StockScans. (Classification
  came from NSE's public files and fundamentals from NSE filings until 9 December 2026, when both stopped under
  NSE's website terms; both now wait for StockScans.)
- Consequences for the product: the intraday horizon ships disabled; volume analysis excludes delivery %;
  regime and breadth use NSE indices with SENSEX as context only.

## 6. Recommended implementation architecture

```
apps/web (Next.js, Phase 7)  ──reads──►  Postgres  ◄──writes──  apps/ingest (CLI + scheduled jobs)
        │                                   ▲                         │
        └── server routes only ─────────────┘                         ▼
                                                     packages/data: providers (NSE bhavcopy, NSE live,
                                                     StockScans) → zod validation → normalisation →
                                                     quality checks → corporate-action adjustment
packages/core:  domain schemas, IST time, freshness, INR formatting
packages/quant: indicators, engines, scoring, signals, backtester (Phases 3–6, pure functions, unit-tested)
packages/db:    Drizzle schema + migrations, idempotent upserts, lineage (ingestion_runs), data_quality_issues
```

Trade-offs taken:
- **TypeScript end to end** (one language for UI, API and quant) rather than a Python quant service. Python has richer
  libraries, but indicator and backtest maths here is straightforward and is easier to keep correct with one type
  system and one test runner. A Python research notebook layer can be added later against the same database.
- **Postgres** (PGlite embedded for development/tests, managed Postgres in production) rather than a time-series
  database: ~3.4 M daily rows over 5 years fits comfortably, with simpler operations.
- **Store unadjusted, adjust on read**: the stored series always equals what the exchange published; adjustments are
  reproducible from `corporate_actions`.
- **The browser never talks to a data provider**: all fetching is server-side, keys stay in environment variables.

## 7. Development roadmap

| Phase | Deliverable | Status |
|---|---|---|
| 1 | Audit, capability and data matrices, architecture | ✅ this PR |
| 2 | Schemas, NSE providers, validation, CA adjustment, storage, ingestion CLI, lineage | ✅ this PR |
| 2b | Run ingestion against live NSE from an India-hosted machine; StockScans access decision | Next |
| 3 | Technical, volume, momentum indicators (all listed in the instructions) + fundamental engine, each unit-tested against reference values | |
| 4 | Market regime, sector rotation, composite score (weights configurable, labelled unvalidated) | |
| 5 | Signals per horizon (swing, positional, investment; intraday disabled), entry/stop/targets, position sizing, hard risk filters | |
| 6 | Backtester with costs (brokerage, STT, exchange, GST, stamp, SEBI fees), slippage, walk-forward, out-of-sample | |
| 7 | Web app: Command Center, scanner, stock terminal, research modules | |
| 8 | Portfolio, watchlists, alerts, scheduled jobs | |
| 9 | Security review, performance, deployment | |

No model in this platform will claim near-certain profits. Signals are shown with their measured, out-of-sample
history once Phase 6 exists, and labelled *unvalidated* until then.
