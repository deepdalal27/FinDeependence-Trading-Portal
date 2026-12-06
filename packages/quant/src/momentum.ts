import { assertPeriod, combine, isNum, lag, nulls, rollingMax, rollingMin, sma, type Input, type Series } from "./series.js";

/**
 * Relative Strength Index (Wilder): average gain and loss seeded with the mean of the first `period` changes
 * (first value at bar `period`), then Wilder-smoothed. Null while both averages are zero (a series that has not
 * moved at all), where TA-Lib would print a number.
 */
export function rsi(close: Input, period = 14): Series {
  assertPeriod("period", period);
  const n = close.length;
  const out = nulls(n);
  let avgGain = 0;
  let avgLoss = 0;
  let count = 0;
  let seeded = false;
  for (let i = 1; i < n; i++) {
    const a = close[i];
    const b = close[i - 1];
    if (!isNum(a) || !isNum(b)) {
      // a gap resets the averages: they need `period` fresh changes again
      avgGain = 0;
      avgLoss = 0;
      count = 0;
      seeded = false;
      continue;
    }
    const d = a - b;
    const gain = d > 0 ? d : 0;
    const loss = d < 0 ? -d : 0;
    if (!seeded) {
      avgGain += gain;
      avgLoss += loss;
      if (++count < period) continue;
      avgGain /= period;
      avgLoss /= period;
      seeded = true;
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
    const total = avgGain + avgLoss;
    out[i] = total > 0 ? 100 * (avgGain / total) : null;
  }
  return out;
}

export interface StochasticResult {
  k: Series;
  d: Series;
}

/** Raw %K: where the close sits in the `period`-bar high–low range, 0–100; null on a flat range. */
function rawK(high: Input, low: Input, close: Input, period: number): Series {
  return combine((c, hh, ll) => (hh > ll ? ((c - ll) / (hh - ll)) * 100 : NaN), close, rollingMax(high, period), rollingMin(low, period));
}

/** Both lines start together, as in TA-Lib, so a reading always has its signal line. */
function pair(k: Series, d: Series): StochasticResult {
  return { k: k.map((v, i) => (d[i] == null ? null : v)), d };
}

/** Slow stochastic (14, 3, 3 by default): %K = SMA(raw %K, kSmoothing), %D = SMA(%K, dSmoothing). */
export function stochastic(high: Input, low: Input, close: Input, period = 14, kSmoothing = 3, dSmoothing = 3): StochasticResult {
  const k = sma(rawK(high, low, close, period), kSmoothing);
  return pair(k, sma(k, dSmoothing));
}

/** Stochastic RSI (14, 14, 3, 3): the slow stochastic applied to RSI, TradingView's default form. */
export function stochRsi(close: Input, rsiPeriod = 14, stochPeriod = 14, kSmoothing = 3, dSmoothing = 3): StochasticResult {
  const r = rsi(close, rsiPeriod);
  return stochastic(r, r, r, stochPeriod, kSmoothing, dSmoothing);
}

/** Rate of change over `period` bars, in percent. */
export function roc(close: Input, period = 10): Series {
  assertPeriod("period", period);
  return combine((c, p) => (p !== 0 ? (c / p - 1) * 100 : NaN), close, lag(close, period));
}

/** Commodity Channel Index: (typical price − SMA) / (0.015 · mean absolute deviation); null if the deviation is 0. */
export function cci(high: Input, low: Input, close: Input, period = 20): Series {
  assertPeriod("period", period);
  const tp = combine((h, l, c) => (h + l + c) / 3, high, low, close);
  const mean = sma(tp, period);
  const out = nulls(close.length);
  for (let i = period - 1; i < close.length; i++) {
    const m = mean[i];
    if (m == null) continue;
    let dev = 0;
    for (let j = i - period + 1; j <= i; j++) dev += Math.abs((tp[j] as number) - m);
    dev /= period;
    out[i] = dev > 0 ? ((tp[i] as number) - m) / (0.015 * dev) : null;
  }
  return out;
}

/** Williams %R: −100 · (highest high − close) / (highest high − lowest low), −100…0; null on a flat range. */
export function williamsR(high: Input, low: Input, close: Input, period = 14): Series {
  return combine((c, hh, ll) => (hh > ll ? (-100 * (hh - c)) / (hh - ll) : NaN), close, rollingMax(high, period), rollingMin(low, period));
}

export interface RelativeStrengthResult {
  /** Asset ÷ benchmark (the RS line). Rising means the asset is outperforming. */
  ratio: Series;
  /** Change of the RS line over `rocPeriod` bars, in percent. */
  roc: Series;
  /** Mansfield relative strength: RS line vs its `mansfieldPeriod`-bar average, in percent (> 0 = leadership). */
  mansfield: Series;
}

/**
 * Relative strength of an asset against a benchmark (NIFTY, a sector index). Inputs must be aligned on the same
 * dates (see alignByDate). Defaults: 63 sessions (≈ 3 months) for the change and 250 (≈ 52 weeks) for Mansfield.
 */
export function relativeStrength(asset: Input, benchmark: Input, rocPeriod = 63, mansfieldPeriod = 250): RelativeStrengthResult {
  if (asset.length !== benchmark.length) throw new RangeError("relativeStrength: series must be aligned (same length)");
  const ratio = combine((a, b) => (b > 0 ? a / b : NaN), asset, benchmark);
  return {
    ratio,
    roc: roc(ratio, rocPeriod),
    mansfield: combine((r, m) => (r / m - 1) * 100, ratio, sma(ratio, mansfieldPeriod)),
  };
}
