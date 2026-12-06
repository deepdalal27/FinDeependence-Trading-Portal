import { alignByDate } from "./align.js";
import { adx, ichimoku, macd, supertrend, type DirectionalResult, type IchimokuResult, type MacdResult, type SupertrendResult } from "./trend.js";
import { cci, relativeStrength, roc, rsi, stochastic, stochRsi, williamsR, type RelativeStrengthResult, type StochasticResult } from "./momentum.js";
import { ema, nulls, sma, type Series } from "./series.js";
import { atr, beta, bollinger, drawdown, historicalVolatility, keltner, type Bands } from "./volatility.js";
import {
  accumulationDistribution, chaikinMoneyFlow, deliveryPercent, moneyFlowIndex, obv, priceVolumeDivergence, relativeVolume,
  rollingVwap, volumeSma,
} from "./volume.js";

/** One daily bar as stored (unadjusted or adjusted: the caller decides, and must not mix the two). */
export interface PriceBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  tradedValue?: number | null;
  deliveryQty?: number | null;
}

export interface IndicatorSet {
  dates: string[];
  sma: { 10: Series; 20: Series; 50: Series; 100: Series; 200: Series };
  ema: { 9: Series; 12: Series; 20: Series; 21: Series; 26: Series; 50: Series };
  macd: MacdResult;
  directional: DirectionalResult;
  supertrend: SupertrendResult;
  ichimoku: IchimokuResult;
  rsi14: Series;
  stochastic: StochasticResult;
  stochRsi: StochasticResult;
  roc: { 10: Series; 21: Series; 63: Series };
  cci20: Series;
  williamsR14: Series;
  atr14: Series;
  historicalVolatility20: Series;
  bollinger: Bands;
  keltner: Bands;
  drawdown: Series;
  volumeSma20: Series;
  relativeVolume20: Series;
  obv: Series;
  accumulationDistribution: Series;
  chaikinMoneyFlow20: Series;
  moneyFlowIndex14: Series;
  vwap20: Series;
  deliveryPercent: Series;
  priceVolumeDivergence20: Series;
  /** Present when a benchmark was given; values sit on the asset's dates, null where the benchmark has no bar. */
  benchmark?: { beta252: Series; relativeStrength: RelativeStrengthResult };
}

/**
 * Every Phase 3 indicator with its standard parameters, for one instrument's daily bars (sorted by date,
 * one series: do not mix EQ and BE, or adjusted and unadjusted prices). Pure and deterministic.
 */
export function computeIndicators(bars: readonly PriceBar[], opts: { benchmark?: ReadonlyArray<{ date: string; close: number }> } = {}): IndicatorSet {
  for (let i = 1; i < bars.length; i++) {
    if (!(bars[i]!.date > bars[i - 1]!.date)) throw new RangeError(`bars must be sorted by date without duplicates (at ${bars[i]!.date})`);
  }
  const col = <K extends keyof PriceBar>(k: K) => bars.map((b) => (b[k] ?? null) as number | null);
  const [h, l, c, v] = [col("high"), col("low"), col("close"), col("volume")];
  const out: IndicatorSet = {
    dates: bars.map((b) => b.date),
    sma: { 10: sma(c, 10), 20: sma(c, 20), 50: sma(c, 50), 100: sma(c, 100), 200: sma(c, 200) },
    ema: { 9: ema(c, 9), 12: ema(c, 12), 20: ema(c, 20), 21: ema(c, 21), 26: ema(c, 26), 50: ema(c, 50) },
    macd: macd(c),
    directional: adx(h, l, c, 14),
    supertrend: supertrend(h, l, c, 10, 3),
    ichimoku: ichimoku(h, l),
    rsi14: rsi(c, 14),
    stochastic: stochastic(h, l, c),
    stochRsi: stochRsi(c),
    roc: { 10: roc(c, 10), 21: roc(c, 21), 63: roc(c, 63) },
    cci20: cci(h, l, c, 20),
    williamsR14: williamsR(h, l, c, 14),
    atr14: atr(h, l, c, 14),
    historicalVolatility20: historicalVolatility(c, 20),
    bollinger: bollinger(c, 20, 2),
    keltner: keltner(h, l, c, 20, 10, 2),
    drawdown: drawdown(c),
    volumeSma20: volumeSma(v, 20),
    relativeVolume20: relativeVolume(v, 20),
    obv: obv(c, v),
    accumulationDistribution: accumulationDistribution(h, l, c, v),
    chaikinMoneyFlow20: chaikinMoneyFlow(h, l, c, v, 20),
    moneyFlowIndex14: moneyFlowIndex(h, l, c, v, 14),
    vwap20: rollingVwap(col("tradedValue"), v, 20),
    deliveryPercent: deliveryPercent(col("deliveryQty"), v),
    priceVolumeDivergence20: priceVolumeDivergence(c, v, 20),
  };
  if (opts.benchmark) {
    const pairs = alignByDate(bars, opts.benchmark);
    const a = pairs.map(([x]) => x.close);
    const b = pairs.map(([, y]) => y.close);
    const index = new Map(bars.map((x, i) => [x.date, i]));
    const scatter = (s: Series): Series => {
      const full = nulls(bars.length);
      pairs.forEach(([x], j) => (full[index.get(x.date)!] = s[j] ?? null));
      return full;
    };
    const rs = relativeStrength(a, b);
    out.benchmark = {
      beta252: scatter(beta(a, b, 252)),
      relativeStrength: { ratio: scatter(rs.ratio), roc: scatter(rs.roc), mansfield: scatter(rs.mansfield) },
    };
  }
  return out;
}
