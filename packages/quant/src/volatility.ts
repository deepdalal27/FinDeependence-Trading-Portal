import { assertPeriod, combine, ema, isNum, lag, logReturns, nulls, rollingStdev, simpleReturns, sma, wilder, type Input, type Series } from "./series.js";

/** True range: max(high − low, |high − prev close|, |low − prev close|). Undefined on the first bar (TA-Lib). */
export function trueRange(high: Input, low: Input, close: Input): Series {
  return combine((h, l, pc) => Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)), high, low, lag(close));
}

/** Average true range: Wilder-smoothed true range, seeded with the mean of the first `period` (first at bar `period`). */
export function atr(high: Input, low: Input, close: Input, period = 14): Series {
  return wilder(trueRange(high, low, close), period);
}

/**
 * Historical (realised) volatility: sample standard deviation of `period` daily log returns, annualised with
 * √annualization, in percent. 252 sessions a year is the market convention.
 */
export function historicalVolatility(close: Input, period = 20, annualization = 252): Series {
  const sd = rollingStdev(logReturns(close), period, { sample: true });
  return sd.map((v) => (v == null ? null : v * Math.sqrt(annualization) * 100));
}

export interface Bands {
  upper: Series;
  middle: Series;
  lower: Series;
}

/** Bollinger Bands: SMA(period) ± k · population standard deviation (TA-Lib BBANDS defaults). */
export function bollinger(close: Input, period = 20, k = 2): Bands {
  const middle = sma(close, period);
  const sd = rollingStdev(close, period);
  return {
    upper: combine((m, s) => m + k * s, middle, sd),
    middle,
    lower: combine((m, s) => m - k * s, middle, sd),
  };
}

/** Keltner Channels: EMA(period) of close ± multiplier · ATR(atrPeriod) (defaults 20, 10, 2). */
export function keltner(high: Input, low: Input, close: Input, period = 20, atrPeriod = 10, multiplier = 2): Bands {
  const middle = ema(close, period);
  const a = atr(high, low, close, atrPeriod);
  return {
    upper: combine((m, r) => m + multiplier * r, middle, a),
    middle,
    lower: combine((m, r) => m - multiplier * r, middle, a),
  };
}

/**
 * Rolling beta of an asset against a benchmark: cov(r_asset, r_bench) / var(r_bench) over `period` daily simple
 * returns. The two series must already be aligned on the same dates (see alignByDate). Null if the benchmark
 * did not move over the window.
 */
export function beta(asset: Input, benchmark: Input, period = 252): Series {
  assertPeriod("period", period, 2);
  if (asset.length !== benchmark.length) throw new RangeError("beta: series must be aligned (same length)");
  const ra = simpleReturns(asset);
  const rb = simpleReturns(benchmark);
  const out = nulls(asset.length);
  for (let i = period; i < asset.length; i++) {
    let sa = 0;
    let sb = 0;
    let ok = true;
    for (let j = i - period + 1; j <= i; j++) {
      if (!isNum(ra[j]) || !isNum(rb[j])) {
        ok = false;
        break;
      }
      sa += ra[j] as number;
      sb += rb[j] as number;
    }
    if (!ok) continue;
    const ma = sa / period;
    const mb = sb / period;
    let cov = 0;
    let varB = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const db = (rb[j] as number) - mb;
      cov += ((ra[j] as number) - ma) * db;
      varB += db * db;
    }
    out[i] = varB > 0 ? cov / varB : null;
  }
  return out;
}

/** Drawdown from the running peak, in percent (0 at a new high, negative below it). */
export function drawdown(close: Input): Series {
  const out = nulls(close.length);
  let peak = -Infinity;
  for (let i = 0; i < close.length; i++) {
    const c = close[i];
    if (!isNum(c)) continue;
    peak = Math.max(peak, c);
    out[i] = (c / peak - 1) * 100;
  }
  return out;
}

/** Worst peak-to-trough decline within each trailing window of `period` bars, in percent (≤ 0). */
export function rollingMaxDrawdown(close: Input, period = 252): Series {
  assertPeriod("period", period, 2);
  const out = nulls(close.length);
  for (let i = period - 1; i < close.length; i++) {
    let peak = -Infinity;
    let worst = 0;
    let ok = true;
    for (let j = i - period + 1; j <= i; j++) {
      const c = close[j];
      if (!isNum(c)) {
        ok = false;
        break;
      }
      peak = Math.max(peak, c);
      worst = Math.min(worst, c / peak - 1);
    }
    if (ok) out[i] = worst * 100;
  }
  return out;
}

/** Maximum drawdown of a whole series, in percent (≤ 0), with the peak and trough positions; null if empty. */
export function maxDrawdown(close: Input): { pct: number; peakIndex: number; troughIndex: number } | null {
  let best: { pct: number; peakIndex: number; troughIndex: number } | null = null;
  let peak = -Infinity;
  let peakIndex = -1;
  for (let i = 0; i < close.length; i++) {
    const c = close[i];
    if (!isNum(c)) continue;
    if (c > peak) {
      peak = c;
      peakIndex = i;
    }
    const dd = (c / peak - 1) * 100;
    if (best === null || dd < best.pct) best = { pct: dd, peakIndex, troughIndex: i };
  }
  return best;
}
