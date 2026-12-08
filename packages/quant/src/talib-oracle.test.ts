/**
 * The indicator engine against TA-Lib itself, on random price series made afresh on every run (a live oracle, as
 * suggested by TA-Lib's maintainer in issue #12). reference.test.ts checks two frozen datasets; this one checks
 * inputs nobody recorded in advance, so a formula bug that those bars do not trigger still fails.
 *
 * - `ta-lib` (npm, the official TypeScript port of the C library, BSD-3-Clause) is a devDependency of the tests
 *   only: the engine itself has no dependency.
 * - Gap-free series only, with strictly positive ranges and no flat stretches. Where the engine deliberately differs
 *   from TA-Lib (null inputs, flat prices, a window without money flow) the edge-case tests and the frozen
 *   references stay the authority; definitions TA-Lib does not share (historical volatility, drawdown, VWAP on
 *   traded value, relative strength, the divergence rule, Keltner on the close) are checked there too.
 * - Fixed seeds keep a reproducible core; each run adds series from a run seed shown in the test names. Re-run a
 *   failure with FUZZ_SEED=<seed>.
 */
import { describe, expect, it } from "vitest";
import * as ta from "ta-lib";
import { cci, roc, rsi, stochastic, stochRsi, williamsR } from "./momentum.js";
import { ema, rollingStdev, sma, type Series } from "./series.js";
import { adx, ichimoku, macd, supertrend } from "./trend.js";
import { atr, beta, bollinger, keltner, trueRange } from "./volatility.js";
import { accumulationDistribution, chaikinMoneyFlow, moneyFlowIndex, obv, relativeVolume, volumeSma } from "./volume.js";

const TOL = 1e-9;

/** mulberry32: small, fast, seedable. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Bars { open: number[]; high: number[]; low: number[]; close: number[]; volume: number[]; bench: number[] }

/**
 * A random daily series: trending and falling stretches, volatility that changes, crash and rally days, opening
 * gaps, isolated days without trades, and a correlated benchmark. Lengths from 30 to 420 sessions, so short
 * histories (inside a 200-session warm-up) are covered too.
 */
function randomBars(seed: number): Bars {
  const r = rng(seed);
  const normal = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const n = 30 + Math.floor(r() * 391);
  const out: Bars = { open: [], high: [], low: [], close: [], volume: [], bench: [] };
  let price = 50 + r() * 3000;
  let index = 15000 + r() * 10000;
  let drift = 0;
  let vol = 0.01 + r() * 0.02;
  for (let i = 0; i < n; i++) {
    if (i % 40 === 0) {
      drift = (r() - 0.5) * 0.006; // a new trend every 40 sessions or so
      vol = 0.006 + r() * 0.03;
    }
    const benchRet = 0.0003 + normal() * 0.009;
    let ret = drift + 1.1 * benchRet + normal() * vol;
    const shock = r();
    if (shock < 0.01) ret = -0.08 - r() * 0.08; // crash day
    else if (shock < 0.02) ret = 0.06 + r() * 0.06; // rally day
    const prev = price;
    price = Math.max(1, prev * Math.exp(ret));
    index *= Math.exp(benchRet);
    const gap = r() < 0.05 ? (r() - 0.5) * 0.08 : normal() * 0.004;
    const open = prev * Math.exp(gap);
    const round2 = (x: number) => Math.round(x * 100) / 100;
    // a strictly positive range: no flat bars
    const high = round2(Math.max(open, price) * (1 + 0.001 + Math.abs(normal()) * vol * 0.4));
    const low = round2(Math.min(open, price) * (1 - 0.001 - Math.abs(normal()) * vol * 0.4));
    out.open.push(round2(open));
    out.high.push(high);
    out.low.push(Math.min(low, high - 0.01));
    out.close.push(Math.min(high, Math.max(low, round2(price))));
    out.volume.push(r() < 0.015 ? 0 : Math.round(Math.exp(11 + r() * 4 + normal() * 0.5))); // a few days without trades
    out.bench.push(round2(index));
  }
  return out;
}

