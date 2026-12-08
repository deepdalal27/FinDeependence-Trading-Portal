# Backtesting and validation (Phase 6)

The backtest replays the signal rules of [SIGNALS.md](SIGNALS.md) over the history stored in the database, one
session at a time, and plays every new buy forward with explicit fill rules and Indian trading costs. It measures
what the rules would have done, with the uncertainty of each figure. It is decision support for judging the model,
not a promise about future returns.

**Status: the rules are unvalidated.** The weights and thresholds are the project brief's starting hypotheses, set
by hand. A backtest over the stored history (about four years for the most traded stocks; see the limits below)
can show that the rules are badly wrong; it cannot prove that they work. The stronger evidence will be forward
performance: every change of call is in the signal log from December 2026 with its plan, so its outcomes can be
scored later without any hindsight.

## Running it

```bash
pnpm ingest backtest --horizon SWING                 # or POSITIONAL
pnpm ingest backtest --horizon SWING --from 2026-01-01 --to 2026-06-30 --every 5 --out backtest.json
```

| Option | Meaning |
|---|---|
| `--horizon` | `SWING` (2–15 sessions) or `POSITIONAL` (2–12 weeks). Investment is not backtested: it needs fundamentals, which the automated pipeline does not have yet; intraday is not supported (no intraday data). |
| `--from`, `--to` | First and last signal sessions. Default: the first session with a market regime and 200 sessions of stored stock history before it, and the latest session. |
| `--every N` | Compute signals every N sessions (faster; fewer events). Default 1. |
| `--out` | Writes the summary and every trade as JSON. |

On GitHub: Actions → **Backtest** → Run workflow (horizon, from, to, every). It runs on GitHub's servers, so nothing
has to stay on at home. The run's page shows the summary; the trades file is kept as an artifact for 30 days. Every
run's summary is also stored in the `backtest_runs` table, with the code version (commit), the parameters and the
period, so runs can be compared and none is silently forgotten.

**Network transfer.** A run reads the stored bars once: from about 400 days before `--from` to the latest session,
for every stock. Over the whole history that is roughly 150–250 MB from the database, against Neon Free's 5 GB a
month (going over suspends the database until the next month). `--every` saves time, not transfer. Run full
backtests a few times a month at most.

## Point in time: no look-ahead

For each session in the range:

- Each stock's features come from its own last 260 split- and bonus-adjusted bars **up to and including that
  session**, with the same code as the daily job. Stocks without a close that session are not scored.
- The benchmark series (Nifty 50) is cut at that session.
- The market regime is the stored regime for that date. The daily job computes each date's regime only from data up
  to it (see [REGIME_SECTORS.md](REGIME_SECTORS.md)).
- Sector strength comes from equal-weight sector composites built from the stored stocks, read up to that session,
  as in the daily job. So the sector rules and the cap on buys in a lagging sector apply as they do live.
- Signals are computed after the close. Orders start the next session.

A test rewrites every stock's bars after the last signal session as a crash and checks that every signal stays the
same, while the trades still open at that point are stopped out
(`apps/ingest/src/analytics.test.ts`, "no look-ahead").

Prices are adjusted with the corporate actions known today (the usual back-adjustment). That changes price levels
before a split or bonus, but no ratio or return, which is what the rules use.

## Events

A **new buy** is a stock whose call for the horizon *becomes* BUY or STRONG BUY with an entry plan (breakout or
pullback). The first session of the range only sets the starting calls. A stock still held, or with an order still
waiting, at the close of the signal's session is not bought again: such new buys are counted as `skippedLive`. An
order ends on the session that cancels it or the last of its window, and a trade on its exit session, so a new buy
on that session's close is taken. HOLD, REDUCE, SELL and AVOID calls are not traded; they show up only as the
absence of new buys.

## Fill rules

All on daily bars. The order of prices inside a session is unknown, so the worse case is assumed.

