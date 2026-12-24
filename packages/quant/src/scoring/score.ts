/**
 * Composite stock score (Phase 4b): eight transparent components, each a set of stated rules worth 0 to 1, combined
 * with per-horizon weights into a score out of 100, next to a separate risk score and hard filters that a high
 * score can never override.
 *
 * Two steps, so a whole market can be scored from one pass over its bars:
 *  1. `stockFeatures` — from one stock's own split/bonus-adjusted bars and the benchmark: trend, momentum, volume,
 *     price action, the raw returns used for relative strength, and risk measures. Uses only bars up to the last
 *     one given (pass bars cut at a date for a point-in-time score).
 *  2. `scoreStocks` — adds what needs the whole universe or the market: relative strength (including the stock's
 *     6-month return percentile among all stocks scored), market and sector regime, fundamentals when supplied,
 *     hard filters, and the composite per horizon.
 *
 * Every weight and threshold here is a starting hypothesis (the project's initial weights for the positional
 * horizon), to be validated out of sample in Phase 6. Scores are decision support, not recommendations.
 */
import { alignByDate } from "../align.js";
import { computeIndicators, type PriceBar } from "../engine.js";
import type { FundamentalReport } from "../fundamentals/report.js";
import { detectPatterns } from "../patterns.js";
import { breakoutState, findBreakouts, findPivots, marketStructure, supportResistance } from "../priceaction.js";
import type { RegimeReport, RuleResult } from "../regime/market.js";
import type { SectorStrength } from "../regime/sectors.js";
import { isNum, sma } from "../series.js";

export type ComponentKey = "trend" | "momentum" | "volume" | "priceAction" | "relativeStrength" | "fundamentalQuality" | "valuation" | "regime";
export const COMPONENT_LABELS: Record<ComponentKey, string> = {
  trend: "Technical trend", momentum: "Momentum", volume: "Volume", priceAction: "Price action", relativeStrength: "Relative strength",
  fundamentalQuality: "Fundamental quality", valuation: "Valuation", regime: "Market and sector regime",
};

export interface Component {
  key: ComponentKey;
  /** 0–100, or null when too few of its rules could be computed (see `note`). */
  score: number | null;
  rules: RuleResult[];
  note: string | null;
}

export type Horizon = "SWING" | "POSITIONAL" | "INVESTMENT";
export const HORIZON_LABELS: Record<Horizon, string> = { SWING: "Swing (2–15 sessions)", POSITIONAL: "Positional (2–12 weeks)", INVESTMENT: "Investment (6–24 months)" };

export interface HorizonProfile {
  /** Percent weights; components left out have weight 0. */
  weights: Record<ComponentKey, number>;
  /** Components without which the horizon is INSUFFICIENT_DATA. */
  required: ComponentKey[];
  /** Sessions of history needed. */
  minSessions: number;
}

export const DEFAULT_SCORING_CONFIG = {
  profiles: {
    SWING: {
      weights: { trend: 15, momentum: 20, volume: 20, priceAction: 20, relativeStrength: 10, fundamentalQuality: 0, valuation: 0, regime: 15 },
      required: ["trend", "momentum", "volume"],
      minSessions: 60,
    },
    // The project's initial weights.
    POSITIONAL: {
      weights: { trend: 15, momentum: 15, volume: 15, priceAction: 10, relativeStrength: 10, fundamentalQuality: 15, valuation: 10, regime: 10 },
      required: ["trend", "momentum"],
      minSessions: 200,
    },
    INVESTMENT: {
      weights: { trend: 10, momentum: 5, volume: 5, priceAction: 0, relativeStrength: 10, fundamentalQuality: 35, valuation: 25, regime: 10 },
      required: ["fundamentalQuality", "valuation"],
      minSessions: 250,
    },
  } as Record<Horizon, HorizonProfile>,
  /** Share of a horizon's weight that must be available for a composite. */
  minCoverage: 0.7,
  /** Share of a component's rules that must be computable for its score. */
  minRuleShare: 0.6,
  /** Hard filters. */
  minMedianTradedValueCr: 1,
  maxHv20Pct: 80,
  maxAtrPct: 7,
  tradeForTradeSeries: ["BE", "BZ"],
  /** Risk score bands (higher = riskier), each mapped to 0, ⅓, ⅔, 1 risk points. */
  riskBands: {
    hv20Pct: [25, 40, 60],
    atrPct: [2, 3.5, 5],
    maxDrawdown1yPct: [15, 30, 50],
    gapSessionsPct: [2, 5, 10],
    beta: [0.8, 1.2, 1.6],
    /** Median daily traded value in ₹ crore: lower is riskier (bands from the safe end). */
    tradedValueCr: [25, 5, 1],
  },
  gapPct: 3,
};
export type ScoringConfig = typeof DEFAULT_SCORING_CONFIG;

const fmt = (x: number, d = 2) => x.toFixed(d);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const bool = (x: boolean | null) => (x == null ? null : x ? 1 : 0);
const rule = (key: string, label: string, value: number | null, points: number | null, detail: string): RuleResult => ({ key, label, value, points, detail });

function component(key: ComponentKey, rules: RuleResult[], minRuleShare: number, note: string | null = null): Component {
  const avail = rules.filter((r) => r.points != null);
  const need = Math.max(1, Math.ceil(rules.length * minRuleShare));
  if (avail.length < need) {
    return { key, score: null, rules, note: note ?? `only ${avail.length} of ${rules.length} rules computable (needs ${need})` };
  }
  return { key, score: (100 * avail.reduce((a, r) => a + r.points!, 0)) / avail.length, rules, note };
}

// ------------------------------------------------------------------ step 1: one stock

export interface FeatureInput {
  symbol: string;
  /** Split- and bonus-adjusted daily bars, ascending; `tradedValue` in rupees when known. */
  bars: readonly PriceBar[];
  /** The stock's series on its last bar (EQ, or BE/BZ for trade for trade). */
  series?: string | null;
  benchmark: ReadonlyArray<{ date: string; close: number }>;
  config?: Partial<ScoringConfig>;
}

