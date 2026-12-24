# FinDeependence Trading Portal

Indian equity market intelligence and quantitative research platform. **Read-only / paper-trading decision support.
Not investment advice; not SEBI-registered research.** Market data from NSE is delayed (1–3 min for live snapshots,
end-of-day for history) and is never presented as real-time.

## Status

| Phase | Scope | State |
|---|---|---|
| 1 | Audit of repository and data connectors → [docs/AUDIT.md](docs/AUDIT.md) | Done |
| 2 | Data foundation: schemas, NSE providers, validation, corporate actions, storage, ingestion → [docs/DATA_PIPELINE.md](docs/DATA_PIPELINE.md) | Done; daily loads run on GitHub Actions into Neon (free) |
| 3a | Indicator engine: trend, momentum, volume, volatility, verified against TA-Lib and StockScans → [docs/INDICATORS.md](docs/INDICATORS.md) | Done |
| 3b | Price action (gaps, 52-week range, structure, support/resistance, breakouts, consolidation, weekly/monthly bars) and chart patterns with objective rules → [docs/PATTERNS.md](docs/PATTERNS.md) | Done |
| 3c | Fundamentals: StockScans statements, ratios, shareholding and peers; growth, returns, health, lender and ownership metrics; valuation and DCF; red flags; point-in-time with no look-ahead → [docs/FUNDAMENTALS.md](docs/FUNDAMENTALS.md) | Done |
| 4a | Stock classification from NSE's own lists (sector, size category, dated history); breadth of the stored universe; market regime (trend, breadth, VIX, size leadership); sector strength and rotation for NSE sector and thematic indices and computed equal-weight sector composites; daily analytics job → [docs/REGIME_SECTORS.md](docs/REGIME_SECTORS.md) | Done; classification not refreshed since 9 Dec 2026 (NSE's website terms) |
| 4b | Composite score out of 100 per horizon (swing, positional, investment) from eight rule-based components, with a separate risk score and hard filters that a high score cannot override; stored daily for every recently traded stock → [docs/SCORING.md](docs/SCORING.md) | Done |
| 5 | Signals per horizon (strong buy to avoid, or insufficient data) with entry zone, stop, two targets, risk/reward, invalidation and an explanation that separates facts, calculations, assumptions and opinion; market, sector, trend and risk caps; position sizing (fixed fractional, ATR) and portfolio limits; an audit log of every change of call → [docs/SIGNALS.md](docs/SIGNALS.md) | Done |
| 6a | Backtesting of the signal rules over stored history with no look-ahead: conservative fill rules on daily bars, NSE delivery charges and slippage, win rate and expectancy with intervals, calibration of confidence, quarterly folds, a portfolio with fixed-fractional sizing against Nifty 50; runs on GitHub and is stored per run, with its biases → [docs/BACKTEST.md](docs/BACKTEST.md) | Done. Swing and positional rules tested without survivorship bias: swing loses after costs, positional is flat (+0.16% a trade, interval −0.14% to +0.46%) and trails Nifty 50; neither is validated ([results](docs/BACKTEST.md#results)) |
| 6b | Index history back to 2020 from NSE's daily index files, so backtests cover about four years → [docs/DATA_PIPELINE.md](docs/DATA_PIPELINE.md) | Done |
| 6c | Forward (paper) record: every new buy signal since 7 Dec 2026 played forward with the backtest's rules and costs, daily, with win rate, expectancy, excess over Nifty 50 and calibration → [docs/BACKTEST.md](docs/BACKTEST.md#forward-paper-performance) | Running daily; results need weeks |
| 6d | Point-in-time universe for backtests: every stock that traded each session, read from NSE's daily bhavcopy archive (renamed, suspended and delisted stocks included, so no survivorship bias from today's list), with the market regime recomputed from that universe and trades in stocks that stopped trading reported on their own → [docs/BACKTEST.md](docs/BACKTEST.md#universe-point-in-time) | Swing and positional runs 8 Dec 2026; not built since 9 Dec 2026 (NSE's website terms) |
| 7 | Web app: a private, read-only terminal (command center, trade ideas, scanner, stock pages, markets, backtests, methodology) for phone and desktop, with password sign-in, every figure dated and sourced, and both horizons labelled unvalidated → [docs/WEB.md](docs/WEB.md) | Built and tested in CI on made-up development data; being put online on Vercel's free plan |
| 8a | Portfolio monitor (a trade ledger with average cost, splits and bonuses applied, value against Nifty 50, risk against the owner's limits, allocation, stops and targets), watchlists with price levels, and risk settings; only a signed-in session can save → [docs/WEB.md](docs/WEB.md#the-owners-data-phase-8) | Built and tested on development data |
| 8b | Alerts after each daily load: stops and targets reached, watchlist levels, changes of call, market regime, breakouts and breakdowns, unusual volume; an alerts page with an unread count, switches in Settings, and an optional Telegram message → [docs/WEB.md](docs/WEB.md#alerts-phase-8b) | Built and tested on development data |
| 8c | Fundamentals in the daily calls: every listed company's results filings with NSE (XBRL), shareholding patterns and promoter pledges, read with each daily load into its fundamentals; quality, valuation and critical red flags feed the positional and investment scores → [docs/FUNDAMENTALS.md](docs/FUNDAMENTALS.md#exchange-filings-the-daily-pipelines-source) | Built; stopped 9 Dec 2026 (NSE's website terms forbid automated collection); fundamentals move to StockScans |
| 8d | Live prices on the portal during the session, from NSE's official cm-market feed (delayed 1–3 minutes, read at view time, nothing stored): today's price and where it sits in each plan on stock pages and ideas, live index levels, holdings at live prices with stops and targets reached, watchlists. Calls stay on closing prices → [docs/WEB.md](docs/WEB.md#data-freshness-and-database-cost) | Live since 9 Dec 2026 |
| 8e | Alerts during the session: about every 15 minutes in market hours, a GitHub job checks stops, targets, watchlist levels and the entry zones of watched stocks' buy calls at NSE's live prices (delayed 1–3 minutes), and sends new ones by Telegram; a switch in Settings → [docs/WEB.md](docs/WEB.md#during-the-session) | Built 9 Dec 2026 |
| 8f | StockScans through the owner's own login: connect once in Settings (OAuth, as MCP clients do; the sign-in is kept sealed), then a stock page reads the latest result, corporate actions and statements when asked, with the portal's fundamental analysis at NSE's close; nothing read is stored and the calls do not use it yet → [docs/WEB.md](docs/WEB.md#stockscans) | Built 9 Dec 2026 |
| 8g | Everything about a stock in one place: tabs for calls, technicals, fundamentals, corporate actions, news and history; macro readings and news headlines from open data; a block on calls when two news sites report the same serious event → [docs/DATA_PIPELINE.md](docs/DATA_PIPELINE.md#macro-readings-and-news-headlines-open-data) | Done |
| 9 | Integration testing, security review, performance, deployment | Planned |

## Layout

```
packages/core    domain schemas (zod), IST time, freshness, INR formatting
packages/data    MCP client, NSE bhavcopy + live providers, NSE classification files and company filings (XBRL), StockScans parsers, data-quality checks
packages/db      Postgres schema (Drizzle), migrations, idempotent repositories, lineage, analytics tables
packages/quant   indicators, price action, chart patterns, fundamentals, regime and sectors, scoring, signals, risk, backtest: pure functions, no I/O
apps/ingest      ingestion, analytics, backtest and forward-record CLI / scheduled jobs
apps/web         Next.js terminal over the database: market data read-only; the owner's trades, watchlists and limits; password sign-in (docs/WEB.md)
```

## Develop

```bash
corepack enable && pnpm install
cp .env.example .env        # server-side settings; never commit .env
pnpm check                  # typecheck + lint + unit/integration tests
pnpm ingest status
```

Requires Node 22+. Tests use recorded real responses (see `packages/data/src/__fixtures__`) and an in-memory
Postgres (PGlite); `pnpm test:live` calls the real NSE endpoints. To run the web app on made-up data, see
[docs/WEB.md](docs/WEB.md#run-it-locally).
