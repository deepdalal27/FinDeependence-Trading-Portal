# Signals, trade plans and risk management (Phase 5)

One signal per stock and horizon (swing, positional, investment), built after every daily load from the stock's
composite score ([SCORING.md](SCORING.md)), the market regime and its sector's strength
([REGIME_SECTORS.md](REGIME_SECTORS.md)). Each signal carries a recommendation, an entry zone, a stop, two targets,
the risk/reward, a holding period, invalidation conditions and an explanation that keeps facts, calculations,
assumptions and the model's opinion apart. The rules live in `packages/quant/src/signals` and the sizing and
portfolio limits in `packages/quant/src/risk`, as pure functions tested on their own.

**What a signal is not.** It is decision support for a read-only, paper-trading platform: not investment advice,
not research from a SEBI-registered adviser, and not an order. It is built on end-of-day data (never live), and
every threshold below is a **starting hypothesis** that Phase 6 tests out of sample. No win rate or probability
is attached to any call until that testing exists.

## Recommendations

Long only: there is no short selling.

| Call | Meaning |
|---|---|
| STRONG BUY / BUY | An entry, with a plan: entry zone, stop, two targets |
| HOLD | No new entry. Holders keep the position while the close stays above the stop for holders |
| REDUCE | The evidence is weakening: holders may cut the position, keeping the rest only above the stop |
| SELL | The evidence points down for this horizon: holders exit. No plan |
| AVOID | A hard filter fails (liquidity, extreme volatility, stale data, trade-for-trade series, critical red flag), whatever the score |
| INSUFFICIENT DATA | The evidence needed for this horizon is missing (history, components, a close on the latest session, an ATR) |

The three horizons are separate calls from separate composites and are never blended. Intraday is not supported:
the stored data is daily.

## How a call is made

1. **Insufficient data or avoid first.** A horizon the score could not compute is INSUFFICIENT DATA; one that a
   hard filter blocked is AVOID (the composite is still shown, so you can see a high score was overruled).
2. **Band from the composite** (all horizons): 75 or more strong buy, 62 buy, 45 hold, 35 reduce, under 35 sell.
3. **Caps**, applied in this order; each one that lowers the call is written into the signal's reasons:

| Rule | Effect |
|---|---|
| Market regime unknown | at most BUY |
| Market regime BEARISH | at most HOLD: one stock's strength is not enough for a buy against the market |
| Market regime SIDEWAYS | at most BUY: a strong buy needs a bullish market |
| The stock's sector is in the LAGGING quadrant | at most BUY |
| Trend component missing | at most HOLD |
| Trend under the horizon's threshold (below) | STRONG BUY → BUY; BUY → HOLD (no confirmed up-trend) |
| Risk level HIGH or EXTREME | at most BUY |
| First target less than 1.5 × the risk away | BUY → HOLD (a close above that level would open the way) |
| Model confidence under 60 | STRONG BUY → BUY |

| Trend threshold | Swing | Positional | Investment |
|---|---:|---:|---:|
| For a BUY | 50 | 55 | 40 |
| For a STRONG BUY | 65 | 70 | 55 |

## The trade plan

All prices are adjusted for splits and bonuses, like the analysis behind them (stored prices stay as published).
ATR is the 14-session Average True Range. Supports and resistances are clustered swing pivots with their touch
counts (see [PATTERNS.md](PATTERNS.md)).

- **Entry.** If a resistance or the 52-week high is within the horizon's *breakout distance* above the close, the
  plan is a **BREAKOUT**: buy only on a daily close above that level, up to a *chase* distance above it. Otherwise
  it is a **PULLBACK** entry around the close: from a pullback distance below the close (or the nearest support
  above that) to a chase distance above it. A breakout that has not happened within 10 sessions means no entry.
- **Stop.** A quarter ATR under the highest support that leaves between the horizon's minimum and maximum stop
  distance below the entry; if no support fits, the maximum distance below the entry.
- **Targets.** The first target is the nearest overhead level within the horizon's first measured move
  (target 1 × the risk), otherwise that measured move; the second is the next level at least half a risk beyond the
  first within the second measured move, otherwise that move.
- **Risk/reward** is each target's distance from the planned entry divided by the distance to the stop. It leaves
  out brokerage, taxes and slippage (backtests include them: [BACKTEST.md](BACKTEST.md)).
- **Gap risk.** The largest opening gap down of the last year, and whether one like it would open below the stop:
  on such a day a stop cannot cap the loss.
- **Time stop.** An entry that has not reached the first target within the horizon's session count is reviewed.

| Parameter (ATR multiples unless stated) | Swing | Positional | Investment |
|---|---:|---:|---:|
| Breakout distance | 1 | 1.5 | 3 |
| Pullback distance below the close | 0.5 | 1 | 2 |
| Chase distance above the entry | 0.25 | 0.25 | 0.5 |
| Stop distance, minimum–maximum | 1–2 | 1.5–3 | 3–6 |
| Measured moves for targets 1 and 2 (× risk) | 1.5, 3 | 2, 4 | 2, 4 |
| Holding period | 2–15 sessions | 2–12 weeks | 6–24 months |
| Time stop (sessions) | 15 | 60 | 500 |

**Holds and reduces plan no entry.** Their plan (type HOLDING) gives a holder's stop and the levels above, measured
from the last close, so a breakout level overhead never tightens a holder's stop. Stored rows leave the entry
columns empty for them.

## Confidence

`confidence` (0–100) is the model's own measure of how complete and consistent its evidence is:

confidence = 100 × coverage × (0.6 × agreement + 0.4 × margin)

