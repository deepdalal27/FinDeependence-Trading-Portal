/**
 * Series primitives. Conventions for every indicator in this package:
 *  - Output is aligned with the input: one value per bar, same length.
 *  - `null` means "not defined here": warm-up before enough bars exist, a gap in an input series, or a zero
 *    denominator (a flat range, no volume). A missing value is never turned into 0.
 *  - Value i depends only on inputs 0..i (no look-ahead). Tests check this for every indicator.
 *  - Defaults and seeding follow TA-Lib, so results match the industry-standard C library (see docs/INDICATORS.md).
 */

export type Series = Array<number | null>;
export type Input = ReadonlyArray<number | null>;

export const isNum = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

export function assertPeriod(name: string, value: number, min = 1): void {
  if (!Number.isInteger(value) || value < min) throw new RangeError(`${name} must be an integer >= ${min}, got ${value}`);
}

export const nulls = (n: number): Series => new Array<number | null>(n).fill(null);

/** Element-wise combination; null wherever any input is null or the result is not finite. */
export function combine(fn: (...v: number[]) => number, ...xs: Input[]): Series {
  const n = xs[0]?.length ?? 0;
  const out = nulls(n);
  for (let i = 0; i < n; i++) {
    const vals: number[] = [];
    let ok = true;
    for (const x of xs) {
      const v = x[i];
      if (!isNum(v)) {
        ok = false;
        break;
      }
      vals.push(v);
    }
    if (ok) {
      const r = fn(...vals);
      out[i] = Number.isFinite(r) ? r : null;
    }
  }
  return out;
}

/** Rolling sum over `period` values (Neumaier-compensated, so long series do not drift); null if any is null. */
export function rollingSum(x: Input, period: number): Series {
  assertPeriod("period", period);
  const out = nulls(x.length);
  let sum = 0;
  let comp = 0;
  let missing = 0;
  const add = (v: number) => {
    const t = sum + v;
    comp += Math.abs(sum) >= Math.abs(v) ? sum - t + v : v - t + sum;
    sum = t;
  };
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (isNum(v)) add(v);
    else missing++;
    if (i >= period) {
      const old = x[i - period];
      if (isNum(old)) add(-old);
      else missing--;
    }
    if (i >= period - 1 && missing === 0) out[i] = sum + comp;
  }
  return out;
}

/** Simple moving average. */
export function sma(x: Input, period: number): Series {
  return rollingSum(x, period).map((s) => (s === null ? null : s / period));
}

/**
 * Exponential smoothing seeded with the simple average of the first `period` values (TA-Lib's default).
 * A null input resets it: the next value needs `period` fresh observations, so a gap is never bridged by guessing.
 * `kind` "ema" updates (x − prev)·α + prev with α = 2/(n+1); "wilder" updates (prev·(n−1) + x)/n, Wilder's
 * smoothing (RSI, ATR, ADX). Both use TA-Lib's arithmetic order.
 */
function smooth(x: Input, period: number, kind: "ema" | "wilder"): Series {
  assertPeriod("period", period);
  const out = nulls(x.length);
  const k = 2 / (period + 1);
  let prev: number | null = null;
  let seedSum = 0;
  let seedCount = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (!isNum(v)) {
      prev = null;
      seedSum = 0;
      seedCount = 0;
      continue;
    }
    if (prev === null) {
      seedSum += v;
      seedCount++;
      if (seedCount === period) {
        prev = seedSum / period;
        out[i] = prev;
      }
      continue;
    }
    prev = kind === "ema" ? (v - prev) * k + prev : (prev * (period - 1) + v) / period;
    out[i] = prev;
  }
  return out;
}

export const ema = (x: Input, period: number): Series => smooth(x, period, "ema");
export const wilder = (x: Input, period: number): Series => smooth(x, period, "wilder");

/** Rolling maximum / minimum with a monotonic queue (O(n)); null if any value in the window is null. */
function rollingExtreme(x: Input, period: number, isMax: boolean): Series {
  assertPeriod("period", period);
  const out = nulls(x.length);
  const q: number[] = []; // indices, values monotonic
  let head = 0;
  let missing = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (isNum(v)) {
      while (q.length > head && (isMax ? (x[q[q.length - 1]!] as number) <= v : (x[q[q.length - 1]!] as number) >= v)) q.pop();
      q.push(i);
    } else missing++;
    if (i >= period && !isNum(x[i - period])) missing--;
    while (q.length > head && q[head]! <= i - period) head++;
    if (i >= period - 1 && missing === 0 && q.length > head) out[i] = x[q[head]!] as number;
  }
  return out;
}

export const rollingMax = (x: Input, period: number): Series => rollingExtreme(x, period, true);
export const rollingMin = (x: Input, period: number): Series => rollingExtreme(x, period, false);

/**
 * Rolling standard deviation, computed per window in two passes (exact 0 on a flat window).
 * `sample` divides by n − 1; the default population form (÷ n) matches TA-Lib's STDDEV and Bollinger Bands.
 */
export function rollingStdev(x: Input, period: number, opts: { sample?: boolean } = {}): Series {
  assertPeriod("period", period, opts.sample ? 2 : 1);
  const out = nulls(x.length);
  const means = sma(x, period);
  for (let i = period - 1; i < x.length; i++) {
    const m = means[i];
    if (m == null) continue;
    let ss = 0;
    for (let j = i - period + 1; j <= i; j++) ss += ((x[j] as number) - m) ** 2;
    out[i] = Math.sqrt(ss / (opts.sample ? period - 1 : period));
  }
  return out;
}

/** x[i − n]; null for the first n bars. */
export function lag(x: Input, n = 1): Series {
  assertPeriod("lag", n, 0);
  return x.map((_, i) => (i >= n && isNum(x[i - n]) ? (x[i - n] as number) : null));
}

/** Simple returns x[i]/x[i−1] − 1. */
export const simpleReturns = (x: Input): Series => combine((a, b) => (b === 0 ? NaN : a / b - 1), x, lag(x));

/** Natural-log returns ln(x[i]/x[i−1]). */
export const logReturns = (x: Input): Series => combine((a, b) => (a > 0 && b > 0 ? Math.log(a / b) : NaN), x, lag(x));
