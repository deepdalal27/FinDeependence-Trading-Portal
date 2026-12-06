import { assertPeriod, combine, ema, isNum, nulls, rollingMax, rollingMin, type Input, type Series } from "./series.js";
import { atr } from "./volatility.js";

export interface MacdResult {
  macd: Series;
  signal: Series;
  histogram: Series;
}

/**
 * MACD: EMA(fast) − EMA(slow), each seeded at its own start, with an EMA(signal) of that line.
 * (TA-Lib's MACD function seeds the fast EMA at the slow EMA's start instead; the two agree after warm-up.)
 */
export function macd(close: Input, fast = 12, slow = 26, signalPeriod = 9): MacdResult {
  assertPeriod("fast", fast);
  assertPeriod("slow", slow);
  if (fast >= slow) throw new RangeError("fast period must be shorter than slow period");
  const line = combine((a, b) => a - b, ema(close, fast), ema(close, slow));
  const signal = ema(line, signalPeriod);
  return { macd: line, signal, histogram: combine((a, b) => a - b, line, signal) };
}

export interface DirectionalResult {
  adx: Series;
  plusDi: Series;
  minusDi: Series;
}

/**
 * Wilder's directional movement system, exactly as TA-Lib computes it: +DM/−DM/TR are summed over the first
 * period − 1 bars, then Wilder-smoothed; ±DI = 100·DM/TR from bar `period`; ADX is the average of the first
 * `period` DX values (first at bar 2·period − 1), then Wilder-smoothed. A zero true range or zero DI sum gives null.
 */
export function adx(high: Input, low: Input, close: Input, period = 14): DirectionalResult {
  assertPeriod("period", period, 2);
  const n = close.length;
  const plusDi = nulls(n);
  const minusDi = nulls(n);
  const out = nulls(n);
  for (let i = 0; i < n; i++) if (!isNum(high[i]) || !isNum(low[i]) || !isNum(close[i])) throw new RangeError(`adx: missing price at bar ${i}`);
  const h = high as number[];
  const l = low as number[];
  const c = close as number[];
  let pdm = 0;
  let mdm = 0;
  let tr = 0;
  let dxSum = 0;
  let dxCount = 0;
  let prevAdx: number | null = null;
  for (let i = 1; i < n; i++) {
    const up = h[i]! - h[i - 1]!;
    const down = l[i - 1]! - l[i]!;
    let p = 0;
    let m = 0;
    if (down > 0 && up < down) m = down;
    else if (up > 0 && up > down) p = up;
    const t = Math.max(h[i]! - l[i]!, Math.abs(h[i]! - c[i - 1]!), Math.abs(l[i]! - c[i - 1]!));
    if (i < period) {
      pdm += p;
      mdm += m;
      tr += t;
      continue;
    }
    pdm = pdm - pdm / period + p;
    mdm = mdm - mdm / period + m;
    tr = tr - tr / period + t;
    if (tr === 0) continue;
    const pdi = (100 * pdm) / tr;
    const mdi = (100 * mdm) / tr;
    plusDi[i] = pdi;
    minusDi[i] = mdi;
    const sum = pdi + mdi;
    if (sum === 0) continue;
    const dx = (100 * Math.abs(pdi - mdi)) / sum;
    if (prevAdx === null) {
      dxSum += dx;
      dxCount++;
      if (dxCount === period) {
        prevAdx = dxSum / period;
        out[i] = prevAdx;
      }
    } else {
      prevAdx = (prevAdx * (period - 1) + dx) / period;
      out[i] = prevAdx;
    }
  }
  return { adx: out, plusDi, minusDi };
}

export interface SupertrendResult {
  /** The active band: below price in an uptrend, above it in a downtrend. */
  line: Series;
  /** +1 uptrend, −1 downtrend. */
  direction: Series;
}

/**
 * Supertrend (TradingView's ta.supertrend logic) on hl2 ± factor·ATR(atrPeriod), with Wilder/TA-Lib ATR.
 * Bands only tighten while the trend holds; the trend flips when the close crosses the active band.
 */
export function supertrend(high: Input, low: Input, close: Input, atrPeriod = 10, factor = 3): SupertrendResult {
  if (!(factor > 0)) throw new RangeError("factor must be > 0");
  const a = atr(high, low, close, atrPeriod);
  const n = close.length;
  const line = nulls(n);
  const direction = nulls(n);
  let upPrev: number | null = null;
  let loPrev: number | null = null;
  let stPrev: number | null = null;
  for (let i = 0; i < n; i++) {
    const r = a[i];
    if (r == null) {
      // warm-up, or a gap: the bands and trend start afresh once ATR is defined again
      upPrev = null;
      loPrev = null;
      stPrev = null;
      continue;
    }
    const src = ((high[i] as number) + (low[i] as number)) / 2;
    let upper = src + factor * r;
    let lower = src - factor * r;
    const prevClose = close[i - 1] as number;
    if (loPrev !== null && upPrev !== null) {
      lower = lower > loPrev || prevClose < loPrev ? lower : loPrev;
      upper = upper < upPrev || prevClose > upPrev ? upper : upPrev;
    }
    const c = close[i] as number;
    let up: boolean; // uptrend?
    if (stPrev === null) up = false;
    else if (stPrev === upPrev) up = c > upper;
    else up = !(c < lower);
    const st = up ? lower : upper;
    line[i] = st;
    direction[i] = up ? 1 : -1;
    upPrev = upper;
    loPrev = lower;
    stPrev = st;
  }
  return { line, direction };
}

export interface IchimokuResult {
  /** Conversion line: midpoint of the `conversion`-bar high/low range. */
  tenkan: Series;
  /** Base line: midpoint of the `base`-bar range. */
  kijun: Series;
  /** The cloud at this bar: leading span A/B as computed displacement − 1 bars earlier (TradingView's offset). */
  spanA: Series;
  spanB: Series;
  /** Leading spans computed at this bar, which a chart draws displacement − 1 bars ahead. */
  spanAAhead: Series;
  spanBAhead: Series;
}

/**
 * Ichimoku Kinko Hyo (9, 26, 52, displacement 26). Every value at bar i uses data up to i only: the cloud
 * "at" bar i is the one projected from the past. The lagging span is close[i] compared with close[i − 25],
 * so it needs no separate series.
 */
export function ichimoku(high: Input, low: Input, conversion = 9, base = 26, spanBPeriod = 52, displacement = 26): IchimokuResult {
  assertPeriod("displacement", displacement, 1);
  const mid = (p: number) => combine((hh, ll) => (hh + ll) / 2, rollingMax(high, p), rollingMin(low, p));
  const tenkan = mid(conversion);
  const kijun = mid(base);
  const spanAAhead = combine((a, b) => (a + b) / 2, tenkan, kijun);
  const spanBAhead = mid(spanBPeriod);
  const shift = displacement - 1;
  const delay = (x: Series): Series => x.map((_, i) => (i >= shift ? (x[i - shift] ?? null) : null));
  return { tenkan, kijun, spanA: delay(spanAAhead), spanB: delay(spanBAhead), spanAAhead, spanBAhead };
}
