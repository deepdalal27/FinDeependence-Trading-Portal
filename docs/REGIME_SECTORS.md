# Market regime, breadth, sector strength and classification (Phase 4a)

How the platform decides what the market as a whole is doing, which sectors lead, and what each stock is
(sector, size). Everything here is computed from stored data by `pnpm ingest analytics`, which the daily load runs
last; the formulas live in `packages/quant/src/regime` and are tested on their own.

The thresholds below are **starting hypotheses**, not tuned or validated values. Phase 6 tests them out of sample;
until then the regime and sector labels describe the data, they do not predict it.

## Stock classification

*Not refreshed since 9 December 2026: these files are on NSE's websites (nseindia.com and niftyindices.com), whose
terms forbid systematic or automated data collection. The stored classification stays as it was on that date, so a
stock listed since has no sector and an UNKNOWN size until another source (StockScans) is connected.*

| What | Source | Rule |
|---|---|---|
| Size category | NSE Indices constituent lists ([Nifty 100](https://www.niftyindices.com/IndexConstituent/ind_nifty100list.csv), Midcap 150, Smallcap 250, Microcap 250) | Nifty 100 → LARGE, Midcap 150 → MID, Smallcap 250 → SMALL, Microcap 250 → MICRO; anything else UNKNOWN |
| Sector | The same lists and the Nifty Total Market list (750 stocks) | The file's "Industry" column, which holds NSE's sector level (about 22 values such as "Financial Services") |
| Memberships | The same lists, plus Nifty 50 | Nifty Next 50 = Nifty 100 less Nifty 50; Nifty 500 = the large, mid and small lists |
| Name, ISIN, series, listing date, face value | NSE's [equity list](https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv) | As published |

- The size lists rank by **free-float** market cap with eligibility rules (listing age, liquidity), so they are close
  to, not the same as, SEBI's full-market-cap categories published by AMFI. They are the exchange's grouping as
  last downloaded, never a hard-coded list.
- A stock outside the Total Market index (a recent listing, low free float or liquidity, or smaller than the top 750)
  has no sector and an UNKNOWN size: not guessed.
- Checks on every download: each stock in at most one size list, size lists inside the Total Market list, Nifty 50
  inside Nifty 100, one sector per stock, list sizes near nominal. Anything that does not fit is recorded as a
  data-quality issue. A file in a new format (a changed header, or more than 5% unusable rows) fails the step and the
  previous classification stays; a single unusable row is skipped and reported, and a malformed ISIN is dropped and
  reported. Example from the first download: after a demerger, NSE lists a placeholder constituent (`DUMMYINXGN`,
  ISIN "DUM510W01014") until the new company lists; it is kept, without an ISIN, and the lists then hold 251 and
  751 stocks.
- **Mirrors.** niftyindices.com refused GitHub's servers once on the first day (HTTP 403, minutes after serving
  them), so each list is also fetched from NSE's archive server (`nsearchives.nseindia.com/content/indices/`, the
  same files) when the first address fails, and the equity list from `archives.nseindia.com`. The stored provenance
  names the hosts used.
- **History.** `instrument_classifications` keeps one row per stock per change, dated by the download that first
  showed it (`valid_from`, IST). A stock that disappears from the equity list gets a "not listed" row, unless the
  download has under 90% of the stocks listed before (a truncated file must not delist half the market). Analysis of a
  past date reads the classification current then. History starts with the first download (December 2026): there is no
  point-in-time classification before that, which Phase 6 backtests must take into account. A session just before
  the first download (a Friday, when the files were fetched on the Sunday) uses that first download, and the
  analytics run records that it did (CLASSIFICATION_AFTER_SESSION).

## Breadth from the stored universe

`universe_breadth`, one row per session, from every stock's own **split- and bonus-adjusted** closes (stored prices
stay unadjusted; a split would otherwise read as a crash):

| Field | Meaning |
|---|---|
| traded, advances, declines, unchanged | Stocks with a close that session and an earlier one, and how they moved |
| with50 / above50, with200 / above200 | Stocks with 50 (200) sessions of history, and how many closed above their own 50 (200)-session average |
| with252, newHighs, newLows | Stocks with 252 sessions of history; a close above (below) every close of the 251 sessions before it |

- Equity series EQ, BE and BZ are one history per stock (a stock moved to trade-for-trade keeps its history); SME
  (SM, ST), debt (N1…, Y…), block-deal (BL) and T+0 (T0) series are left out.
- A stock counts only on sessions it traded, from its own history up to that session (no look-ahead).
- The universe is what has been loaded: the 1,000 most traded stocks with five years, every other active stock with
  two. Early sessions therefore have fewer stocks with 200 or 252 sessions of history; the counts are stored so the
  percentages can be read with that in mind.
- Each run computes sessions without a stored regime row and recomputes the last 10 (bars that arrive later, such as
  the end of a backfill, change them). The regime series itself is recomputed in full on every run, and any stored
  row that comes out differently is rewritten: when older index history arrives, sessions whose warm-up was too
  short get their label. `pnpm ingest analytics --full` (or "Run workflow" on the daily load with
  `full_analytics`) recomputes everything, breadth and sector strength included, after a change of method.

## Market regime

