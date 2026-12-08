import { assertPeriod, combine, isNum, lag, nulls, rollingMax, rollingMin, rollingSum, sma, type Input, type Series } from "./series.js";

/** Average volume over `period` sessions. */
export const volumeSma = (volume: Input, period = 20): Series => sma(volume, period);

/**
 * Relative volume: today's volume ÷ the average of the previous `period` sessions (today excluded, so a spike
 * does not dilute its own baseline). Null when there were no trades in the baseline window.
 */
export function relativeVolume(volume: Input, period = 20): Series {
  const base = lag(sma(volume, period), 1);
  return combine((v, b) => (b > 0 ? v / b : NaN), volume, base);
}

/** Volume expansion: relative volume at or above `threshold` (default 1.5×). Null where relative volume is. */
export function volumeExpansion(volume: Input, period = 20, threshold = 1.5): Array<boolean | null> {
  return relativeVolume(volume, period).map((r) => (r == null ? null : r >= threshold));
}

/** On-balance volume, starting from the first bar's volume (TA-Lib). Flat closes add nothing. */
export function obv(close: Input, volume: Input): Series {
  const out = nulls(close.length);
  let acc: number | null = null;
  let prev: number | null = null;
  for (let i = 0; i < close.length; i++) {
    const c = close[i];
    const v = volume[i];
    if (!isNum(c) || !isNum(v)) {
      acc = null; // a gap breaks the running total; it restarts at the next complete bar
      prev = null;
      continue;
    }
    if (acc === null || prev === null) acc = v;
    else if (c > prev) acc += v;
    else if (c < prev) acc -= v;
    prev = c;
    out[i] = acc;
  }
  return out;
}

/** Close location value: +1 at the high, −1 at the low; 0 when high = low (no range, no money flow). */
const clv = (h: number, l: number, c: number) => (h > l ? (c - l - (h - c)) / (h - l) : 0);

/** Chaikin accumulation/distribution line: running sum of close location value × volume. */
export function accumulationDistribution(high: Input, low: Input, close: Input, volume: Input): Series {
  const out = nulls(close.length);
  let acc = 0;
  for (let i = 0; i < close.length; i++) {
    const [h, l, c, v] = [high[i], low[i], close[i], volume[i]];
    if (!isNum(h) || !isNum(l) || !isNum(c) || !isNum(v)) {
      acc = 0;
      continue;
    }
    acc += clv(h, l, c) * v;
    out[i] = acc;
  }
  return out;
}

/** Chaikin money flow: Σ(close location value × volume) ÷ Σ volume over `period` bars; null with no volume. */
export function chaikinMoneyFlow(high: Input, low: Input, close: Input, volume: Input, period = 20): Series {
  const flow = combine((h, l, c, v) => clv(h, l, c) * v, high, low, close, volume);
  return combine((f, v) => (v > 0 ? f / v : NaN), rollingSum(flow, period), rollingSum(volume, period));
}

/**
 * Money flow index: 100 · positive ÷ (positive + negative) money flow over `period` bars, where money flow is
 * typical price × volume, signed by the change in typical price (unchanged adds to neither). Null with no flow.
 */
export function moneyFlowIndex(high: Input, low: Input, close: Input, volume: Input, period = 14): Series {
  assertPeriod("period", period);
  const tp = combine((h, l, c) => (h + l + c) / 3, high, low, close);
  // A typical price that is unchanged in decimal terms can differ by floating-point noise, depending on how
  // h + l + c rounds; within 1e-14 relative it counts as unchanged (no flow), as in TA-Lib 0.8.
  const moved = (t: number, p: number) => Math.abs(t - p) > 1e-14 * (Math.abs(t) + Math.abs(p));
  const pos = combine((t, p, v) => (t > p && moved(t, p) ? t * v : 0), tp, lag(tp), volume);
  const neg = combine((t, p, v) => (t < p && moved(t, p) ? t * v : 0), tp, lag(tp), volume);
  return combine((p, n) => (p + n > 0 ? (100 * p) / (p + n) : NaN), rollingSum(pos, period), rollingSum(neg, period));
}

/**
 * Rolling VWAP over `period` sessions from the exchange's traded value: Σ traded value ÷ Σ volume. Null if any
 * session in the window lacks traded value or no shares traded.
 */
export function rollingVwap(tradedValue: Input, volume: Input, period = 20): Series {
  return combine((tv, v) => (v > 0 ? tv / v : NaN), rollingSum(tradedValue, period), rollingSum(volume, period));
}

/** Delivery percentage: delivered ÷ traded quantity × 100. Null where the source does not publish delivery data. */
export function deliveryPercent(deliveryQty: Input, volume: Input): Series {
  return combine((d, v) => (v > 0 && d >= 0 && d <= v ? (d / v) * 100 : NaN), deliveryQty, volume);
}

/**
 * Price–volume divergence over `period` bars, on OBV: −1 (bearish) when the close is at a period high but OBV is
 * below its own period high (the high is not confirmed by volume); +1 (bullish) for the mirror case at a period
 * low; 0 otherwise.
 */
export function priceVolumeDivergence(close: Input, volume: Input, period = 20): Series {
  const o = obv(close, volume);
  const [ch, cl, oh, ol] = [rollingMax(close, period), rollingMin(close, period), rollingMax(o, period), rollingMin(o, period)];
  return combine((c, o1, chi, clo, ohi, olo) => (c >= chi && o1 < ohi ? -1 : c <= clo && o1 > olo ? 1 : 0), close, o, ch, cl, oh, ol);
}