export interface RiskMetrics {
  hv20Pct: number | null;
  atrPct: number | null;
  /** Largest fall from a peak within the last 252 sessions, percent (positive number). */
  maxDrawdown1yPct: number | null;
  /** Share of the last 252 sessions that opened at least 3% away from the previous close. */
  gapSessionsPct: number | null;
  beta: number | null;
  /** Median daily traded value of the last 20 sessions, ₹ crore. */
  medianTradedValueCr: number | null;
}

/** Price levels the signal engine (Phase 5) sets entries, stops and targets from. Prices adjusted, as the bars. */
export interface PriceLevels {
  /** ATR(14) on the last bar. */
  atr: number | null;
  /** Clustered swing levels (at least two touches in a year) below the close, nearest first. */
  supports: Array<{ price: number; touches: number }>;
  /** The same above the close, nearest first. */
  resistances: Array<{ price: number; touches: number }>;
  /** Most recent confirmed swing low and swing high (5 bars either side). */
  swingLow: number | null;
  swingHigh: number | null;
  sma20: number | null;
  sma50: number | null;
  sma200: number | null;
  high52: number | null;
  low52: number | null;
  /** Largest opening gap down from the previous close in the last year, percent (zero or negative). */
  worstGapDownPct: number | null;
}

export interface StockFeatures {
  symbol: string;
  date: string | null;
  close: number | null;
  sessions: number;
  series: string | null;
  components: Pick<Record<ComponentKey, Component>, "trend" | "momentum" | "volume" | "priceAction">;
  /** Percent returns over 63, 126 and 252 sessions, and the same minus the benchmark's (percentage points). */
  returns: { r3m: number | null; r6m: number | null; r12m: number | null; rel3m: number | null; rel6m: number | null; mansfield: number | null };
  risk: RiskMetrics;
  levels: PriceLevels;
}

const NO_LEVELS: PriceLevels = {
  atr: null, supports: [], resistances: [], swingLow: null, swingHigh: null, sma20: null, sma50: null, sma200: null, high52: null, low52: null, worstGapDownPct: null,
};

const at = <T>(s: ReadonlyArray<T | null>, i: number): T | null => (i >= 0 && i < s.length ? (s[i] ?? null) : null);