/** TA-Lib's { begIdx, values } laid out on the input's bars, null in the warm-up. */
function aligned(n: number, begIdx: number, values: ArrayLike<number>): Series {
  const out: Series = new Array(n).fill(null);
  for (let k = 0; k < values.length; k++) out[begIdx + k] = values[k]!;
  return out;
}

/** A TA-Lib function of one series applied to the defined part of one of ours (e.g. a signal line on MACD). */
function onDefined(series: Series, f: (x: Float64Array) => { begIdx: number; values: ArrayLike<number> }): Series {
  const first = series.findIndex((x) => x != null);
  if (first < 0) return new Array(series.length).fill(null);
  const res = f(Float64Array.from(series.slice(first) as number[]));
  return aligned(series.length, first + res.begIdx, res.values);
}

/** The first bar where both series are defined and equal, or the series length if there is none. */
function firstAgreement(a: Series, b: Series): number {
  const i = a.findIndex((x, k) => x != null && x === b[k]);
  return i < 0 ? a.length : i;
}

function mismatches(actual: Series, expected: Series, from = 0): string[] {
  const bad: string[] = [];
  if (actual.length !== expected.length) return [`length ${actual.length} vs ${expected.length}`];
  for (let i = from; i < expected.length; i++) {
    const a = actual[i] ?? null;
    const e = expected[i] ?? null;
    if (a === null || e === null) {
      if (a !== e) bad.push(`[${i}] ours ${a} vs TA-Lib ${e}`);
    } else if (Math.abs(a - e) > TOL * Math.max(1, Math.abs(a), Math.abs(e))) bad.push(`[${i}] ours ${a} vs TA-Lib ${e}`);
  }
  return bad;
}

