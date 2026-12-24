# Composite stock score (Phase 4b)

A transparent score out of 100 for every stock that traded in the last ten sessions, per horizon, next to a
separate risk score and hard filters that a high score can never override. It is computed after every daily load
from stored data (`pnpm ingest analytics`), and the formulas live in `packages/quant/src/scoring`, tested on their
own.

**What the score is not.** It is not a recommendation. BUY / HOLD / SELL signals, entry zones, stops and targets
are built on top of it with their own rules ([SIGNALS.md](SIGNALS.md); for example, a strong stock in an adverse
market is not enough for a BUY). Every weight and threshold below is a **starting hypothesis**, the project's initial weights
for the positional horizon, not a tuned or validated value. Phase 6 tests them out of sample; until then the score
describes the data, it does not predict returns.

## How a score is built

1. **Rules.** Each component is a list of plain rules. Each rule scores 0, 1 or a value between (stated per rule),
   or is *not computable* (for example, a 200-session average needs 200 sessions). Every rule is stored with its
   value and a one-line explanation, so any score can be traced to the numbers behind it.
2. **Components.** A component's score is 100 × the average of its computable rules. If too few rules are
   computable (under 60% of them; two of four for price action, one of two for regime) the component has no score
   and says why. A missing value is never treated as zero.
3. **Composite per horizon.** A weighted average of the components that have a score, with the horizon's weights
   (below). If some weight is missing, the remaining weights are scaled up and the result says so, with its
   *coverage* (the share of the weight that was available). The composite is withheld (INSUFFICIENT DATA) when:
   - coverage is under 70%, or
   - a component the horizon requires is missing, or
   - the stock has too little history for the horizon, or
   - the stock has no close on the latest session.
4. **Hard filters** (below) are checked separately. A failed filter makes the horizon BLOCKED: the composite is
   still shown, so you can see that a high score was overruled and why.

Each horizon therefore ends as **SCORED**, **BLOCKED** or **INSUFFICIENT_DATA**, with its reasons.

## Horizons and weights (percent)

| Component | Swing (2–15 sessions) | Positional (2–12 weeks) | Investment (6–24 months) |
|---|---:|---:|---:|
| Technical trend | 15 | 15 | 10 |
| Momentum | 20 | 15 | 5 |
| Volume | 20 | 15 | 5 |
| Price action | 20 | 10 | 0 |
| Relative strength | 10 | 10 | 10 |
| Fundamental quality | 0 | 15 | 35 |
| Valuation | 0 | 10 | 25 |
| Market and sector regime | 15 | 10 | 10 |
| **Required components** | trend, momentum, volume | trend, momentum | fundamental quality, valuation |
| **History needed** | 60 sessions | 200 sessions | 250 sessions |

The positional column is the project's initial weighting. Swing leans on momentum, volume and price action and
ignores fundamentals; investment leans on fundamentals. The three horizons are never blended into one number.
There is no intraday horizon: the stored data is daily.

## Components and rules

All prices are adjusted for splits and bonuses before scoring (stored prices stay as published). The score sees
the stock's last **260 sessions**, always the same window, so a full recompute and a daily run agree.

**Technical trend** (10 rules): close above its 20-, 50- and 200-session averages; 50-session average above the
200; 200-session average higher than 20 sessions ago; 9-session EMA above the 21; ADX(14) direction (+DI above −DI
scores 1, ADX under 20 scores half); Supertrend(10, 3) up; MACD(12, 26, 9) above its signal; close above the
Ichimoku cloud (inside: half).

**Momentum** (6 rules): RSI(14) mapped linearly from 30 (0) to 70 (1); 21- and 63-session returns above zero; MACD
histogram above zero and higher than 3 sessions ago; Stochastic(14, 3, 3) %K above %D.

**Volume** (7 rules): volume on up days ÷ down days over 20 sessions (≥ 1.2: 1, 0.8–1.2: half); on-balance volume
above its 20-session average; Chaikin money flow(20) above 0.05 (1) / below −0.05 (0); money flow index(14) mapped
from 20 to 80; the last session's volume (1.5× average on a rise: 1, on a fall: 0); price–volume divergence over 5
sessions; **delivery percentage: not assessed**, because NSE's feed reports delivery quantity as 0 for every stock.

**Price action** (4 rules): swing structure (higher highs and lows: 1, range: half, lower: 0); position in the
52-week range; the latest breakout or breakdown in the last 10 sessions (on volume, held or failed; none: half);
a chart pattern confirmed in the last 10 sessions (bullish 1, bearish 0; none: not counted). Breakouts and
patterns follow the rules in [PATTERNS.md](PATTERNS.md).

**Relative strength** (5 rules): 3- and 6-month return ahead of Nifty 50; Mansfield relative strength above zero;
3-month return ahead of its NSE sector's equal-weight composite; the stock's 6-month return percentile among all
stocks scored that day (linear, 0th to 100th).

**Market and sector regime** (2 rules): the market regime score ÷ 100 (see [REGIME_SECTORS.md](REGIME_SECTORS.md));
the sector's strength score ÷ 100 (its rank among NSE sectors).