export function stockFeatures(input: FeatureInput): StockFeatures {
  const cfg = { ...DEFAULT_SCORING_CONFIG, ...input.config };
  const bars = input.bars;
  const n = bars.length;
  const i = n - 1;
  const empty: StockFeatures = {
    symbol: input.symbol, date: bars.at(-1)?.date ?? null, close: bars.at(-1)?.close ?? null, sessions: n, series: input.series ?? null,
    components: {
      trend: component("trend", [], cfg.minRuleShare, "no bars"), momentum: component("momentum", [], cfg.minRuleShare, "no bars"),
      volume: component("volume", [], cfg.minRuleShare, "no bars"), priceAction: component("priceAction", [], cfg.minRuleShare, "no bars"),
    },
    returns: { r3m: null, r6m: null, r12m: null, rel3m: null, rel6m: null, mansfield: null },
    risk: { hv20Pct: null, atrPct: null, maxDrawdown1yPct: null, gapSessionsPct: null, beta: null, medianTradedValueCr: null },
    levels: NO_LEVELS,
  };
  if (n < 2) return empty;
  const ind = computeIndicators(bars, { benchmark: input.benchmark });
  const close = bars[i]!.close;

  // ---- trend ----
  const s20 = at(ind.sma[20], i), s50 = at(ind.sma[50], i), s200 = at(ind.sma[200], i), s200Before = at(ind.sma[200], i - 20);
  const e9 = at(ind.ema[9], i), e21 = at(ind.ema[21], i);
  const ax = at(ind.directional.adx, i), pdi = at(ind.directional.plusDi, i), mdi = at(ind.directional.minusDi, i);
  const stDir = at(ind.supertrend.direction, i);
  const m = at(ind.macd.macd, i), sig = at(ind.macd.signal, i), hist = at(ind.macd.histogram, i), histBefore = at(ind.macd.histogram, i - 3);
  const spanA = at(ind.ichimoku.spanA, i), spanB = at(ind.ichimoku.spanB, i);
  const above = (avg: number | null, name: string, key: string) =>
    rule(key, `Close above its ${name}`, isNum(avg) ? (close / avg - 1) * 100 : null, bool(isNum(avg) ? close > avg : null), isNum(avg) ? `${fmt(close)} vs ${fmt(avg)}` : `needs the ${name}`);
  const trend = component("trend", [
    above(s20, "20-session average", "aboveSma20"),
    above(s50, "50-session average", "aboveSma50"),
    above(s200, "200-session average", "aboveSma200"),
    rule("sma50AboveSma200", "50-session average above the 200-session average", isNum(s50) && isNum(s200) ? (s50 / s200 - 1) * 100 : null,
      bool(isNum(s50) && isNum(s200) ? s50 > s200 : null), isNum(s50) && isNum(s200) ? `${fmt(s50)} vs ${fmt(s200)}` : "needs 200 sessions"),
    rule("sma200Rising", "200-session average higher than 20 sessions ago", isNum(s200) && isNum(s200Before) ? (s200 / s200Before - 1) * 100 : null,
      bool(isNum(s200) && isNum(s200Before) ? s200 > s200Before : null), isNum(s200) && isNum(s200Before) ? `${fmt(s200)} vs ${fmt(s200Before)}` : "needs 220 sessions"),
    rule("emaStack", "9-session EMA above the 21-session EMA", isNum(e9) && isNum(e21) ? (e9 / e21 - 1) * 100 : null,
      bool(isNum(e9) && isNum(e21) ? e9 > e21 : null), isNum(e9) && isNum(e21) ? `${fmt(e9)} vs ${fmt(e21)}` : "needs 21 sessions"),
    rule("adxDirection", "ADX(14) trend direction (below 20: no trend, half a point)", ax,
      isNum(ax) && isNum(pdi) && isNum(mdi) ? (ax < 20 ? 0.5 : pdi > mdi ? 1 : 0) : null,
      isNum(ax) && isNum(pdi) && isNum(mdi) ? `ADX ${fmt(ax, 1)}, +DI ${fmt(pdi, 1)}, −DI ${fmt(mdi, 1)}` : "needs 28 sessions"),
    rule("supertrend", "Supertrend(10, 3) pointing up", stDir, isNum(stDir) ? (stDir > 0 ? 1 : 0) : null, isNum(stDir) ? (stDir > 0 ? "up-trend" : "down-trend") : "needs 11 sessions"),
    rule("macdAboveSignal", "MACD(12, 26, 9) above its signal line", isNum(m) && isNum(sig) ? m - sig : null, bool(isNum(m) && isNum(sig) ? m > sig : null),
      isNum(m) && isNum(sig) ? `MACD ${fmt(m)} vs signal ${fmt(sig)}` : "needs 34 sessions"),
    rule("ichimokuCloud", "Close relative to the Ichimoku cloud (inside: half a point)", null,
      isNum(spanA) && isNum(spanB) ? (close > Math.max(spanA, spanB) ? 1 : close < Math.min(spanA, spanB) ? 0 : 0.5) : null,
      isNum(spanA) && isNum(spanB) ? `cloud ${fmt(Math.min(spanA, spanB))}–${fmt(Math.max(spanA, spanB))}` : "needs 78 sessions"),
  ], cfg.minRuleShare);

  // ---- momentum ----
  const rsi = at(ind.rsi14, i), r21 = at(ind.roc[21], i), r63 = at(ind.roc[63], i);
  const k = at(ind.stochastic.k, i), d = at(ind.stochastic.d, i);
  const momentum = component("momentum", [
    rule("rsiLevel", "RSI(14): 30 or below scores 0, 70 or above scores 1, linear between", rsi, isNum(rsi) ? clamp01((rsi - 30) / 40) : null, isNum(rsi) ? `RSI ${fmt(rsi, 1)}` : "needs 15 sessions"),
    rule("roc21", "Return over 21 sessions above zero", r21, bool(isNum(r21) ? r21 > 0 : null), isNum(r21) ? `${fmt(r21)}%` : "needs 22 sessions"),
    rule("roc63", "Return over 63 sessions above zero", r63, bool(isNum(r63) ? r63 > 0 : null), isNum(r63) ? `${fmt(r63)}%` : "needs 64 sessions"),
    rule("macdHistogram", "MACD histogram above zero", hist, bool(isNum(hist) ? hist > 0 : null), isNum(hist) ? fmt(hist, 3) : "needs 34 sessions"),
    rule("macdHistogramRising", "MACD histogram higher than 3 sessions ago", isNum(hist) && isNum(histBefore) ? hist - histBefore : null,
      bool(isNum(hist) && isNum(histBefore) ? hist > histBefore : null), isNum(hist) && isNum(histBefore) ? `${fmt(hist, 3)} vs ${fmt(histBefore, 3)}` : "needs 37 sessions"),
    rule("stochasticCross", "Stochastic(14, 3, 3) %K above %D", isNum(k) && isNum(d) ? k - d : null, bool(isNum(k) && isNum(d) ? k > d : null),
      isNum(k) && isNum(d) ? `%K ${fmt(k, 1)}, %D ${fmt(d, 1)}` : "needs 18 sessions"),
  ], cfg.minRuleShare);

  // ---- volume ----
  const rv = at(ind.relativeVolume20, i);
  const obvNow = at(ind.obv, i), obvAvg = at(sma(ind.obv, 20), i);
  const cmf = at(ind.chaikinMoneyFlow20, i), mfi = at(ind.moneyFlowIndex14, i);
  let upVol = 0, downVol = 0, counted = 0;
  for (let j = Math.max(1, n - 20); j < n; j++) {
    const ch = bars[j]!.close - bars[j - 1]!.close;
    if (ch > 0) upVol += bars[j]!.volume;
    else if (ch < 0) downVol += bars[j]!.volume;
    counted++;
  }
  const udRatio = counted >= 20 && downVol > 0 ? upVol / downVol : counted >= 20 && upVol > 0 ? Infinity : null;
  const div = ind.priceVolumeDivergence20.slice(Math.max(0, n - 5)).filter(isNum);
  const lastMove = bars[i]!.close - bars[i - 1]!.close;
  const volume = component("volume", [
    rule("upDownVolume", "Volume on up days ÷ volume on down days, 20 sessions (≥ 1.2: 1, 0.8–1.2: half, below: 0)", udRatio === Infinity ? null : udRatio,
      udRatio == null ? null : udRatio >= 1.2 ? 1 : udRatio >= 0.8 ? 0.5 : 0, udRatio == null ? "needs 21 sessions with trading" : udRatio === Infinity ? "no down days" : `${fmt(udRatio)}×`),
    rule("obvTrend", "On-balance volume above its 20-session average", isNum(obvNow) && isNum(obvAvg) ? obvNow - obvAvg : null,
      bool(isNum(obvNow) && isNum(obvAvg) ? obvNow > obvAvg : null), isNum(obvNow) && isNum(obvAvg) ? "accumulation" + (obvNow > obvAvg ? "" : " not") + " confirmed" : "needs 20 sessions"),
    rule("cmf", "Chaikin money flow (20): above 0.05 scores 1, below −0.05 scores 0, half between", cmf,
      isNum(cmf) ? (cmf > 0.05 ? 1 : cmf < -0.05 ? 0 : 0.5) : null, isNum(cmf) ? fmt(cmf, 3) : "needs 20 sessions"),
    rule("mfi", "Money flow index (14): 20 or below scores 0, 80 or above scores 1, linear between", mfi, isNum(mfi) ? clamp01((mfi - 20) / 60) : null, isNum(mfi) ? fmt(mfi, 1) : "needs 15 sessions"),
    rule("volumeOnMove", "Volume on the last session: 1.5× average on a rise scores 1, on a fall 0, otherwise half", rv,
      isNum(rv) ? (rv >= 1.5 ? (lastMove > 0 ? 1 : lastMove < 0 ? 0 : 0.5) : 0.5) : null, isNum(rv) ? `${fmt(rv)}× average volume, close ${lastMove > 0 ? "up" : lastMove < 0 ? "down" : "unchanged"}` : "needs 21 sessions"),
    rule("priceVolumeDivergence", "Price and on-balance volume agree over the last 5 sessions (bearish divergence: 0, bullish: 1)",
      div.length ? div.at(-1)! : null, div.length ? (div.includes(-1) ? 0 : div.includes(1) ? 1 : 0.5) : null,
      div.length ? (div.includes(-1) ? "a new high not confirmed by volume" : div.includes(1) ? "a new low not confirmed by volume" : "no divergence") : "needs 20 sessions"),
    rule("delivery", "Delivery percentage", null, null, "not assessed: NSE's feed does not publish delivery quantities"),
  ], cfg.minRuleShare);

  // ---- price action ----
  const structure = marketStructure(bars).at(-1)?.trend ?? null;
  const breaks = findBreakouts(bars).filter((b) => b.index >= n - 10);
  const lastBreak = breaks.at(-1) ?? null;
  const breakState = lastBreak ? breakoutState(bars, lastBreak, i) : null;
  const window = bars.slice(Math.max(0, n - 252));
  const hi52 = n >= 250 ? Math.max(...window.map((b) => b.high)) : null;
  const lo52 = n >= 250 ? Math.min(...window.map((b) => b.low)) : null;
  const pos = isNum(hi52) && isNum(lo52) && hi52 > lo52 ? (close - lo52) / (hi52 - lo52) : null;
  const patterns = n >= 60 ? detectPatterns(bars).filter((p) => p.status === "confirmed" && p.bias !== "neutral" && p.knownIndex >= n - 10) : [];
  const pattern = patterns.sort((a, b) => a.knownIndex - b.knownIndex).at(-1) ?? null;
  const priceAction = component("priceAction", [
    rule("structure", "Swing structure: higher highs and higher lows 1, a range half, lower highs and lows 0", null,
      structure == null ? null : structure === "up" ? 1 : structure === "down" ? 0 : 0.5, structure == null ? "needs two swing highs and lows" : `${structure}`),
    rule("rangePosition", "Close within its 52-week range (0 at the low, 1 at the high)", pos, pos, isNum(pos) && isNum(hi52) && isNum(lo52) ? `${fmt(close)} in ${fmt(lo52)}–${fmt(hi52)}` : "needs a year of history"),
    rule("breakout", "Latest breakout or breakdown in the last 10 sessions (none: half a point)", lastBreak?.level ?? null,
      !lastBreak ? 0.5 : lastBreak.direction === "up" ? (breakState === "failed" ? 0.25 : lastBreak.volumeConfirmed ? 1 : 0.75) : breakState === "failed" ? 0.75 : lastBreak.volumeConfirmed ? 0 : 0.25,
      lastBreak ? `${lastBreak.direction === "up" ? "breakout above" : "breakdown below"} ${fmt(lastBreak.level)} (${lastBreak.against === "52w" ? "52-week" : "20-session"} level), ${breakState}${lastBreak.volumeConfirmed ? ", on volume" : ""}` : "none in the last 10 sessions"),
    rule("pattern", "Chart pattern confirmed in the last 10 sessions (bullish 1, bearish 0; none: not counted)", null,
      pattern ? (pattern.bias === "bullish" ? 1 : 0) : null, pattern ? `${pattern.name} (${pattern.bias})` : "none confirmed recently"),
  ], cfg.minRuleShare / 2); // the pattern rule is usually absent: two of four rules suffice

  // ---- returns and relative strength inputs ----
  const pairs = alignByDate(bars, input.benchmark);
  const ret = (len: number, which: 0 | 1) => {
    const p = pairs.length;
    if (p <= len) return null;
    const now = pairs[p - 1]![which].close;
    const then = pairs[p - 1 - len]![which].close;
    return then > 0 ? (now / then - 1) * 100 : null;
  };
  const lastAligned = pairs.at(-1)?.[0].date === bars[i]!.date;
  const r3m = lastAligned ? ret(63, 0) : null, r6m = lastAligned ? ret(126, 0) : null, r12m = lastAligned ? ret(252, 0) : null;
  const b3m = lastAligned ? ret(63, 1) : null, b6m = lastAligned ? ret(126, 1) : null;
  const returns = {
    r3m, r6m, r12m,
    rel3m: isNum(r3m) && isNum(b3m) ? r3m - b3m : null,
    rel6m: isNum(r6m) && isNum(b6m) ? r6m - b6m : null,
    mansfield: at(ind.benchmark?.relativeStrength.mansfield ?? [], i),
  };

  // ---- risk ----
  const last252 = bars.slice(Math.max(0, n - 252));
  let peak = -Infinity, maxDd = 0;
  for (const b of last252) {
    peak = Math.max(peak, b.close);
    maxDd = Math.max(maxDd, (1 - b.close / peak) * 100);
  }
  let gaps = 0;
  for (let j = Math.max(1, n - 252); j < n; j++) if (Math.abs(bars[j]!.open / bars[j - 1]!.close - 1) * 100 >= cfg.gapPct) gaps++;
  const gapBase = Math.min(252, n - 1);
  const tv = bars.slice(Math.max(0, n - 20)).map((b) => (isNum(b.tradedValue) ? b.tradedValue : b.close * b.volume)).sort((a, b) => a - b);
  const median = tv.length ? (tv.length % 2 ? tv[(tv.length - 1) / 2]! : (tv[tv.length / 2 - 1]! + tv[tv.length / 2]!) / 2) : null;
  const atrNow = at(ind.atr14, i);
  const risk: RiskMetrics = {
    hv20Pct: at(ind.historicalVolatility20, i),
    atrPct: isNum(atrNow) ? (atrNow / close) * 100 : null,
    maxDrawdown1yPct: n >= 200 ? maxDd : null,
    gapSessionsPct: n >= 60 ? (100 * gaps) / gapBase : null,
    beta: at(ind.benchmark?.beta252 ?? [], i),
    medianTradedValueCr: tv.length >= 20 && isNum(median) ? median / 1e7 : null,
  };

  // ---- price levels for entries, stops and targets ----
  const pivots = findPivots(bars);
  const lv = supportResistance(bars, i, { pivots, atr: ind.atr14 });
  const lastSwing = (type: "high" | "low") => {
    for (let k = pivots.length - 1; k >= 0; k--) {
      const p = pivots[k]!;
      if (p.type === type && p.confirmedIndex <= i) return p.price;
    }
    return null;
  };
  let worstGap: number | null = null;
  for (let j = Math.max(1, n - 252); j < n; j++) {
    const g = (bars[j]!.open / bars[j - 1]!.close - 1) * 100;
    worstGap = worstGap == null ? Math.min(0, g) : Math.min(worstGap, g);
  }
  const levels: PriceLevels = {
    atr: atrNow,
    supports: lv.filter((l) => l.kind === "support").map((l) => ({ price: l.price, touches: l.touches })),
    resistances: lv.filter((l) => l.kind === "resistance").reverse().map((l) => ({ price: l.price, touches: l.touches })),
    swingLow: lastSwing("low"),
    swingHigh: lastSwing("high"),
    sma20: s20, sma50: s50, sma200: s200,
    high52: hi52, low52: lo52,
    worstGapDownPct: n >= 60 ? worstGap : null,
  };

  return {
    symbol: input.symbol, date: bars[i]!.date, close, sessions: n, series: input.series ?? null,
    components: { trend, momentum, volume, priceAction }, returns, risk, levels,
  };
}