/** Every comparison: our value and TA-Lib's for the same parameters, and the first bar compared. */
function comparisons(b: Bars): Array<[string, Series, Series, number?]> {
  const { high, low, close, volume } = b;
  const n = close.length;
  const hlc = { high, low, close };
  const hlcv = { high, low, close, volume };
  const one = (r: { begIdx: number; values: ArrayLike<number> }) => aligned(n, r.begIdx, r.values);
  const out: Array<[string, Series, Series, number?]> = [];
  for (const p of [10, 20, 50, 100, 200]) out.push([`sma${p}`, sma(close, p), one(ta.sma(close, { timePeriod: p }))]);
  for (const p of [9, 12, 20, 21, 26, 50]) out.push([`ema${p}`, ema(close, p), one(ta.ema(close, { timePeriod: p }))]);

  // MACD as EMA12 − EMA26, each seeded at its own start, with a 9-period EMA signal (as in gen_reference.py)
  const m = macd(close, 12, 26, 9);
  const e12 = one(ta.ema(close, { timePeriod: 12 }));
  const e26 = one(ta.ema(close, { timePeriod: 26 }));
  const line = e26.map((x, i) => (x == null || e12[i] == null ? null : e12[i]! - x));
  const signal = onDefined(line, (x) => ta.ema(x, { timePeriod: 9 }));
  out.push(["macd", m.macd, line], ["macdSignal", m.signal, signal], ["macdHist", m.histogram, line.map((x, i) => (x == null || signal[i] == null ? null : x - signal[i]!))]);

  const rsi14 = one(ta.rsi(close, { timePeriod: 14 }));
  out.push(["rsi14", rsi(close, 14), rsi14]);
  const st = stochastic(high, low, close, 14, 3, 3);
  const tst = ta.stoch(hlc, { fastKPeriod: 14, slowKPeriod: 3, slowKMaType: 0, slowDPeriod: 3, slowDMaType: 0 });
  out.push(["stochK", st.k, aligned(n, tst.begIdx, tst.outSlowK)], ["stochD", st.d, aligned(n, tst.begIdx, tst.outSlowD)]);
  // Stochastic RSI: TA-Lib's STOCH on the RSI series
  const sr = stochRsi(close, 14, 14, 3, 3);
  const firstRsi = rsi14.findIndex((x) => x != null);
  if (firstRsi >= 0) {
    const rs = Float64Array.from(rsi14.slice(firstRsi) as number[]);
    const tsr = ta.stoch({ high: rs, low: rs, close: rs }, { fastKPeriod: 14, slowKPeriod: 3, slowKMaType: 0, slowDPeriod: 3, slowDMaType: 0 });
    out.push(["stochRsiK", sr.k, aligned(n, firstRsi + tsr.begIdx, tsr.outSlowK)], ["stochRsiD", sr.d, aligned(n, firstRsi + tsr.begIdx, tsr.outSlowD)]);
  }
  out.push(
    ["roc10", roc(close, 10), one(ta.roc(close, { timePeriod: 10 }))],
    ["cci20", cci(high, low, close, 20), one(ta.cci(hlc, { timePeriod: 20 }))],
    ["willr14", williamsR(high, low, close, 14), one(ta.willr(hlc, { timePeriod: 14 }))],
    ["atr14", atr(high, low, close, 14), one(ta.atr(hlc, { timePeriod: 14 }))],
    ["trange", trueRange(high, low, close), one(ta.trange(hlc))],
  );
  const d = adx(high, low, close, 14);
  out.push(
    ["adx14", d.adx, one(ta.adx(hlc, { timePeriod: 14 }))],
    ["plusDi14", d.plusDi, one(ta.plusDi(hlc, { timePeriod: 14 }))],
    ["minusDi14", d.minusDi, one(ta.minusDi(hlc, { timePeriod: 14 }))],
  );
  // Supertrend: TA-Lib 0.8 starts in an uptrend, the engine (TradingView's definition) in a downtrend. From the
  // first bar where the directions agree the two must be identical; a separate test checks the bars before it.
  const sup = supertrend(high, low, close, 10, 3);
  const tsu = ta.supertrend(hlc, { timePeriod: 10, multiplier: 3 });
  const supDir = aligned(n, tsu.begIdx, tsu.outTrend);
  const agree = firstAgreement(sup.direction, supDir);
  out.push(["supertrend", sup.line, aligned(n, tsu.begIdx, tsu.outSupertrend), agree], ["supertrendDir", sup.direction, supDir, agree]);
  // Ichimoku: TA-Lib starts every line at bar 51 and draws the spans 26 bars ahead (TradingView and the engine: 25),
  // so the lines and the spans before they are shifted forward are compared, from bar 51.
  const ich = ichimoku(high, low, 9, 26, 52, 26);
  const ti = ta.ichimoku({ high, low }, { tenkanPeriod: 9, kijunPeriod: 26, senkouBPeriod: 52 });
  out.push(
    ["tenkan", ich.tenkan, aligned(n, ti.begIdx, ti.outTenkanSen), 51],
    ["kijun", ich.kijun, aligned(n, ti.begIdx, ti.outKijunSen), 51],
    ["spanAAhead", ich.spanAAhead, aligned(n, ti.begIdx, ti.outSenkouSpanA), 51],
    ["spanBAhead", ich.spanBAhead, aligned(n, ti.begIdx, ti.outSenkouSpanB), 51],
  );
  const bb = bollinger(close, 20, 2);
  const tbb = ta.bbands(close, { timePeriod: 20, nbDevUp: 2, nbDevDn: 2, maType: 0 });
  out.push(
    ["bbUpper", bb.upper, aligned(n, tbb.begIdx, tbb.outUpperBand)],
    ["bbMiddle", bb.middle, aligned(n, tbb.begIdx, tbb.outMiddleBand)],
    ["bbLower", bb.lower, aligned(n, tbb.begIdx, tbb.outLowerBand)],
    ["stddev20", rollingStdev(close, 20), one(ta.stddev(close, { timePeriod: 20, nbDev: 1 }))],
  );
  // Keltner: EMA20 ± 2 × ATR10
  const kc = keltner(high, low, close, 20, 10, 2);
  const e20 = one(ta.ema(close, { timePeriod: 20 }));
  const a10 = one(ta.atr(hlc, { timePeriod: 10 }));
  const band = (sign: number) => e20.map((x, i) => (x == null || a10[i] == null ? null : x + sign * 2 * a10[i]!));
  out.push(["kcMiddle", kc.middle, e20], ["kcUpper", kc.upper, band(1)], ["kcLower", kc.lower, band(-1)]);
  out.push(
    ["obv", obv(close, volume), one(ta.obv(close, { volume }))],
    ["ad", accumulationDistribution(high, low, close, volume), one(ta.ad(hlcv))],
    ["mfi14", moneyFlowIndex(high, low, close, volume, 14), one(ta.mfi(hlcv, { timePeriod: 14 }))],
    ["volSma20", volumeSma(volume, 20), one(ta.sma(volume, { timePeriod: 20 }))],
    ["cmf20", chaikinMoneyFlow(high, low, close, volume, 20), one(ta.cmf(hlcv, { timePeriod: 20 }))],
    ["rvol20", relativeVolume(volume, 20), one(ta.rvol({ volume }, { timePeriod: 20 }))],
  );
  // TA-Lib's BETA is the second series against the first; the reference generator checks agreement from bar 61
  out.push(["beta60", beta(close, b.bench, 60), one(ta.beta(b.bench, close, { timePeriod: 60 })), 61]);
  return out;
}

