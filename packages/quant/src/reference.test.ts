import { describe, expect, it } from "vitest";
import { loadPolycab, loadReference } from "./__fixtures__/load.js";
import { cci, relativeStrength, roc, rsi, stochastic, stochRsi, williamsR } from "./momentum.js";
import { ema, rollingStdev, sma, type Input, type Series } from "./series.js";
import { adx, ichimoku, macd, supertrend } from "./trend.js";
import { atr, beta, bollinger, drawdown, historicalVolatility, keltner, rollingMaxDrawdown, trueRange } from "./volatility.js";
import {
  accumulationDistribution, chaikinMoneyFlow, moneyFlowIndex, obv, priceVolumeDivergence, relativeVolume, rollingVwap, volumeSma,
} from "./volume.js";

interface Cols { high: Input; low: Input; close: Input; volume: Input; tradedValue?: Input; bench?: Input }

/** Our value for every key the reference generator writes, with the same parameters. */
function ours({ high: h, low: l, close: c, volume: v, tradedValue, bench }: Cols): Record<string, Series> {
  const m = macd(c, 12, 26, 9);
  const st = stochastic(h, l, c, 14, 3, 3);
  const sr = stochRsi(c, 14, 14, 3, 3);
  const d = adx(h, l, c, 14);
  const bb = bollinger(c, 20, 2);
  const kc = keltner(h, l, c, 20, 10, 2);
  const sup = supertrend(h, l, c, 10, 3);
  const ich = ichimoku(h, l, 9, 26, 52, 26);
  const out: Record<string, Series> = {
    sma10: sma(c, 10), sma20: sma(c, 20), sma50: sma(c, 50), sma100: sma(c, 100), sma200: sma(c, 200),
    ema9: ema(c, 9), ema12: ema(c, 12), ema20: ema(c, 20), ema21: ema(c, 21), ema26: ema(c, 26), ema50: ema(c, 50),
    macd: m.macd, macdSignal: m.signal, macdHist: m.histogram,
    rsi14: rsi(c, 14), stochK: st.k, stochD: st.d, stochRsiK: sr.k, stochRsiD: sr.d,
    roc10: roc(c, 10), cci20: cci(h, l, c, 20), willr14: williamsR(h, l, c, 14),
    atr14: atr(h, l, c, 14), trange: trueRange(h, l, c), adx14: d.adx, plusDi14: d.plusDi, minusDi14: d.minusDi,
    bbUpper: bb.upper, bbMiddle: bb.middle, bbLower: bb.lower, stddev20: rollingStdev(c, 20),
    obv: obv(c, v), ad: accumulationDistribution(h, l, c, v), mfi14: moneyFlowIndex(h, l, c, v, 14),
    volSma20: volumeSma(v, 20), cmf20: chaikinMoneyFlow(h, l, c, v, 20),
    supertrend: sup.line, supertrendDir: sup.direction,
    ichimoku_tenkan: ich.tenkan, ichimoku_kijun: ich.kijun, ichimoku_spanA: ich.spanA, ichimoku_spanB: ich.spanB,
    ichimoku_spanAAhead: ich.spanAAhead, ichimoku_spanBAhead: ich.spanBAhead,
    kcMiddle: kc.middle, kcUpper: kc.upper, kcLower: kc.lower,
    rvol20: relativeVolume(v, 20), hv20: historicalVolatility(c, 20), drawdown: drawdown(c),
    maxDrawdown60: rollingMaxDrawdown(c, 60), pvDivergence20: priceVolumeDivergence(c, v, 20),
  };
  if (tradedValue) out.vwap20 = rollingVwap(tradedValue, v, 20);
  if (bench) {
    out.beta60 = beta(c, bench, 60);
    const rs = relativeStrength(c, bench, 63, 250);
    Object.assign(out, { rs_ratio: rs.ratio, rs_roc: rs.roc, rs_mansfield: rs.mansfield });
  }
  return out;
}

/** Differences beyond `tol` relative to max(1, |a|, |b|), and null-vs-number disagreements. */
function mismatches(actual: Series, expected: Series, tol: number) {
  const bad: string[] = [];
  if (actual.length !== expected.length) return [`length ${actual.length} vs ${expected.length}`];
  for (let i = 0; i < expected.length; i++) {
    const [a, e] = [actual[i] ?? null, expected[i] ?? null];
    if (a === null || e === null) {
      if (a !== e) bad.push(`[${i}] ours ${a} vs ref ${e}`);
    } else if (Math.abs(a - e) > tol * Math.max(1, Math.abs(a), Math.abs(e))) bad.push(`[${i}] ours ${a} vs ref ${e}`);
  }
  return bad;
}

const ref = loadReference();
const poly = loadPolycab();
const cases: Array<[string, Cols, Record<string, Series>]> = [
  ["POLYCAB (real NSE daily bars)", { high: poly.map((r) => r.high), low: poly.map((r) => r.low), close: poly.map((r) => r.close), volume: poly.map((r) => r.volume) }, ref.expected.polycab],
  ["synthetic 400 sessions (opening gaps, crash, zero-volume days, benchmark)", ref.synthetic, ref.expected.synthetic],
];

describe.each(cases)("matches the independent reference: %s", (_name, cols, expected) => {
  const computed = ours(cols);
  it("covers every reference indicator", () => {
    expect(Object.keys(computed).sort()).toEqual(Object.keys(expected).sort());
  });
  it.each(Object.keys(expected))("%s", (key) => {
    expect(mismatches(computed[key]!, expected[key]!, 1e-9).slice(0, 5)).toEqual([]);
  });
});

describe("generator provenance", () => {
  it("records the reference library versions", () => {
    expect(ref.meta.talib).toMatch(/^\d+\.\d+/);
  });
});