// ------------------------------------------------------------------ fundamentals (when supplied)

export interface FundamentalScores {
  quality: Component;
  valuation: Component;
  /** Titles of CRITICAL red flags (a hard filter). */
  criticalFlags: string[];
  asOf: string | null;
}

/** Quality and valuation components from a Phase 3c fundamental report. Thresholds are starting hypotheses. */
export function fundamentalScores(report: FundamentalReport, cfg: Pick<ScoringConfig, "minRuleShare"> = DEFAULT_SCORING_CONFIG): FundamentalScores {
  const v = (k: string) => report.metrics[k]?.value ?? null;
  const band = (key: string, label: string, x: number | null, good: number, ok: number, unit: string, higherIsBetter = true) =>
    rule(key, label, x, x == null ? null : higherIsBetter ? (x >= good ? 1 : x >= ok ? 0.5 : 0) : x <= good ? 1 : x <= ok ? 0.5 : 0,
      x == null ? (report.metrics[key]?.reason ?? "not available") : `${fmt(x)}${unit}`);
  const warn = report.redFlags.filter((f) => f.severity === "WARNING").length;
  const crit = report.redFlags.filter((f) => f.severity === "CRITICAL");
  const insufficient = report.status === "INSUFFICIENT_DATA" ? `fundamentals insufficient: ${report.insufficient.join("; ")}` : null;
  const quality = component("fundamentalQuality", insufficient ? [] : [
    band("roePct", "Return on equity (≥ 15%: 1, ≥ 10%: half)", v("roePct"), 15, 10, "%"),
    band("rocePct", "Return on capital employed (≥ 15%: 1, ≥ 10%: half)", v("rocePct"), 15, 10, "%"),
    band("revenueCagr3y", "Revenue growth, 3-year CAGR (≥ 10%: 1, ≥ 5%: half)", v("revenueCagr3y"), 10, 5, "%"),
    band("patCagr3y", "Profit growth, 3-year CAGR (≥ 10%: 1, ≥ 0%: half)", v("patCagr3y"), 10, 0, "%"),
    band("debtToEquity", "Debt to equity (≤ 0.5: 1, ≤ 1: half)", v("debtToEquity"), 0.5, 1, "×", false),
    band("interestCoverage", "Interest coverage (≥ 5×: 1, ≥ 2×: half)", v("interestCoverage"), 5, 2, "×"),
    band("cfoToPat3yPct", "Operating cash flow ÷ profit, 3 years (≥ 80%: 1, ≥ 50%: half)", v("cfoToPat3yPct"), 80, 50, "%"),
    rule("redFlags", "Red flags (none: 1, warnings only: half, critical: 0)", crit.length + warn, crit.length ? 0 : warn ? 0.5 : 1,
      crit.length ? `critical: ${crit.map((f) => f.title).join("; ")}` : warn ? `${warn} warning(s)` : "none found"),
  ], cfg.minRuleShare, insufficient);
  const valuation = component("valuation", insufficient ? [] : [
    band("peOwnHistoryPercentile", "P/E against its own history (percentile ≤ 30: 1, ≤ 70: half)", v("peOwnHistoryPercentile"), 30, 70, "th percentile", false),
    band("peg", "PEG ratio (≤ 1: 1, ≤ 2: half)", isNum(v("peg")) && v("peg")! > 0 ? v("peg") : null, 1, 2, "", false),
    band("fcfYieldPct", "Free cash flow yield (≥ 4%: 1, ≥ 2%: half)", v("fcfYieldPct"), 4, 2, "%"),
    band("earningsYieldPct", "Earnings yield (≥ 6%: 1, ≥ 3%: half)", v("earningsYieldPct"), 6, 3, "%"),
  ], 0.5, insufficient);
  return { quality, valuation, criticalFlags: crit.map((f) => f.title), asOf: report.asOf };
}