**Fundamental quality** (8 rules) and **valuation** (4 rules): from the Phase 3c fundamental report
([FUNDAMENTALS.md](FUNDAMENTALS.md)): ROE and ROCE (≥ 15%: 1, ≥ 10%: half), 3-year revenue and profit CAGR, debt to
equity, interest coverage, cash conversion, red flags; P/E against its own history, PEG, free-cash-flow yield and
earnings yield. **In the daily pipeline** they come from the companies' own results filings with NSE, read with
each daily load ([DATA_PIPELINE.md](DATA_PIPELINE.md#company-filings-fundamentals-from-nse-xbrl)), most traded
companies first. A stock whose filings have not been read yet, or are too few for a score, has neither component:
its investment horizon is INSUFFICIENT DATA, and its positional composite runs on 75% coverage (the fundamental
weight spread over the rest, and labelled so). Swing composites do not use fundamentals.

## Hard filters (checked separately, never outweighed)

| Filter | Fails when | Effect |
|---|---|---|
| STALE_DATA | no close on the market's latest session | every horizon INSUFFICIENT DATA |
| LIQUIDITY | median daily traded value over 20 sessions under ₹1 crore | BLOCKED |
| EXTREME_VOLATILITY | 20-session volatility over 80% a year, or ATR over 7% of price | BLOCKED |
| TRADE_FOR_TRADE | the stock trades in series BE or BZ (no intraday netting) | BLOCKED |
| CRITICAL_RED_FLAG | a critical fundamental red flag, such as negative net worth or a quarter of the promoters' shares pledged (*not assessed* until the company's filings are read) | BLOCKED, every horizon |
| ADVERSE_EVENTS | at least two news sites report the same serious event about the company in the last 10 days (below); *not assessed* without a news load in the last days or without the company's name | BLOCKED, every horizon; one site alone is a caution (no STRONG BUY) |

The serious events are fraud or accounting trouble, insolvency, a default, auditor trouble, a SEBI bar, a search or
arrest, and a trading suspension. `packages/data/src/open/match.ts` finds them in headlines by fixed wording, for the
company the headline names; denials, dismissals and settlements do not count. Two sites are required because one
headline can be wrong or misread. The rule is a safety check, not a tested source of return: no headlines older than
the first load are stored, so it cannot be backtested, and the backtest runs without it. Macro readings (rupee, oil,
yields, repo rate, inflation) are shown but are not part of any score.

NSE's surveillance lists (ASM, GSM) are not available from the connected sources, so they are not checked; the
filter detail says so.

## Risk score (0–100, higher is riskier)

Kept apart from the composite: a calm stock is not a better idea, and a risky one is not a worse one; risk decides
how much to commit ([SIGNALS.md](SIGNALS.md)), not whether a setup is attractive. Six measures, each mapped to 0, ⅓, ⅔ or 1 by bands:

| Measure | Bands (risk rises past each) |
|---|---|
| 20-session volatility, annualised | 25%, 40%, 60% |
| ATR as % of price | 2%, 3.5%, 5% |
| Largest fall from a peak within a year | 15%, 30%, 50% |
| Sessions opening 3% or more from the previous close | 2%, 5%, 10% of sessions |
| Beta to Nifty 50 over a year | 0.8, 1.2, 1.6 |
| Median daily traded value (lower is riskier) | ₹25 crore, ₹5 crore, ₹1 crore |

Score = 100 × the average of the available measures (at least four needed). Levels: under 25 LOW, under 50
MODERATE, under 75 HIGH, otherwise EXTREME.

## Headline numbers

For tables and screens, each stock also carries: **technical** (trend, volume, price action and relative strength,
weighted 15/15/10/10), **momentum**, **fundamental** (quality and valuation, 15/10) and **risk**. These are views of
the same components, not extra evidence.

## Storage

`stock_scores` holds each stock's latest score: one row per symbol with the session it is for (`date`), the stock's
own last bar (`bar_date`), the three horizon composites and statuses, the headline numbers, the risk level, the
failed filters, and `detail`, the full score with every component, rule and filter. A stock that stops trading
keeps its last row with its date; read by date to get one session's scores. Scores can always be recomputed from
the stored bars. A dated history of scores is not kept; every change of signal is logged instead
([SIGNALS.md](SIGNALS.md)).

## Known limits

- **Unvalidated.** Weights and thresholds are hypotheses until Phase 6's out-of-sample tests; no probability or
  win rate is attached to any score.
- **Fundamentals only where a company's filings have been read** (above); no delivery data, no exchange
  announcements (news headlines only), no surveillance lists.
- **Benchmark history.** The MCP's index history covers two years; NSE's daily index files extend it back to
  December 2020 once loaded (see [DATA_PIPELINE.md](DATA_PIPELINE.md)), so one-year beta, Mansfield strength and
  the regime have their full warm-up.
- **Gaps.** Sessions where NSE's history returned only a T0 row are missing for that stock (see
  [DATA_PIPELINE.md](DATA_PIPELINE.md)); indicators skip over them rather than invent a bar.
- **Sector composites use today's membership** for their whole history (survivorship bias, labelled as computed).
- **Relative to the day's universe.** The momentum percentile ranks a stock among the stocks scored that day, so it
  moves when the stored universe changes (for example while the backfill is still loading).