| Step | Rule |
|---|---|
| Pullback entry | A limit buy at the top of the entry zone, for 3 sessions (swing) or 5 (positional). It fills at the open when the open is at or under the limit, otherwise at the limit when the low trades below it. A session that opens under the stop cancels it. |
| Breakout entry | A daily close above the trigger and at or under the top of the zone, within 10 sessions; the buy is at the next open plus slippage. A close above the zone or under the stop first cancels it, and so does a next open above the zone. |
| Stop | A stop-market order: a session opening under it exits at the open, one trading through it exits at the stop, both less slippage. When a session reaches both a stop and a target, the stop is assumed first. On the entry session it counts too (the low may come after the fill). |
| Targets | Limit sells. Half the position at the first target; the rest then has its stop at the entry price, from the next session, and aims for the second target. A gap up through a target fills at the open. On an entry session filled inside the session, targets are not taken (only its close surely came after the fill). |
| Time stop | The horizon's time stop (15 sessions swing, 60 positional): if the first target has not been reached by then, exit at that close less slippage. The rest of a position after the first target exits after twice that. |
| End of data | A trade still open at the latest close is reported as open, marked at that close, and kept out of the closed-trade statistics. |

Each trade buys whole shares for ₹1,00,000 (for whole shares and fixed charges). Circuit limits (no trading at the
band), partial fills and market impact are not modelled. The scoring's liquidity filter keeps out stocks under ₹1
crore median daily traded value, so a ₹1 lakh order is at most about 1% of a typical day there.

## Costs

NSE equity delivery, as listed on a large discount broker's public charges page (zerodha.com/charges, read
2026-12-06), applied to every order:

| Charge | Default |
|---|---|
| Brokerage | ₹20 an order or 0.1% of its value, whichever is lower. That broker charges nothing for delivery; many charge this, so the costlier assumption is used. |
| STT | 0.1% of value, buy and sell |
| NSE transaction charges | 0.00307% of value, each side |
| SEBI fee | ₹10 a crore (0.0001%), each side |
| Stamp duty | 0.015% of value, buys only |
| GST | 18% of brokerage, transaction charges and SEBI fee |
| DP charge | ₹15.34 per stock per day with a sale |
| Slippage | 0.1% of price on every order filled at the market (an open, a triggered stop, a time exit). An assumption, not a measurement. Limit fills pay none, but the price must trade through the limit. |

A ₹1,00,000 round trip costs ₹285 in charges (0.29%), plus slippage on market fills: a breakout entry stopped out
pays about 0.5% in all. Rates change: the settings used are stored with every run, and the current rates apply to
the whole period.

## Measures

Per trade (closed trades, net of all costs unless stated):

- **Win rate**: share of trades with a positive net return, with a 95% Wilson interval.
- **Average win and average loss**, percent.
- **Expectancy**: mean net return per trade, with a 95% interval (normal approximation), and in R (multiples of the
  initial risk, before costs).
- **Profit factor**: gross profit ÷ gross loss of the net returns.
- **Average holding**, sessions; **exit reasons** (stop, breakeven stop, targets, time).
- The same statistics **by recommendation** (buy, strong buy), **entry type**, **market regime** at the signal and
  **size category**, and **by fold**: consecutive windows of about a quarter (63 sessions) by signal date. Results
  that hold in one window only are not evidence of an edge.
- **Excess over Nifty 50**: each trade's net return less Nifty 50's price return over the same sessions (the close
  before the entry to the last exit), mean with a 95% interval.
- **Entries not filled**, by reason (not filled, no breakout, gap under the stop, ...).

**Calibration.** How often the first target came before the stop, for each band of model confidence (0–40, 40–50,
..., 90–100), with a 95% Wilson interval. A band's rate is shown only with at least 30 resolved trades. Confidence
measures how much the evidence agrees; it is not a probability. Only a calibrated rate from this table, with enough
trades, may ever be shown to users as a historical frequency, and then with its interval.

**Portfolio.** The trades run through one account, so the measures of an equity curve mean something:

| Setting | Default |
|---|---|
| Starting capital | ₹10,00,000 |
| Risk per trade | 1% of equity, from the entry-to-stop distance (fixed fractional; never from the score) |
| Largest position | 10% of equity |
| Open positions | at most 10 |
| Order of entries on one session | higher confidence first |

Sales come before purchases each session, cash must cover each purchase and its charges, and holdings are marked to
market at every close. Reported: CAGR, annualised volatility, Sharpe and Sortino (against a 0% risk-free rate:
Indian treasury bills paid more, so both the strategy's and the benchmark's ratios read higher than against them;
compare the two, not either with zero), maximum drawdown with
its dates, Calmar (CAGR ÷ maximum drawdown), turnover (traded value ÷ 2 ÷ average equity, per year), average share
of equity invested, total charges, and how many trades were skipped for the position cap, cash or size.

**Benchmark.** Nifty 50 held over the same sessions, with the same curve measures. It is the price index, without
dividends; the stocks' returns are price returns too.