// ------------------------------------------------------------------ step 2: the universe

export type FilterStatus = "PASS" | "FAIL" | "NOT_ASSESSED";
export interface HardFilter {
  code: "LIQUIDITY" | "EXTREME_VOLATILITY" | "STALE_DATA" | "TRADE_FOR_TRADE" | "CRITICAL_RED_FLAG" | "ADVERSE_EVENTS";
  label: string;
  status: FilterStatus;
  detail: string;
  /** Something found that is not enough to block, but keeps a call from being a strong buy. */
  caution?: string;
}

/**
 * Headlines naming each company over the last days, from the stored news (GDELT). Only what the headlines say: the
 * company's own exchange filings are not read.
 */
export interface NewsEvents {
  /** The first day covered. */
  since: string;
  days: number;
  /** Companies whose name can be looked for: for any other, no headline proves nothing. */
  covered: ReadonlySet<string>;
  bySymbol: ReadonlyMap<string, { headlines: number; adverse: ReadonlyArray<{ tag: string; domain: string; outlet: string }> }>;
}

/** Outlets that must report a seriously adverse event before it blocks every call; one alone is a caution. */
export const ADVERSE_OUTLETS_TO_BLOCK = 2;

const ADVERSE_WORDS: Record<string, string> = {
  FRAUD: "fraud or accounting irregularities", INSOLVENCY: "insolvency proceedings", DEFAULT: "a default on debt", AUDITOR: "its auditor leaving or refusing to sign",
  REGULATOR: "a SEBI bar", RAID: "a search or arrest by an enforcement agency", SUSPENSION: "trading being suspended",
};

