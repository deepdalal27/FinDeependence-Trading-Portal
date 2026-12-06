# Price action and chart patterns (Phase 3b)

`packages/quant` turns daily bars into price-action facts and chart patterns with written, testable rules. The same
rules apply to every stock; nothing is drawn by hand or judged by eye.

**What these are, and are not.** A pattern here is a description of price history that meets the rules below. It
is not a forecast. Patterns turn up in random price series too: on one 5-year random walk the scanner found
about 14 a year. Whether a pattern has any edge in Indian stocks, and under which market conditions, is measured in the
backtests (Phase 6) before any signal relies on it.

## Shared rules

- **As of a bar.** Every function answers for a given bar using that bar and earlier ones only. A swing point
  counts only once it is confirmed (3 bars later by default). Tests recompute every result on histories cut at
  each bar and require identical answers. Where a result describes later history (when a gap was filled), it says
  so, and an "as of" helper gives what was known at a bar.
- **Swing points** are 3-bar fractals: a high above the 3 highs before it and not below the 3 after it (lows
  mirrored). This matches the swings on StockScans' daily charts. Of two swings of the same kind in a row, the
  more extreme one is kept, so highs and lows alternate.
- **ATR** (14, Wilder) scales tolerances, so a rule means the same on a ₹50 stock and a ₹50,000 one.
- **Volume confirmation** compares the deciding bar's volume with the average of the 20 sessions before it:
  1.5× confirms (1.4× for cup and handle, William O'Neil's rule). It is reported, not required, except where a
  rule below says so.
- **Status.** `forming`: the shape is complete but no close has broken its trigger. `confirmed`: a close beyond
  the trigger in the expected direction. `failed`: a close beyond the invalidation level first (or the wrong way
  out of a shape with a bias). Confirmed and failed patterns are reported for 10 bars after the deciding close;
  forming ones until their last swing is 60 bars old. `knownIndex` is the first bar a system could act on.
- Bars must be split/bonus-adjusted and from one series (see docs/INDICATORS.md).

## Price action

| Measure | Rule |
|---|---|
| Gap | Open at least 2% beyond the previous close, and the whole session stays beyond it (gap up: low > previous close). Zone: previous close to the session's low (high, for a gap down). Filled when a later bar trades back to the previous close. A stricter full gap (beyond the previous high/low) is available. |
| 52-week high/low | Highest high and lowest low of sessions dated within one calendar year up to the bar. Null until the history covers that year: a newer listing has no 52-week figure. "New high": this bar's high beats every other high in the window. |
| Market structure | The last two swing highs (HH/LH) and lows (HL/LL). Up: higher highs and higher lows; down: lower highs and lower lows; else range. |
| Support/resistance | Swing highs and lows of the last 250 bars, clustered when within 0.5 ATR of a level's average; a level needs 2 swings. Below the close: support; above: resistance; nearest first, with distance in % and in ATRs. |
| Breakout | The first close above the prior 20-bar high (or below the low), or above the prior 52-week high (below the low). Flagged when the prior range was at most 10% wide (a base or channel breakout). Held after 3 closes beyond the level; failed if a close returns inside within those 3. |
| Consolidation | 20-bar range in % of the close (tight at ≤ 10%), and Bollinger band width ranked against its last 120 sessions (a squeeze in the narrowest 20%). |
| Timeframes | Weekly (ISO weeks) and monthly bars resampled from daily: first open, highest high, lowest low, last close, summed volume; dated by the last session, with the last bar marked partial while its period can still have sessions. |

## Patterns

| Pattern | Rules (defaults) | Trigger, target, invalidation |
|---|---|---|
| Double bottom / top | Two swing lows within 3% of each other, 10–150 bars apart, with no swing low between them below the higher of the two. Neckline: the highest high between them, at least 3% and 1.5 ATR above the higher bottom. The fall into the first bottom started above the neckline (within the 60 bars before it). Top mirrored. | Close above the neckline. Target: neckline + its distance from the lower bottom. Invalid below the lower bottom. |
| Head and shoulders (and inverse) | Right shoulder: the latest swing high (or an earlier one if only lower highs followed). Head: the highest swing high in the 120 bars before it. Left shoulder: the highest swing high 0.4–2.5× the head-to-right-shoulder distance before the head. Neckline through the lowest lows between them. Head height above the neckline ≥ 3% and 2 ATR; shoulders ≥ ¼ of it above the neckline and within ½ of it of each other; head ≥ ¼ of it above both shoulders; neckline rise or fall ≤ ½ of it; the rise into the left shoulder began below the neckline. | Close below the neckline (at that bar). Target: neckline − height. Invalid above the right shoulder (failed above the head). |
| Triangles, wedges, rectangles, channels | The last 5 or 6 alternating swings within 120 bars, at least 15 bars long. Least-squares lines through the highs and through the lows; every swing within 0.5 ATR of its line and every close within the lines (± 0.25 ATR). A line moving less than 0.75 ATR over the shape is flat. Converging (width shrinks by 25%+): ascending triangle (flat top, rising lows), descending (falling top, flat lows), symmetrical (both), rising wedge, falling wedge. Parallel: rectangle (both flat), rising or falling channel. | First close outside the lines. Ascending triangle and falling wedge are bullish, descending triangle and rising wedge bearish, the rest neutral until they break. Target: the shape's starting height from the breakout. A triangle or wedge that reaches its apex without a break is dropped. |
| Flag and pennant (bull and bear) | Pole: a move of 8%+ within 15 bars into a swing high (low for bear). Body: 5–20 bars that give back at most half the pole, on lower average volume than the pole, drifting against the pole or sideways (no more than 1 ATR with it). Pennant: the body's second half spans at most 60% of its first half's range, and it drifts at most 1 ATR either way. | First close above every bar of the body. Target: trigger + pole. Invalid at a 50% retracement of the pole. |
| Cup and handle | Left and right rims: swing highs 30–325 bars apart, within 5% of each other, the highest points of the cup. Depth 12–35%. Rounded: the bottom sits in the middle 60% of the cup and the price spends at least 40% of the cup in its lowest third (a V spends about a third). Handle: 5–25 bars after the right rim, in the cup's upper half and at most 15% deep. | Close above the right rim. Target: rim + cup depth. Invalid below the handle's floor. |

Several patterns can describe one stretch of history (an inverse head and shoulders whose head and neckline also
form a cup). Each is reported; the scoring layer decides what to use.

## How it is checked

- **Against StockScans' published chart facts** for POLYCAB (retrieved 2026-12-06): the 52-week high and low with
  their dates, the five gaps it lists from April 2026 with their zones and fill dates, the swing points of the last
  month and the lower-highs/lower-lows structure all match exactly. Its "possible double bottom" (lows of 23 Oct and
  19 Nov 2026) is found on the same two lows; our neckline is the highest high between them (₹8,277), where
  StockScans uses the highest close (₹8,080.50).
- **Constructed series** for every pattern: forming before the trigger, confirmed at the exact breakout bar, with
  target, invalidation and volume confirmation; and near-misses that must not match (unequal tops, a shallow dip,
  no prior trend, lopsided shoulders, a V-shaped cup, a deep handle, a flag without volume drying up, a close outside
  a triangle's lines).
- **No look-ahead** on real and constructed data, at every third bar.

Speed: about 2 ms per stock for today's patterns, and 80 ms for a full 5-year history of pattern events.