**Walk-forward.** The rules have no fitted parameters, so the folds above test stability over time rather than a
fit. When parameters are tuned later, `walkForwardFolds` gives training and test windows with an embargo between
them; only the test windows may be reported, and every variant tried is kept in `backtest_runs`, because the best
of many variants looks better than it is.

## Known biases and limits

Each run lists them with its results:

1. **Survivorship.** The universe is the stocks listed today. Stocks delisted during the period, often after a
   collapse, are missing, which flatters the results.
2. **Today's labels.** Sector and size labels are today's NSE index lists, applied to the whole period. Sector
   composites are built from the stored stocks under those labels.
3. **History depth.** Stock history starts in December 2021 (the source keeps five years). The 1,000 stocks most
   traded today have all of it; the others have two years. So the earlier years hold only stocks that are liquid
   today, a selection bias on top of survivorship. Index history before December 2024 comes from NSE's daily
   index files (see [DATA_PIPELINE.md](DATA_PIPELINE.md)); with the 200-session warm-up of the stocks, a backtest
   starts in late 2022 and covers about four years. Results by fold show whether they hold in each period.
4. **No fundamentals.** Positional calls rest on technical evidence only, as in the daily job, and the investment
   horizon cannot be tested.
5. **Missing sessions.** On some dates the source has no regular (EQ) bar for a stock (see
   [DATA_PIPELINE.md](DATA_PIPELINE.md)); the simulator steps over them, so a stop on such a day is applied late.
6. **Daily bars.** Fills assume the worse case inside a session; circuit limits, partial fills and market impact
   are not modelled.
7. **Costs** are today's rates and an assumed slippage.
8. **Hindsight in the design.** The rules were written before any backtest, but by people who had seen these
   markets. The period is not a clean holdout; forward performance from the signal log is.

## Forward (paper) performance

The backtest replays the past; the **forward record** scores the calls the daily job actually made, on sessions
that came after them. Nothing in it was known when a call was made, so it is the only clean out-of-sample test,
and the evidence that a calibrated probability will need. It started with the signal log (7 December 2026).

- **Which calls.** Every new buy in the signal log, for the swing and positional horizons: a session whose final
  call for the stock became BUY or STRONG BUY with an entry plan, where the call before that session was another.
  A stock's first call does not count. The job can run more than once a session as data arrives; only the
  session's final call counts, with its plan.
- **How.** Each new buy is played forward with the backtest's fill rules, costs and windows (the same
  `simulateTrade`). Prices are adjusted with today's corporate actions, and a split or bonus after the signal
  scales the plan's levels to match. As in the backtest, a stock is not bought again while an order or trade from
  an earlier new buy in the same horizon is live (`SKIPPED`).
- **Status.** `PENDING` (the order could still fill), `NO_ENTRY` (with the reason), `OPEN` (marked at the last
  close), `CLOSED`, or `SKIPPED`. A stock that has not traded for twice its order's window is taken as not filled
  (`NO_DATA`). Outcomes that are not final are recomputed on every run; final ones never change.
- **Reported** per horizon: counts by status; the closed trades' statistics as in the backtest (win rate with its
  Wilson interval, expectancy with its 95% interval, profit factor); their excess return over Nifty 50 across the
  same sessions; and the calibration table of target-before-stop by confidence, with no rate until a bucket holds
  30 resolved trades.

Run it with `pnpm ingest forward [--out outcomes.json]`; the daily job runs it after analytics (and skips it when
analytics was skipped: same code, unchanged data). The outcomes are in table `signal_outcomes`, one row per new
buy, keyed by the session's final log entry.

The record is short for months: a few weeks of swing trades say little, and positional trades take up to 12 weeks
to close. Say so with any number from it.

## Where the code is

| Part | File |
|---|---|
| Cost model | `packages/quant/src/backtest/costs.ts` |
| Fill simulator | `packages/quant/src/backtest/simulate.ts` |
| Trade and curve statistics | `packages/quant/src/backtest/metrics.ts` |
| Calibration, Brier score, walk-forward folds | `packages/quant/src/backtest/validation.ts` |
| Portfolio | `packages/quant/src/backtest/portfolio.ts` |
| Backtest job and summary | `apps/ingest/src/backtest.ts` |
| Stored runs | table `backtest_runs` (`packages/db/src/schema.ts`) |
| Forward (paper) record | `apps/ingest/src/forward.ts`; table `signal_outcomes` |
| Workflow | `.github/workflows/backtest.yml` |