const runSeed = Number(process.env.FUZZ_SEED ?? Date.now() % 2_147_483_647);
const fixed = [1, 7, 42, 2024, 20261208, 987654321];
const fresh = Array.from({ length: 6 }, (_, k) => (runSeed + k * 7919) % 2_147_483_647);

describe.each([...fixed.map((s) => [`fixed seed ${s}`, s] as const), ...fresh.map((s) => [`run seed ${s} (FUZZ_SEED=${runSeed})`, s] as const)])(
  "agrees with TA-Lib on a random series, %s",
  (_name, seed) => {
    const bars = randomBars(seed);
    it.each(comparisons(bars).map(([key, ours, theirs, from]) => [key, ours, theirs, from ?? 0] as const))("%s", (_key, ours, theirs, from) => {
      expect(mismatches(ours, theirs, from).slice(0, 5)).toEqual([]);
    });
    it("supertrend differs only in its first direction: down here, up in TA-Lib", () => {
      const { direction } = supertrend(bars.high, bars.low, bars.close, 10, 3);
      const t = ta.supertrend(bars, { timePeriod: 10, multiplier: 3 });
      const theirs = aligned(bars.close.length, t.begIdx, t.outTrend);
      const before = direction.slice(0, firstAgreement(direction, theirs)).map((d, i) => [d, theirs[i]]);
      expect(before.filter(([d, x]) => d != null || x != null).every(([d, x]) => d === -1 && x === 1)).toBe(true);
    });
  },
);

describe("the random series", () => {
  it("cover short and long histories, crashes, gaps and days without trades", () => {
    const all = fixed.map(randomBars);
    expect(Math.min(...all.map((b) => b.close.length))).toBeLessThan(200);
    expect(Math.max(...all.map((b) => b.close.length))).toBeGreaterThanOrEqual(200);
    expect(all.some((b) => b.volume.includes(0))).toBe(true);
    for (const b of all) {
      b.close.forEach((c, i) => {
        expect(b.high[i]!).toBeGreaterThan(b.low[i]!); // no flat bars
        expect(c).toBeLessThanOrEqual(b.high[i]!);
        expect(c).toBeGreaterThanOrEqual(b.low[i]!);
      });
    }
  });

  it("give every comparison values to compare, not just warm-up", () => {
    const defined = new Map<string, number>();
    for (const seed of fixed) {
      for (const [key, , theirs, from] of comparisons(randomBars(seed))) {
        defined.set(key, (defined.get(key) ?? 0) + theirs.slice(from ?? 0).filter((x) => x != null).length);
      }
    }
    expect(defined.size).toBe(47);
    expect([...defined].filter(([, count]) => count === 0)).toEqual([]);
  });
});