/** The adverse-news filter of one stock. */
export function adverseEventsFilter(symbol: string, news: NewsEvents | null | undefined): HardFilter {
  const base = { code: "ADVERSE_EVENTS" as const, label: "No seriously adverse news reported" };
  if (!news) return { ...base, status: "NOT_ASSESSED", detail: "no recent news load: events are not checked" };
  if (!news.covered.has(symbol)) return { ...base, status: "NOT_ASSESSED", detail: "the company's name is not known here, so headlines cannot be matched to it" };
  const own = news.bySymbol.get(symbol);
  const window = `the last ${news.days} days`;
  // The event most outlets report, so two unrelated single reports do not add up to a block.
  const byTag = new Map<string, Map<string, string>>();
  for (const a of own?.adverse ?? []) byTag.set(a.tag, (byTag.get(a.tag) ?? new Map<string, string>()).set(a.domain, a.outlet));
  const worst = [...byTag].sort((a, b) => b[1].size - a[1].size)[0];
  if (!worst) {
    return {
      ...base, status: "PASS",
      detail: own?.headlines ? `none among ${own.headlines} headline${own.headlines === 1 ? "" : "s"} in ${window}; exchange filings are not read` : `no headline named the company in ${window}; exchange filings are not read`,
    };
  }
  const outlets = [...worst[1].values()];
  const what = ADVERSE_WORDS[worst[0]] ?? "an adverse event";
  const said = `${outlets.slice(0, 3).join(", ")}${outlets.length > 3 ? ` and ${outlets.length - 3} more` : ""} reported ${what} in ${window}`;
  if (outlets.length >= ADVERSE_OUTLETS_TO_BLOCK) return { ...base, status: "FAIL", detail: `${said}; read the headlines before acting` };
  return { ...base, status: "PASS", detail: `${said}; one outlet alone does not block a call`, caution: said };
}

export interface HorizonScore {
  horizon: Horizon;
  status: "SCORED" | "BLOCKED" | "INSUFFICIENT_DATA";
  /** 0–100 over the components available, or null (INSUFFICIENT_DATA). Shown even when BLOCKED: a filter decides, not the score. */
  composite: number | null;
  /** Share of the horizon's weight that was available (0–1). */
  coverage: number;
  /** Weights actually used, in percent of the available total. */
  weights: Partial<Record<ComponentKey, number>>;
  reasons: string[];
}

export interface RiskScore {
  /** 0–100, higher is riskier. Not part of the composite: it feeds filters and, in Phase 5, position size. */
  score: number | null;
  level: "LOW" | "MODERATE" | "HIGH" | "EXTREME" | null;
  metrics: RiskMetrics;
  rules: RuleResult[];
}

export interface StockScore {
  symbol: string;
  date: string | null;
  close: number | null;
  sector: string | null;
  capCategory: string | null;
  components: Record<ComponentKey, Component>;
  risk: RiskScore;
  filters: HardFilter[];
  horizons: Record<Horizon, HorizonScore>;
  /** Headline scores (0–100): technical (trend, volume, price action, relative strength), momentum, fundamental. */
  summary: { technical: number | null; momentum: number | null; fundamental: number | null; risk: number | null };
  /** Raw returns behind the relative-strength rules. */
  returns: StockFeatures["returns"];
  levels: PriceLevels;
}

export interface ScoringContext {
  /** The market's latest session: a stock without a close on it has stale data. */
  asOf: string;
  regime?: RegimeReport | null;
  sectorOf?: (symbol: string) => string | null;
  capCategoryOf?: (symbol: string) => string | null;
  /** Strength of each sector (normally the equal-weight composites), by sector name. */
  sectors?: ReadonlyMap<string, SectorStrength>;
  fundamentals?: ReadonlyMap<string, FundamentalScores>;
  /** Recent headlines per company, when the news load is current. */
  news?: NewsEvents | null;
  config?: Partial<ScoringConfig>;
}

function percentileRanks(values: ReadonlyArray<number | null>): Array<number | null> {
  const present = values.map((v, i) => [v, i] as const).filter((x): x is readonly [number, number] => isNum(x[0])).sort((a, b) => a[0] - b[0]);
  const out: Array<number | null> = values.map(() => null);
  const m = present.length;
  for (let a = 0; a < m; ) {
    let b = a;
    while (b + 1 < m && present[b + 1]![0] === present[a]![0]) b++;
    const p = m === 1 ? 50 : (100 * (a + b)) / 2 / (m - 1);
    for (let k = a; k <= b; k++) out[present[k]![1]] = p;
    a = b + 1;
  }
  return out;
}

