# Backtesting and validation (Phase 6)

The backtest replays the signal rules of [SIGNALS.md](SIGNALS.md) over five years of NSE history, one session at a
time, and plays every new buy forward with explicit fill rules and Indian trading costs. It measures what the rules
would have done, with the uncertainty of each figure. It is decision support for judging the model, not a promise
about future returns.

It runs on the stocks in the database: today's listed stocks. A backtest on those never meets a stock that collapsed
and left the exchange, so it looks better than the rules deserve. Until 9 December 2026 it could also run on a
**point-in-time universe**, every stock that traded on NSE each session, including the stocks since delisted or
merged away (see [Universe](#universe-point-in-time)). That universe came from NSE's website, whose terms forbid
automated data collection, so it is no longer built; the point-in-time results below were made before that date.

**Status: the rules are unvalidated.** The weights and thresholds are the project brief's starting hypotheses, set
by hand. A backtest over the stored history (about four years for the most traded stocks; see the limits below)
can show that the rules are badly wrong; it cannot prove that they work. The stronger evidence will be forward
performance: every change of call is in the signal log from December 2026 with its plan, so its outcomes can be
scored later without any hindsight.

## Running it

```bash
pnpm ingest backtest --horizon SWING   # or POSITIONAL
pnpm ingest backtest --horizon SWING --from 2026-01-01 --to 2026-06-30 --every 5 --out backtest.json
```

| Option | Meaning |
|---|---|
| `--horizon` | `SWING` (2–15 sessions) or `POSITIONAL` (2–12 weeks). Investment is not backtested: it needs fundamentals, which the automated pipeline does not have yet; intraday is not supported (no intraday data). |
| `--from`, `--to` | First and last signal sessions. Default: the first session with a market regime and 200 sessions of stored stock history before it, and the latest session. |
| `--every N` | Compute signals every N sessions (faster; fewer events). Default 1. |
| `--out` | Writes the summary and every trade as JSON. |

On GitHub: Actions → **Backtest** → Run workflow (horizon, from, to, every). It runs on GitHub's servers, so
nothing has to stay on at home. The run's page shows the summary; the trades file is kept as an artifact for 30 days. Every
run's summary is also stored in the `backtest_runs` table, with the code version (commit), the parameters and the
period, so runs can be compared and none is silently forgotten.

**Network transfer.** A run reads the stored bars once: from about 400 days before `--from` to the latest session,
roughly 150–250 MB against Neon Free's 5 GB a month (going over suspends the database until the next month), so run
it a few times a month at most. `--every` saves time, not transfer.

## Universe: point in time

*Not built since 9 December 2026: its files came from NSE's website, whose terms forbid automated data collection.
This section records how the point-in-time results below were made.*

The archive universe was built from NSE's **daily bhavcopy archive**, one file per session listing every security
traded that day (see [DATA_PIPELINE.md](DATA_PIPELINE.md#nse-bhavcopy-archive-point-in-time-universe)):

- **Who is in it.** Every equity share in the regular (EQ) and trade-for-trade (BE, BZ) series on each session it
  traded, whether or not it is listed today. SME platform stocks, ETFs, bonds, REITs and InvITs are not. The hard
  filters then apply as in the daily job (₹1 crore median traded value, not trade for trade, volatility).
- **Renamed stocks** are one stock: rows under an old symbol before the change are put under today's symbol, from
  NSE's list of symbol changes (LTI, then LTIM, is LTM).
- **Prices** are adjusted for splits and bonuses as everywhere else. A stock's corporate actions must be stored for
  the whole span of its bars; those missing (stocks no longer listed, and the older years of stocks with two years
  of stored history) are fetched from the bhavcopy MCP by today's symbol, once, and a watermark records it.
- **Market regime and breadth** are recomputed from these stocks for every session, so the regime is point in time
  too (the stored regime uses the breadth of the stored stocks).
- **History.** The archive goes back further than the bhavcopy MCP's five years; the backtest reads it from the
  first session of the stored Nifty 50 history (December 2020), so signals start about a year earlier than with the
  stored stocks, once the 200-session warm-up is done.
- **A check on the data.** Each run compares the archive's closes with the stored ones (unadjusted, from the
  bhavcopy MCP) for a fixed sample of 50 stocks, and reports the sessions compared, the closes that differ, and the
  sessions only one source has (`universe.archive.check`). Both are NSE's bhavcopy, so they should agree; sessions
  the MCP lacks are the gaps noted in the data pipeline.

**Stocks that stop trading.** A stock with no bar in the data's last 20 sessions has stopped trading: delisted,
merged away, or suspended. An order still waiting when it stopped ends there, unfilled. A position still held is
sold at the last close, with the usual charges (exit `DELISTED`). That is fair for a merger (holders receive the
acquirer's shares, worth about that price) or a delisting offer, and too kind for a suspension, where holders often
recover little. The summary reports these trades apart (`delisted`): their count, their mean return, the series of
their last bar (BE or BZ, trade for trade, more often a sign of trouble), and the expectancy of all closed trades if
those in BE or BZ had been worth nothing.

## Point in time: no look-ahead

For each session in the range:

- Each stock's features come from its own last 260 split- and bonus-adjusted bars **up to and including that
  session**, with the same code as the daily job. Stocks without a close that session are not scored.
- The benchmark series (Nifty 50) is cut at that session.
- The market regime is computed for each date only from data up to it (see [REGIME_SECTORS.md](REGIME_SECTORS.md)):
  the stored regime of the daily job (the archive universe recomputed it from the breadth of every stock that
  traded).
- Sector strength comes from equal-weight sector composites built from the universe's stocks, read up to that
  session, as in the daily job. So the sector rules and the cap on buys in a lagging sector apply as they do live.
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
| Stock stops trading | A position still held is sold at the stock's last close (`DELISTED`, see above); a waiting order ends unfilled. |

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

Each run lists them with its results (`biases`):

1. **Survivorship.** The stored universe is today's listed stocks: delisted stocks are missing altogether, which
   flatters the results. The archive universe (runs before 9 December 2026) removed it: stocks later delisted or
   merged away were in it for the sessions they traded, and a stock that stopped trading while held was valued at
   its last close (see above), which flatters suspensions.
2. **Today's labels.** Sector and size labels are NSE's index lists as stored in December 2026 (no longer
   refreshed), applied to the whole period. Stocks no
   longer listed have none: the sector rules (relative strength against the sector, the cap on buys in a lagging
   sector) do not apply to them, and they are not in the sector composites. Point-in-time lists are not available
   for free; NSE's market-cap file exists only from July 2024.
3. **History depth.** In the stored universe the 1,000 stocks most traded today have five years and the others
   two, so its earlier years hold only stocks that are liquid today (a selection bias on top of survivorship); the
   archive universe gave every stock all the history it had from December 2020. Index history before December 2024
   was loaded once from NSE's daily index files (see [DATA_PIPELINE.md](DATA_PIPELINE.md)). Results by fold show
   whether they hold in each period.
4. **No fundamentals.** The backtest's calls rest on technical evidence only, as the daily calls do until company
   fundamentals are connected (from StockScans); the investment horizon cannot be tested yet.
5. **Missing sessions.** A session without a file (archive) or without a regular bar (stored, see
   [DATA_PIPELINE.md](DATA_PIPELINE.md)) is stepped over by the simulator, so a stop on such a day is applied late.
6. **Daily bars.** Fills assume the worse case inside a session; circuit limits, partial fills and market impact
   are not modelled.
7. **Costs** are today's rates and an assumed slippage.
8. **Corporate actions.** Splits and bonuses are adjusted; dividends are not (returns are price returns, as is the
   Nifty 50 benchmark), and demergers have no adjustment factor in NSE's data, so a demerger looks like a fall.
9. **Hindsight in the design.** The rules were written before any backtest, but by people who had seen these
   markets. The period is not a clean holdout; forward performance from the signal log is.

## Results

Every run is recorded here with its universe and code version, whatever it shows. The rules are unchanged since
Phase 5: no result below has been used to tune them.

### Swing, stored universe (first run, 8 December 2026)

GitHub run 47966659577 (code `49c6ffd`), a signal check every session from 23 September 2022 to 7 December 2026
(1,032 sessions, about 1,550 stocks scored a session). The run computed everything, but its final database write
failed: the connection had closed during the hour-long computation (fixed since: the job now lets idle
connections close, retries the write once, and writes its file first). The figures below come from the summary in
the run's log. This universe is today's listed stocks, so survivorship and history depth flatter the results.

| Measure | Result |
|---|---|
| Closed trades | 12,633 (152 still open at the end) |
| Win rate | 43.6% (95% interval 42.8–44.5%) |
| Average win, average loss | +6.99%, −5.75% |
| Expectancy a trade, after costs | −0.19% (95% interval −0.33% to −0.06%) |
| Profit factor | 0.94 |
| Excess over Nifty 50 on the same sessions | −0.29% a trade (−0.42% to −0.16%) |
| Exits | stop 5,672; time 3,227; second target 2,116; stop at entry after the first target 1,618 |
| Portfolio (fixed fractional, above) | CAGR 0.0%, largest drawdown 31.9%, Sharpe 0.10, turnover 2,330% |
| Nifty 50 over the period | CAGR 10.2%, largest drawdown 15.8%, Sharpe 0.82 |

What it shows:

- **The swing rules are not validated.** They lose a little after costs and trail the index, on a universe that
  flatters them. Swing calls must not be treated as an edge.
- **Where the losses are.** Buys in a sideways market: expectancy −0.71%, profit factor 0.81 (in a bullish market
  +0.13%, 1.04; the rules allow no buys in a bearish one). Stocks outside NSE's index lists, which have no size
  label: −0.77%, 0.79 (micro +0.39%, mid +0.25%, small +0.08%, large −0.19%). Strong buys did better than buys
  (+0.18% against −0.23%), breakouts better than pullbacks (−0.04% against −0.22%).
- **It changes over time.** Every quarter from late March 2023 to early July 2024 was positive (+0.6% to +2.3% a
  trade); 9 of the 10 quarters since were negative.
- **Confidence does not separate winners from losers.** The first target came before the stop in 41–47% of trades
  in every confidence band. Confidence is not a probability, and the app must not present it as one.

These observations come from the period being tested, so acting on them (no buys in a sideways market, say) would
fit the rules to the test. Changes will be chosen on the earlier part of the period and judged on the later part,
with every variant tried recorded here.

### Swing, point-in-time universe (8 December 2026)

GitHub run 47972165895 (code `b3938a1`), a signal check every session from 29 September 2021 to 7 December 2026
(1,277 sessions). The universe is every equity share that traded on NSE each session, from NSE's daily archive:
2,855 stocks, about 2,020 a session, 205 of which stopped trading during the period; 156 renamed stocks were joined
to their earlier symbols. Its final database write failed in the same way as the first run's (it ran on code from
before the fix), so the figures come from the summary in the run's log and the trade list was not kept.

A check against the stored data on 50 stocks found the same close on all 31,536 sessions both hold; 5 sessions
were only in the archive (gaps in the stored history) and 92 only in the stored data.

| Measure | Result |
|---|---|
| Closed trades | 19,011 (138 still open at the end) |
| Win rate | 42.8% (95% interval 42.1–43.5%) |
| Average win, average loss | +7.57%, −6.16% |
| Expectancy a trade, after costs | −0.28% (95% interval −0.40% to −0.17%) |
| Profit factor | 0.92 |
| Excess over Nifty 50 on the same sessions | −0.31% a trade (−0.42% to −0.20%) |
| Exits | stop 8,901; time 4,358; second target 3,228; stop at entry after the first target 2,520; stopped trading 4 |
| Portfolio (fixed fractional, above) | CAGR −16.9%, largest drawdown 68.5% (20 January 2022 to 2 February 2026), Sharpe −0.64, turnover 2,647%, 1,363 trades taken |
| Portfolio by calendar year | 2021 (from 29 September) +8.2%, 2022 −33.7%, 2023 −5.0%, 2024 −19.1%, 2025 −25.6%, 2026 (to 7 December) −6.2% |
| Nifty 50 over the period | CAGR 7.7%, largest drawdown 17.2%, Sharpe 0.60 |

What it shows:

- **The swing rules lose money on a universe without survivorship bias**, by more than on the stored universe,
  over a period that adds the falls of late 2021 and 2022. They are not validated, and no swing call is an edge.
- **Survivorship was not what flattered the first run.** Only 4 trades were open when their stock stopped
  trading (average +8.1%, sold at the last close). Counting the one whose stock had moved to the trade-for-trade
  segment (BE) as a total loss moves the expectancy from −0.28% to −0.29%; counting all 4 as total losses, to
  −0.31%.
- **The portfolio loses far more than the average trade**, largely because of when the trades come. The rules give many
  signals in strong rallies, where they win (April 2023 to early January 2024: +1.1% to +2.2% a trade, 1,200 to
  1,600 trades a quarter), and fewer in falls, where they lose most (April to June 2022: −3.9% on 400 trades; late
  January to early May 2025: −3.2% on 310). A portfolio limited to 10 positions is fully invested in both.
  Weighted by quarter instead of by trade, the expectancy is −0.86%; 6 of the 21 quarterly folds were positive.
- **The first run's pattern by market regime did not hold.** Here buys in a bullish market and in a sideways one
  lose alike (−0.28% and −0.29%), where the first run showed +0.13% against −0.71%. This is why patterns seen in a
  test period are not used to change the rules.
- **Stocks with no size label lose most again**: 48% of the trades, −0.66% each (mid +0.23%, micro +0.14%, small
  +0.05%, large −0.25%, all within their intervals of zero). These are stocks outside NSE's index lists today,
  including every stock that has since stopped trading.
- **Confidence still does not separate winners from losers**: the first target came before the stop in 40–44% of
  trades in every confidence band.

**Re-run with the money flow fix.** GitHub run 47995176653 (code `1e35bb0`) repeated this run after the money flow
index was corrected (it had decided the direction of an unchanged typical price by floating-point rounding; see
[INDICATORS.md](INDICATORS.md)), this time with its summary stored (`backtest_runs`) and its trade list kept. One
trade changed: 19,012 closed trades, win rate 42.8%, expectancy −0.28% (−0.40% to −0.17%), profit factor 0.92,
weighted by quarter −0.86%. Through the portfolio that one trade moves CAGR to −17.0%, the largest drawdown to
68.6% and the calendar years by up to 0.2 points (2022 −33.9%, 2025 −25.7%). Nothing above changes.

### Positional, point-in-time universe (8 December 2026)

GitHub run 47994425734 (code `0014a01`, before the money flow fix), a signal check every session from 29 September
2021 to 7 December 2026 (1,277 sessions) on the same universe as the swing run above: 2,855 stocks, about 2,024 a
session, 205 of which stopped trading. A positional plan's time stop is 60 sessions (12 weeks). The summary is stored
(`backtest_runs`) and the trade list was kept with the run.

| Measure | Result |
|---|---|
| New buys | 49,709: 22,016 while an order or trade in the same stock was live; of the rest, 8,432 entered and 19,261 did not (closed above the entry zone 7,384, closed below the stop 5,934, no breakout 4,103, opened above the zone 1,675, other 165) |
| Closed trades | 8,302 (130 still open at the end), held 27 sessions on average |
| Win rate | 38.4% (95% interval 37.4–39.5%) |
| Average win, average loss | +15.13%, −9.17% |
| Expectancy a trade, after costs | +0.16% (95% interval −0.14% to +0.46%), +0.06R |
| Profit factor | 1.03 |
| Excess over Nifty 50 on the same sessions | +0.05% a trade (−0.23% to +0.33%) |
| Exits | stop 4,861; second target 1,541; stop at entry after the first target 1,218; time 670; stopped trading 12 |
| Portfolio (fixed fractional, above) | CAGR +1.8%, largest drawdown 33.5% (2 May 2024 to 25 November 2026), Sharpe 0.19, Sortino 0.24, turnover 764%, 434 trades taken and 7,998 skipped with 10 positions open, charges ₹1.41 lakh |
| Portfolio by calendar year | 2021 (from 29 September) +1.8%, 2022 +0.6%, 2023 +40.0%, 2024 +0.2%, 2025 −14.1%, 2026 (to 7 December) −11.1% |
| Nifty 50 over the period | CAGR 7.7%, largest drawdown 17.2%, Sharpe 0.60; by year −2.0%, +4.3%, +20.0%, +8.8%, +10.5%, −0.8% |

What it shows:

- **The positional rules are not validated either.** The average trade makes +0.16% after costs, but its interval
  runs from −0.14% to +0.46%, and it beats Nifty 50 over the same sessions by nothing measurable (+0.05%). The
  portfolio made 1.8% a year against the index's 7.7%, with about twice its drawdown.
- **One stretch carries the whole result.** The three quarters from April 2023 to early January 2024 made +8.2%,
  +3.4% and +5.5% a trade on 1,795 trades; without them the expectancy is −1.34% a trade on the other 6,507.
  Weighted by quarter instead of by trade, the expectancy is −0.88% (swing: −0.86%). 8 of the 21 quarterly folds
  were positive (6 with the whole interval above zero) and 10 had the whole interval below zero. The portfolio's +40% in
  2023 is that stretch; from the end of 2024 it lost about a quarter of its value while the index rose 10%.
- **The stocks that stopped trading matter here.** 12 trades were open when their stock stopped trading, all in the
  regular segment (EQ, so the trade-for-trade stress figure does not apply), on average +9.7% when sold at the last
  close, which fits a merger or a delisting offer. Counting all 12 as total losses would move the expectancy from
  +0.16% to 0.00%: the positive average is no larger than what 12 failed exits would erase.
- **No pattern by market regime**: buys in a bullish market +0.23% (−0.15% to +0.61%), in a sideways one +0.04%
  (−0.46% to +0.53%).
- **Subsets that look better, found after the fact.** Breakouts +0.71% a trade (+0.05% to +1.37%, 1,996 trades,
  profit factor 1.12) against pullbacks −0.02%; small caps +1.33% (+0.59% to +2.06%, 1,414 trades) and mid caps
  +0.81% (+0.05% to +1.58%, 948) against large +0.12% and micro +0.66%; strong buys +0.77% (−0.29% to +1.83%, 605)
  against buys +0.11%. They were found by looking at this period, and several cuts were looked at, so they are
  hypotheses to test on a later period, not rules to adopt. In the point-in-time swing run breakouts did no better
  than pullbacks (−0.28% both), strong buys only a little better than buys (−0.16% against −0.30%, within their
  intervals), and small and mid caps did not stand out.
- **Stocks with no size label lose again**: 48% of the trades, −0.56% each (−1.01% to −0.10%), the only group whose
  interval is below zero, as in the swing runs.
- **Confidence does not separate winners from losers**: the first target came before the stop in 36–38% of trades
  in every confidence band (no trade scored above 80).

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

## Would macro readings improve the calls?

`Actions > Macro study > Run workflow` with a Backtest run's id (or `pnpm ingest macro-study --trades backtest.json`)
splits that run's closed trades by whether a macro condition stood when each signal was made. The conditions were
fixed before any result was seen and all of them are reported: the rupee down over 1% in a month, the US 10-year yield
up over 0.25 points in a month, Brent up over 10% in a month, at least two of those three, the RBI's last change a
rise, and consumer inflation above 6%. Each uses only readings already published on the day (Brent 8 days late,
inflation 20 days after its month).

A rule counts as supported only if skipping the trades made under it helped in the first 60% of the period and again,
separately, in the last 40%, both with a 95% interval above zero. The interval resamples whole months (quarters for
positional calls), because trades of the same weeks move together. Until a rule passes, macro readings are shown and
not scored.

**Result, 24 December 2026: none of the six passed**, for swing (19,012 trades) or positional calls (8,302), on the
point-in-time runs of 8 December (September 2021 to December 2026, split in early November 2024). The gain is the mean net
return, in percentage points per trade, from skipping the trades made under the condition, with its 95% interval.

| Condition | Swing, early | Swing, late | Positional, early | Positional, late |
|---|---|---|---|---|
| Rupee falling | -0.15 (-1.58 to 1.49) | -0.26 (-1.34 to 1.01) | 0.65 (-2.13 to 3.02) | -0.36 (-2.05 to 1.84) |
| US yields rising | 1.23 (-0.05 to 2.43) | 0.04 (-3.08 to 3.23) | 2.34 (0.04 to 4.82) | -1.11 (-6.08 to 3.62) |
| Oil rising | 0.00 (-1.76 to 2.41) | -0.61 (-1.53 to 0.39) | 0.11 (-4.06 to 4.14) | 0.50 (-1.72 to 2.61) |
| Two of the three | -0.01 (-1.38 to 1.89) | -0.16 (-2.16 to 3.08) | 1.47 (-1.28 to 4.49) | -0.51 (-2.96 to 4.87) |
| RBI raising rates | too few | 1.42 (-1.84 to 5.45) | too few | too few (5.79) |
| Inflation above 6% | 0.57 (-0.97 to 2.04) | 0.72 (-3.65 to 3.21) | 2.17 (-0.88 to 5.23) | too few (5.59) |

Rising US yields looked useful for positional calls in the early period and did not hold up in the later one, which is
what the second period is there to catch. So macro readings stay out of the scores. The readings start in December
2021, so the first months' trades are left out.

## Where the code is

| Part | File |
|---|---|
| Cost model | `packages/quant/src/backtest/costs.ts` |
| Fill simulator | `packages/quant/src/backtest/simulate.ts` |
| Trade and curve statistics | `packages/quant/src/backtest/metrics.ts` |
| Calibration, Brier score, walk-forward folds | `packages/quant/src/backtest/validation.ts` |
| Portfolio | `packages/quant/src/backtest/portfolio.ts` |
| Backtest job and summary | `apps/ingest/src/backtest.ts` |
| Point-in-time universe (archive, renames, corporate actions) | `apps/ingest/src/archive-universe.ts`; files read by `packages/data/src/nse/bhavcopy-archive.ts` |
| Stored runs | table `backtest_runs` (`packages/db/src/schema.ts`) |
| Forward (paper) record | `apps/ingest/src/forward.ts`; table `signal_outcomes` |
| Workflow | `.github/workflows/backtest.yml` |