Calendar: Nifty 50's sessions. Table `market_regime` (key fields plus the full explained report as JSON).

**Trend rules** (each worth 1 point, or 0.5 where stated):

| Rule | Points |
|---|---|
| Close above the 200-session average | 1 / 0 |
| 200-session average higher than 20 sessions ago | 1 / 0 |
| Close above the 50-session average | 1 / 0 |
| 50-session average above the 200-session average | 1 / 0 |
| ADX(14): below 20 is no trend (0.5); otherwise +DI above −DI | 1 / 0.5 / 0 |
| Return over 63 sessions above zero | 1 / 0 |

Trend score = 100 × points ÷ rules computable, needing at least 4 rules (about 220 sessions for all six).

**Breadth rules** (each worth its share, 0 to 1): stocks above their 200-session average; above their 50-session
average; advances as a share of advances and declines over 10 sessions (NSE's exchange-wide counts when at least 5 of
the 10 sessions have them, otherwise the stored universe's); 52-week highs as a share of highs and lows over 20
sessions. A universe figure needs at least 100 stocks on the session. Breadth score = 100 × mean of the rules available.

**Label:** BULLISH when trend ≥ 60 and breadth ≥ 50; BEARISH when trend ≤ 40 and breadth ≤ 50; otherwise SIDEWAYS
(with the note "trend and breadth disagree" when the trend alone would have said otherwise). Without breadth the label
comes from the trend alone, and says so. Without four trend rules it is INSUFFICIENT_DATA, not a guess.
**Score** = 0.6 × trend + 0.4 × breadth (the trend score alone without breadth). Also reported: sessions in the current
regime and the date it began.

**Volatility:** India VIX against its own last 252 sessions (needs at least 126): above the 90th percentile EXTREME,
above the 75th ELEVATED, below the 25th CALM, otherwise NORMAL. Nifty 50's 20-session historical volatility is shown
alongside.

**Leadership:** 63-session returns of Nifty 100, Nifty Midcap 150 and Nifty Smallcap 250. BROAD when mid and small caps
both beat large caps by more than 2 points; LARGE_CAP_LED when large caps beat both by more than 2 points; otherwise
MIXED. Nifty Bank, Midcap 150 and Smallcap 250 are also assessed on the same trend rules for context.

## Sector strength

Table `sector_strength`, three schemes ranked separately:

| Scheme | What is ranked | Against |
|---|---|---|
| SECTOR_INDEX | NSE's 24 sector indices tracked | Nifty 50 |
| THEMATIC_INDEX | 11 thematic indices (as NSE's live feed groups them: PSE, CPSE, Defence, Capital Markets, …) | Nifty 50 |
| SECTOR_EQUAL_WEIGHT | An equal-weight composite of the stocks NSE puts in each sector, **computed here** | The same composite of every classified stock |

For each series on a date:

- **Returns** over 1W, 1M, 3M, 6M and 1Y (5, 21, 63, 126, 252 sessions) and **relative return** = sector return minus
  benchmark return over the same sessions, in percentage points.
- **RS trend** = 100 × (sector ÷ benchmark) ÷ its 50-session average; **RS momentum** = 100 × RS trend ÷ RS trend 10
  sessions earlier.
- **Rotation quadrant:** LEADING (RS trend above 100, momentum not falling), WEAKENING (above 100, momentum falling),
  LAGGING (at or below 100, momentum not rising), IMPROVING (at or below 100, momentum rising). "Rising" and "falling"
  mean a change larger than rounding (1e-9), so a steady out-performer stays LEADING and a steady under-performer
  LAGGING; a series exactly level with the benchmark counts as not ahead.
- **Score** (0–100) = mean percentile, among the scheme's series, of relative return over 1M, 3M and 6M. A window
  counts only when at least 5 series have it; ties share their average rank. **Rank** 1 is the strongest; leading and
  lagging are the top and bottom quarter (when at least 4 are ranked).
- A series without a value on the benchmark's latest session is left out of the ranking and says why.
- For equal-weight composites the row also holds the members counted that session and the share of members above
  their 50- and 200-session averages (sector breadth).

**Equal-weight composites.** Each session's return is the plain average of members' returns, counting a stock only
when it closed that session and the previous one (no multi-session jumps). Level 100 at the first session with at
least 3 members. They use today's membership for the whole history, so they show current sector strength well but are
biased for backtests (stocks that left a sector are not in it). Labelled as computed, never as an NSE index.

History kept: about six months (130 sessions) of sector strength, for rotation trails.

## Known limits

- The bhavcopy MCP's index history covers two years; older sessions come from NSE's daily index files, loaded back
  to December 2020 (see [DATA_PIPELINE.md](DATA_PIPELINE.md)), so the regime calendar can start in late 2021. Our
  own breadth before December 2024 rests on the stocks with five years of history: the 1,000 most traded today.
- Several NSE sector indices start in 2025–2026 in the source (Capital Goods, Construction, Hospitals, Insurance, NBFC,
  Power, Retail and Telecommunications about June 2026, Cement February 2026, Chemicals March 2025): they are ranked on
  the windows they have.
- SENSEX is a BSE index and not available from NSE's servers.
- Classification history begins with the first download; equal-weight composites use current membership.