function riskScore(r: RiskMetrics, bands: ScoringConfig["riskBands"]): RiskScore {
  const up = (x: number | null, [a, b, c]: number[]) => (x == null ? null : x <= a! ? 0 : x <= b! ? 1 / 3 : x <= c! ? 2 / 3 : 1);
  const down = (x: number | null, [a, b, c]: number[]) => (x == null ? null : x >= a! ? 0 : x >= b! ? 1 / 3 : x >= c! ? 2 / 3 : 1);
  const show = (x: number | null, unit: string, d = 1) => (x == null ? "not available" : `${fmt(x, d)}${unit}`);
  const rules = [
    rule("hv20Pct", `Volatility, 20 sessions annualised (risk rises above ${bands.hv20Pct.join(", ")}%)`, r.hv20Pct, up(r.hv20Pct, bands.hv20Pct), show(r.hv20Pct, "%")),
    rule("atrPct", `Average true range as % of price (above ${bands.atrPct.join(", ")}%)`, r.atrPct, up(r.atrPct, bands.atrPct), show(r.atrPct, "%", 2)),
    rule("maxDrawdown1yPct", `Largest fall from a peak in a year (above ${bands.maxDrawdown1yPct.join(", ")}%)`, r.maxDrawdown1yPct, up(r.maxDrawdown1yPct, bands.maxDrawdown1yPct), show(r.maxDrawdown1yPct, "%")),
    rule("gapSessionsPct", `Sessions opening 3% or more away from the previous close (above ${bands.gapSessionsPct.join(", ")}%)`, r.gapSessionsPct, up(r.gapSessionsPct, bands.gapSessionsPct), show(r.gapSessionsPct, "% of sessions")),
    rule("beta", `Beta to Nifty 50, a year (above ${bands.beta.join(", ")})`, r.beta, up(r.beta, bands.beta), show(r.beta, "", 2)),
    rule("tradedValueCr", `Median daily traded value (below ₹${bands.tradedValueCr.join(", ₹")} crore)`, r.medianTradedValueCr, down(r.medianTradedValueCr, bands.tradedValueCr), show(r.medianTradedValueCr, " crore", 2)),
  ];
  const avail = rules.filter((x) => x.points != null);
  const score = avail.length >= 4 ? (100 * avail.reduce((a, x) => a + x.points!, 0)) / avail.length : null;
  const level = score == null ? null : score < 25 ? "LOW" : score < 50 ? "MODERATE" : score < 75 ? "HIGH" : "EXTREME";
  return { score, level, metrics: r, rules };
}