- **Coverage** is the share of the horizon's weight that had data, so missing evidence caps the confidence: without
  fundamentals a positional call cannot exceed 75.
- **Agreement** is graded and weighted like the composite. A component counts fully when it is 25 points or more
  on the call's side of 50 (above for a buy, below for a reduce or sell) and not at all on the other side. For a
  hold, it counts fully at 50 and not at all 25 points away.
- **Margin** is the composite's distance from the nearest band boundary, full at 10 points.

It is **not** a probability of profit and not a win rate. Calibrated probabilities need Phase 6's out-of-sample
tests and are not shown before then.

## Explanation

Every signal carries:

- a one-paragraph **thesis** in plain words, and the **reasons**: the band and every cap that lowered it;
- **invalidation** conditions (for a buy: a close below the stop, no breakout in time, the time stop, the market
  turning bearish, the composite falling under the hold band);
- up to six **bullish** and six **bearish** factors (the rules that scored well or badly, heaviest components
  first);
- **technical, fundamental, volume and regime** assessments;
- an **explanation** in four parts:
  - facts (prices, dates, sources),
  - calculations (composite, components and weights, ATR, plan),
  - assumptions (unvalidated weights, long only, no costs, no fundamentals when absent),
  - the model's opinion.

The text comes from templates filled with the computed numbers, not from an AI model. That keeps every word
traceable to a number, and it costs nothing to run (the project uses free services only).

## Signal log

`signals` holds the current call per stock and horizon, with `since`: the session the call was first given.
`signal_log` is an append-only audit trail with one row each time a stock's call for a horizon changes (a first
call is logged unless it is INSUFFICIENT DATA). A row holds:

- the old and new call and composite, the confidence, and the plan levels;
- a line in words, for example `Buy → Hold; composite 70.00 → 70.00; technical trend 70 → 40; market BULLISH →
  SIDEWAYS. Buy lowered to hold: trend 40 is under 50: no confirmed up-trend`.

Running the job again on the same data logs nothing and keeps `since`. The job can run more than once a session
as data arrives, so a session can hold several rows for a stock; the last one is the session's call.

From 8 December 2026 a row also records the plan's entry type (pullback or breakout). Each new buy in the log is
scored afterwards against what the market did, with the backtest's rules: the forward (paper) record in table
`signal_outcomes`, described in [BACKTEST.md](BACKTEST.md#forward-paper-performance).

## Position sizing and portfolio risk

Sizing never looks at a score or a recommendation: a higher score never means a bigger position.

- **Fixed fractional:** shares = (capital × risk per trade) ÷ (entry − stop).
- **ATR (volatility) sizing:** the same budget divided by a multiple of the ATR (2 by default). If the stop is
  further away than that, the loss to the stop exceeds the budget and the result says so.
- The size is then capped by the largest position allowed and by a share of the stock's median daily traded value
  (so the position can be exited in a day), and the result names the limit that set it.
- **Portfolio checks:** exposure, weight per stock and sector, open risk (the loss if every holding fell to its
  stop), holdings without a stop, and pairs whose daily returns move together (Pearson correlation over the last
  120 shared sessions, at least 60).
- **Loss limits:** a daily loss or a drawdown from the peak at or over the limit means no new trades.

| Setting | Default |
|---|---:|
| Capital | ₹10,00,000 |
| Risk per trade | 1% |
| Largest position | 10% |
| Largest sector exposure | 25% |
| Largest share of median daily traded value | 1% |
| Open risk across positions | 6% |
| Daily loss limit | 2% |
| Drawdown limit | 10% |
| Correlation reported at | 0.8 |

The defaults are conventional starting points, not advice; every user sets their own (Phase 8 stores them).

## Running

`pnpm ingest analytics` computes scores and signals and logs the changes; the daily load runs it last. On GitHub
Actions, a repeat run with the same commit and unchanged inputs is skipped, because it would compute the same rows
again. Reading the bars is most of the job's network transfer, and Neon's free plan allows 5 GB a month. The
inputs are the bars, index bars, corporate actions, classifications and NSE advance/decline counts. A manual
`pnpm ingest analytics` always computes.

Storage, measured on test data: a signal's stored detail is about 2–3.5 KB (compressed), a score's about 6 KB, a
log row's change line about 110 characters. For the whole universe (about 3,150 stocks, three horizons) that is
about 25 MB of signals and 20 MB of scores, rewritten each run; the log grows only with changes.

## Known limits

- **Unvalidated.** Thresholds, caps and plan parameters are hypotheses; [BACKTEST.md](BACKTEST.md) measures them
  over the stored history, which is too short to validate them. Confidence is not calibrated.
- **Fundamentals only where read.** Investment-horizon calls are made only for companies whose results filings have
  been read (most traded first); the others are INSUFFICIENT DATA, and their positional calls rest on technical
  evidence (with their coverage stated). Neither the investment horizon nor the fundamental part of the positional
  score has been backtested.
- **No smoothing between sessions.** A composite sitting on a band boundary can change call on consecutive days;
  every change is logged. Phase 6 measures how often this happens, and Phase 8's alerts will not repeat a
  notification for it.
- **End of day only.** Calls, stops and breakouts are judged on daily closes. The alert checks during the session
  (docs/WEB.md, "Alerts") only report NSE's delayed live price reaching a level; they never change a call.
- **Long only;** SELL and REDUCE are for holders.
- **Costs** (brokerage, statutory charges, slippage) are not in the risk/reward; backtests include them.
- **No announcement feed:** exchange filings are not checked. Seriously adverse news headlines are (the score's
  ADVERSE_EVENTS filter): two sites reporting the same event block the call, one caps STRONG BUY at BUY with a
  "Caution" reason.