export function scoreStocks(features: readonly StockFeatures[], ctx: ScoringContext): StockScore[] {
  const cfg = { ...DEFAULT_SCORING_CONFIG, ...ctx.config };
  const pct6m = percentileRanks(features.map((f) => (f.date === ctx.asOf ? f.returns.r6m : null)));
  const regimeScore = ctx.regime?.score ?? null;

  return features.map((f, idx) => {
    const sector = ctx.sectorOf?.(f.symbol) ?? null;
    const sec = sector ? (ctx.sectors?.get(sector) ?? null) : null;

    // relative strength
    const relSector = isNum(f.returns.r3m) && isNum(sec?.returns["3M"]) ? f.returns.r3m - sec!.returns["3M"]! : null;
    const p = pct6m[idx] ?? null;
    const relativeStrength = component("relativeStrength", [
      rule("relNifty3m", "3-month return ahead of Nifty 50", f.returns.rel3m, bool(isNum(f.returns.rel3m) ? f.returns.rel3m > 0 : null),
        isNum(f.returns.rel3m) ? `${fmt(f.returns.rel3m)} percentage points` : "needs 64 sessions on the benchmark's dates"),
      rule("relNifty6m", "6-month return ahead of Nifty 50", f.returns.rel6m, bool(isNum(f.returns.rel6m) ? f.returns.rel6m > 0 : null),
        isNum(f.returns.rel6m) ? `${fmt(f.returns.rel6m)} percentage points` : "needs 127 sessions on the benchmark's dates"),
      rule("mansfield", "Mansfield relative strength against Nifty 50 above zero", f.returns.mansfield, bool(isNum(f.returns.mansfield) ? f.returns.mansfield > 0 : null),
        isNum(f.returns.mansfield) ? fmt(f.returns.mansfield) : "needs 250 sessions on the benchmark's dates"),
      rule("relSector3m", "3-month return ahead of its sector (equal-weight composite)", relSector, bool(isNum(relSector) ? relSector > 0 : null),
        isNum(relSector) ? `${fmt(relSector)} percentage points vs ${sector}` : sector ? `no 3-month figure for ${sector}` : "sector not classified"),
      rule("momentumPercentile", "6-month return percentile among all stocks scored", p, isNum(p) ? p / 100 : null, isNum(p) ? `${fmt(p, 0)}th percentile` : "needs 127 sessions"),
    ], cfg.minRuleShare);

    // market and sector regime
    const regime = component("regime", [
      rule("marketRegime", "Market regime score (Nifty 50 trend and breadth)", regimeScore, isNum(regimeScore) ? regimeScore / 100 : null,
        ctx.regime ? `${ctx.regime.label}${isNum(regimeScore) ? `, score ${fmt(regimeScore, 0)}` : ""}` : "regime not available"),
      rule("sectorStrength", "Sector strength score (rank among NSE sectors)", sec?.score ?? null, isNum(sec?.score) ? sec!.score! / 100 : null,
        sec && isNum(sec.score) ? `${sector}: rank ${sec.rank}, ${sec.quadrant ?? "no quadrant"}` : sector ? `${sector} not ranked` : "sector not classified"),
    ], 0.5);

    const fund = ctx.fundamentals?.get(f.symbol) ?? null;
    const missing = "not assessed: no company fundamentals for this stock yet";
    const components: Record<ComponentKey, Component> = {
      ...f.components,
      relativeStrength,
      fundamentalQuality: fund?.quality ?? { key: "fundamentalQuality", score: null, rules: [], note: missing },
      valuation: fund?.valuation ?? { key: "valuation", score: null, rules: [], note: missing },
      regime,
    };

    // risk and hard filters
    const risk = riskScore(f.risk, cfg.riskBands);
    const r = f.risk;
    const filters: HardFilter[] = [
      {
        code: "STALE_DATA", label: "A close on the latest session",
        status: f.date === ctx.asOf ? "PASS" : "FAIL",
        detail: f.date === ctx.asOf ? `last close ${f.date}` : `last close ${f.date ?? "none"}, market's latest session ${ctx.asOf}`,
      },
      {
        code: "LIQUIDITY", label: `Median daily traded value of at least ₹${cfg.minMedianTradedValueCr} crore (20 sessions)`,
        status: r.medianTradedValueCr == null ? "NOT_ASSESSED" : r.medianTradedValueCr >= cfg.minMedianTradedValueCr ? "PASS" : "FAIL",
        detail: r.medianTradedValueCr == null ? "needs 20 sessions" : `₹${fmt(r.medianTradedValueCr)} crore`,
      },
      {
        code: "EXTREME_VOLATILITY", label: `Volatility at most ${cfg.maxHv20Pct}% a year and daily range (ATR) at most ${cfg.maxAtrPct}% of price`,
        status: r.hv20Pct == null && r.atrPct == null ? "NOT_ASSESSED" : (r.hv20Pct ?? 0) > cfg.maxHv20Pct || (r.atrPct ?? 0) > cfg.maxAtrPct ? "FAIL" : "PASS",
        detail: `volatility ${r.hv20Pct == null ? "n/a" : fmt(r.hv20Pct, 1) + "%"}, ATR ${r.atrPct == null ? "n/a" : fmt(r.atrPct) + "%"}`,
      },
      {
        code: "TRADE_FOR_TRADE", label: "Not in a trade-for-trade series (BE, BZ)",
        status: f.series == null ? "NOT_ASSESSED" : cfg.tradeForTradeSeries.includes(f.series) ? "FAIL" : "PASS",
        detail: f.series == null ? "series unknown" : `series ${f.series}; NSE's ASM and GSM surveillance lists are not available here`,
      },
      {
        code: "CRITICAL_RED_FLAG", label: "No critical fundamental red flag",
        status: !fund ? "NOT_ASSESSED" : fund.criticalFlags.length ? "FAIL" : "PASS",
        detail: !fund ? "fundamentals not available" : fund.criticalFlags.length ? fund.criticalFlags.join("; ") : "none",
      },
      adverseEventsFilter(f.symbol, ctx.news),
    ];
    const failed = filters.filter((x) => x.status === "FAIL");

    const horizons = {} as Record<Horizon, HorizonScore>;
    for (const h of ["SWING", "POSITIONAL", "INVESTMENT"] as const) {
      const prof = cfg.profiles[h];
      const total = Object.values(prof.weights).reduce((a, b) => a + b, 0);
      const keys = (Object.keys(prof.weights) as ComponentKey[]).filter((k) => prof.weights[k] > 0);
      const have = keys.filter((k) => components[k].score != null);
      const availW = have.reduce((a, k) => a + prof.weights[k], 0);
      const coverage = total > 0 ? availW / total : 0;
      const weights = Object.fromEntries(have.map((k) => [k, (100 * prof.weights[k]) / availW])) as Partial<Record<ComponentKey, number>>;
      const reasons: string[] = [];
      const missingRequired = prof.required.filter((k) => components[k].score == null);
      if (f.sessions < prof.minSessions) reasons.push(`needs ${prof.minSessions} sessions of history (has ${f.sessions})`);
      if (missingRequired.length) reasons.push(`missing ${missingRequired.map((k) => COMPONENT_LABELS[k].toLowerCase()).join(", ")}`);
      if (coverage < cfg.minCoverage) reasons.push(`only ${fmt(coverage * 100, 0)}% of the weight available (needs ${fmt(cfg.minCoverage * 100, 0)}%)`);
      if (filters[0]!.status === "FAIL") reasons.push("no close on the latest session");
      const insufficient = reasons.length > 0;
      const composite = insufficient ? null : have.reduce((a, k) => a + components[k].score! * prof.weights[k], 0) / availW;
      if (!insufficient && coverage < 1) {
        const left = keys.filter((k) => !have.includes(k)).map((k) => COMPONENT_LABELS[k].toLowerCase());
        reasons.push(`${left.join(", ")} not available: weights spread over the rest (${fmt(coverage * 100, 0)}% coverage)`);
      }
      const blocked = !insufficient && failed.length > 0;
      if (blocked) reasons.push(`blocked by ${failed.map((x) => x.code).join(", ")}`);
      horizons[h] = { horizon: h, status: insufficient ? "INSUFFICIENT_DATA" : blocked ? "BLOCKED" : "SCORED", composite, coverage, weights, reasons };
    }

    const wavg = (parts: Array<[ComponentKey, number]>) => {
      const got = parts.filter(([k]) => components[k].score != null);
      const w = got.reduce((a, [, x]) => a + x, 0);
      return w > 0 ? got.reduce((a, [k, x]) => a + components[k].score! * x, 0) / w : null;
    };
    return {
      symbol: f.symbol, date: f.date, close: f.close, sector, capCategory: ctx.capCategoryOf?.(f.symbol) ?? null,
      components, risk, filters, horizons, returns: f.returns, levels: f.levels,
      summary: {
        technical: wavg([["trend", 15], ["volume", 15], ["priceAction", 10], ["relativeStrength", 10]]),
        momentum: components.momentum.score,
        fundamental: wavg([["fundamentalQuality", 15], ["valuation", 10]]),
        risk: risk.score,
      },
    };
  });
}
