/**
 * Market regime: is the market trending up, trending down or going sideways, how broad is the move, how nervous
 * is it, and are large or smaller companies leading. Every label is built from named rules whose inputs and
 * results are returned with it, so a reader can check why the regime is what it says.
 *
 * Everything is computed per session from data up to that session (indicators are causal), so the report for a
 * past date is what a system could have known that evening. Thresholds are starting hypotheses, to be tested
 * in the backtests (Phase 6), not tuned values.
 */
import { isNum, sma } from "../series.js";
import { adx } from "../trend.js";
import { historicalVolatility } from "../volatility.js";
import type { BreadthPoint } from "./breadth.js";

export interface IndexBarLike {
  date: string;
  high: number | null;
  low: number | null;
  close: number;
}

export type RegimeLabel = "BULLISH" | "BEARISH" | "SIDEWAYS" | "INSUFFICIENT_DATA";
export type VolatilityState = "CALM" | "NORMAL" | "ELEVATED" | "EXTREME";
export type LeadershipState = "BROAD" | "LARGE_CAP_LED" | "MIXED";

export interface RuleResult {
  key: string;
  label: string;
  /** What the rule measured (a level, a percentage, a ratio). */
  value: number | null;
  /** How bullish the reading is, from 0 (bearish) to 1 (bullish); null when it could not be evaluated. */
  points: number | null;
  detail: string;
}

export interface TrendAssessment {
  name: string;
  date: string | null;
  close: number | null;
  /** 0–100: the share of trend rules that read bullish. Null with fewer than `minTrendRules` rules available. */
  score: number | null;
  rules: RuleResult[];
}

export interface RegimeReport {
  date: string;
  label: RegimeLabel;
  /** 0–100, higher is more bullish: trend and breadth combined. */
  score: number | null;
  /** Consecutive sessions with this label, this one included, within the data given. */
  sessionsInRegime: number;
  since: string;
  trend: TrendAssessment;
  breadth: { score: number | null; rules: RuleResult[] };
  volatility: { state: VolatilityState | null; vix: number | null; vixPercentile: number | null; benchmarkHv20Pct: number | null };
  leadership: { state: LeadershipState | null; lookback: number; largePct: number | null; midPct: number | null; smallPct: number | null };
  /** Trend reports for other indices (e.g. Nifty Bank), on the same rules. */
  others: TrendAssessment[];
  notes: string[];
}

export interface RegimeInput {
  /** The primary benchmark (Nifty 50). Its sessions are the regime's calendar. */
  benchmark: { name: string; bars: readonly IndexBarLike[] };
  others?: ReadonlyArray<{ name: string; bars: readonly IndexBarLike[] }>;
  vix?: ReadonlyArray<{ date: string; close: number }>;
  /** Breadth computed from the stock universe (percent above averages, new highs and lows, advances). */
  breadth?: readonly BreadthPoint[];
  /** Exchange-wide advances and declines, preferred over the universe's own when present. */
  advanceDecline?: ReadonlyArray<{ date: string; advances: number; declines: number }>;
  capSegments?: { large?: readonly IndexBarLike[]; mid?: readonly IndexBarLike[]; small?: readonly IndexBarLike[] };
}

export const DEFAULT_REGIME_THRESHOLDS = {
  /** Trend score at or above which (with breadth at or above `breadthNeutral`) the regime is bullish. */
  bullishTrend: 60,
  /** Trend score at or below which (with breadth at or below `breadthNeutral`) the regime is bearish. */
  bearishTrend: 40,
  breadthNeutral: 50,
  adxTrending: 20,
  slopeLookback: 20,
  returnLookback: 63,
  /** Trend rules that must be computable for a trend score (of 6). */
  minTrendRules: 4,
  adWindow: 10,
  highsLowsWindow: 20,
  /** Stocks needed on a date before a universe breadth figure is used. */
  minBreadthStocks: 100,
  vixWindow: 252,
  vixCalmPct: 25,
  vixElevatedPct: 75,
  vixExtremePct: 90,
  leadershipLookback: 63,
  leadershipMarginPp: 2,
  /** Weight of trend in the regime score; breadth takes the rest. */
  trendWeight: 0.6,
};
export type RegimeThresholds = typeof DEFAULT_REGIME_THRESHOLDS;

const fmt = (x: number, d = 2) => x.toFixed(d);

function sortedChecked<T extends { date: string }>(bars: readonly T[], what: string): readonly T[] {
  for (let i = 1; i < bars.length; i++) {
    if (!(bars[i]!.date > bars[i - 1]!.date)) throw new RangeError(`${what}: bars must be sorted by date without duplicates (at ${bars[i]!.date})`);
  }
  return bars;
}

/** Trend rules for every session of one index. */
export function trendSeries(name: string, bars: readonly IndexBarLike[], t: RegimeThresholds = DEFAULT_REGIME_THRESHOLDS): TrendAssessment[] {
  sortedChecked(bars, name);
  const c = bars.map((b) => b.close);
  const s50 = sma(c, 50);
  const s200 = sma(c, 200);
  // ADX needs highs and lows. A bar without them ends the ADX series there, so a gap can only affect later sessions.
  let complete = bars.findIndex((b) => !isNum(b.high) || !isNum(b.low));
  if (complete < 0) complete = bars.length;
  const head = bars.slice(0, complete);
  const dir = head.length ? adx(head.map((b) => b.high), head.map((b) => b.low), head.map((b) => b.close), 14) : null;
  return bars.map((b, i) => {
    const close = b.close;
    const a50 = s50[i] ?? null;
    const a200 = s200[i] ?? null;
    const a200Before = i >= t.slopeLookback ? s200[i - t.slopeLookback] ?? null : null;
    const past = i >= t.returnLookback ? c[i - t.returnLookback]! : null;
    const ret = isNum(past) && past > 0 ? (close / past - 1) * 100 : null;
    const ax = dir?.adx[i] ?? null;
    const pdi = dir?.plusDi[i] ?? null;
    const mdi = dir?.minusDi[i] ?? null;
    const bool = (x: boolean | null) => (x == null ? null : x ? 1 : 0);
    const rules: RuleResult[] = [
      {
        key: "aboveSma200", label: "Close above its 200-session average", value: isNum(a200) ? (close / a200 - 1) * 100 : null,
        points: bool(isNum(a200) ? close > a200 : null),
        detail: isNum(a200) ? `close ${fmt(close)} vs 200-session average ${fmt(a200)}` : "needs 200 sessions",
      },
      {
        key: "sma200Rising", label: `200-session average higher than ${t.slopeLookback} sessions ago`,
        value: isNum(a200) && isNum(a200Before) ? (a200 / a200Before - 1) * 100 : null,
        points: bool(isNum(a200) && isNum(a200Before) ? a200 > a200Before : null),
        detail: isNum(a200) && isNum(a200Before) ? `${fmt(a200)} now vs ${fmt(a200Before)}` : `needs ${200 + t.slopeLookback} sessions`,
      },
      {
        key: "aboveSma50", label: "Close above its 50-session average", value: isNum(a50) ? (close / a50 - 1) * 100 : null,
        points: bool(isNum(a50) ? close > a50 : null),
        detail: isNum(a50) ? `close ${fmt(close)} vs 50-session average ${fmt(a50)}` : "needs 50 sessions",
      },
      {
        key: "sma50AboveSma200", label: "50-session average above the 200-session average",
        value: isNum(a50) && isNum(a200) ? (a50 / a200 - 1) * 100 : null,
        points: bool(isNum(a50) && isNum(a200) ? a50 > a200 : null),
        detail: isNum(a50) && isNum(a200) ? `${fmt(a50)} vs ${fmt(a200)}` : "needs 200 sessions",
      },
      {
        key: "adxDirection", label: `Directional movement (ADX ≥ ${t.adxTrending} means a trend)`, value: ax,
        points: isNum(ax) && isNum(pdi) && isNum(mdi) ? (ax < t.adxTrending ? 0.5 : pdi > mdi ? 1 : 0) : null,
        detail: isNum(ax) && isNum(pdi) && isNum(mdi)
          ? `ADX ${fmt(ax, 1)}, +DI ${fmt(pdi, 1)}, −DI ${fmt(mdi, 1)}${ax < t.adxTrending ? ": no clear trend" : pdi > mdi ? ": up-trend" : ": down-trend"}`
          : i < complete ? "needs 28 sessions" : "high and low not available",
      },
      {
        key: "return3m", label: `Return over ${t.returnLookback} sessions`, value: ret,
        points: bool(isNum(ret) ? ret > 0 : null),
        detail: isNum(ret) ? `${fmt(ret)}%` : `needs ${t.returnLookback + 1} sessions`,
      },
    ];
    const avail = rules.filter((r) => r.points != null);
    const score = avail.length >= t.minTrendRules ? (100 * avail.reduce((a, r) => a + r.points!, 0)) / avail.length : null;
    return { name, date: b.date, close, score, rules };
  });
}

const share = (a: number, b: number) => (a + b > 0 ? (100 * a) / (a + b) : null);

/** The regime for every session of the benchmark, oldest first. */
export function regimeSeries(input: RegimeInput, thresholds: Partial<RegimeThresholds> = {}): RegimeReport[] {
  const t = { ...DEFAULT_REGIME_THRESHOLDS, ...thresholds };
  const bench = sortedChecked(input.benchmark.bars, input.benchmark.name);
  const dates = bench.map((b) => b.date);
  const trend = trendSeries(input.benchmark.name, bench, t);

  const others = (input.others ?? []).map((o) => {
    const s = trendSeries(o.name, o.bars, t);
    return { name: o.name, byDate: new Map(s.map((x) => [x.date!, x])) };
  });

  const ours = new Map((input.breadth ?? []).map((p) => [p.date, p]));
  const exchangeAd = new Map((input.advanceDecline ?? []).map((p) => [p.date, p]));

  const vixByDate = new Map((input.vix ?? []).map((v) => [v.date, v.close]));
  const vixOnCalendar = dates.map((d) => vixByDate.get(d) ?? null);
  const hv = historicalVolatility(bench.map((b) => b.close), 20);

  const segment = (bars: readonly IndexBarLike[] | undefined) => {
    if (!bars) return null;
    sortedChecked(bars, "cap segment");
    return { bars, pos: new Map(bars.map((b, i) => [b.date, i])) };
  };
  const large = segment(input.capSegments?.large);
  const mid = segment(input.capSegments?.mid);
  const small = segment(input.capSegments?.small);
  const segReturn = (s: ReturnType<typeof segment>, date: string) => {
    if (!s) return null;
    const i = s.pos.get(date);
    if (i == null || i < t.leadershipLookback) return null;
    const past = s.bars[i - t.leadershipLookback]!.close;
    return past > 0 ? (s.bars[i]!.close / past - 1) * 100 : null;
  };

  const out: RegimeReport[] = [];
  for (let i = 0; i < dates.length; i++) {
    const date = dates[i]!;
    const notes: string[] = [];

    // Breadth
    const p = ours.get(date);
    const pct = (n: number, d: number) => (d >= t.minBreadthStocks ? (100 * n) / d : null);
    const pctAbove200 = p ? pct(p.above200, p.with200) : null;
    const pctAbove50 = p ? pct(p.above50, p.with50) : null;
    const window = (n: number) => dates.slice(Math.max(0, i - n + 1), i + 1);
    let adShare: number | null = null;
    let adSource = "";
    const adDays = window(t.adWindow);
    const ex = adDays.map((d) => exchangeAd.get(d)).filter((x): x is NonNullable<typeof x> => x != null);
    if (ex.length >= Math.ceil(t.adWindow / 2)) {
      adShare = share(ex.reduce((a, x) => a + x.advances, 0), ex.reduce((a, x) => a + x.declines, 0));
      adSource = `exchange-wide, ${ex.length} sessions`;
    } else {
      const own = adDays.map((d) => ours.get(d)).filter((x): x is BreadthPoint => x != null && x.traded >= t.minBreadthStocks);
      if (own.length >= Math.ceil(t.adWindow / 2)) {
        adShare = share(own.reduce((a, x) => a + x.advances, 0), own.reduce((a, x) => a + x.declines, 0));
        adSource = `stock universe, ${own.length} sessions`;
      }
    }
    const hl = window(t.highsLowsWindow).map((d) => ours.get(d)).filter((x): x is BreadthPoint => x != null && x.with252 >= t.minBreadthStocks);
    const highs = hl.reduce((a, x) => a + x.newHighs, 0);
    const lows = hl.reduce((a, x) => a + x.newLows, 0);
    const highShare = hl.length >= Math.ceil(t.highsLowsWindow / 2) ? share(highs, lows) : null;
    const breadthRules: RuleResult[] = [
      {
        key: "pctAbove200", label: "Stocks above their 200-session average", value: pctAbove200, points: isNum(pctAbove200) ? pctAbove200 / 100 : null,
        detail: isNum(pctAbove200) && p ? `${p.above200} of ${p.with200} (${fmt(pctAbove200, 1)}%)` : "not enough stocks with 200 sessions of history",
      },
      {
        key: "pctAbove50", label: "Stocks above their 50-session average", value: pctAbove50, points: isNum(pctAbove50) ? pctAbove50 / 100 : null,
        detail: isNum(pctAbove50) && p ? `${p.above50} of ${p.with50} (${fmt(pctAbove50, 1)}%)` : "not enough stocks with 50 sessions of history",
      },
      {
        key: "advanceShare", label: `Advances as a share of advances and declines, ${t.adWindow} sessions`, value: adShare, points: isNum(adShare) ? adShare / 100 : null,
        detail: isNum(adShare) ? `${fmt(adShare, 1)}% (${adSource})` : "advance/decline data not available",
      },
      {
        key: "newHighShare", label: `52-week highs as a share of highs and lows, ${t.highsLowsWindow} sessions`, value: highShare, points: isNum(highShare) ? highShare / 100 : null,
        detail: isNum(highShare) ? `${highs} highs, ${lows} lows (${fmt(highShare, 1)}%)` : hl.length ? "no 52-week highs or lows in the window" : "not enough stocks with a year of history",
      },
    ];
    const bAvail = breadthRules.filter((r) => r.points != null);
    const breadthScore = bAvail.length ? (100 * bAvail.reduce((a, r) => a + r.points!, 0)) / bAvail.length : null;

    // Label
    const ts = trend[i]!.score;
    let label: RegimeLabel;
    let score: number | null;
    if (ts == null) {
      label = "INSUFFICIENT_DATA";
      score = null;
      notes.push(`fewer than ${t.minTrendRules} trend rules computable: the benchmark needs about 220 sessions of history`);
    } else if (breadthScore == null) {
      label = ts >= t.bullishTrend ? "BULLISH" : ts <= t.bearishTrend ? "BEARISH" : "SIDEWAYS";
      score = ts;
      notes.push("breadth not available: regime from the benchmark's trend alone");
    } else {
      label = ts >= t.bullishTrend && breadthScore >= t.breadthNeutral ? "BULLISH" : ts <= t.bearishTrend && breadthScore <= t.breadthNeutral ? "BEARISH" : "SIDEWAYS";
      score = t.trendWeight * ts + (1 - t.trendWeight) * breadthScore;
      if (label === "SIDEWAYS" && (ts >= t.bullishTrend || ts <= t.bearishTrend)) notes.push("trend and breadth disagree: treated as sideways");
    }

    // Volatility
    const vix = vixOnCalendar[i] ?? null;
    let vixPercentile: number | null = null;
    if (isNum(vix)) {
      const past = vixOnCalendar.slice(Math.max(0, i - t.vixWindow + 1), i + 1).filter(isNum);
      if (past.length >= Math.ceil(t.vixWindow / 2)) vixPercentile = (100 * past.filter((x) => x <= vix).length) / past.length;
    }
    const volState: VolatilityState | null = isNum(vixPercentile)
      ? vixPercentile > t.vixExtremePct ? "EXTREME" : vixPercentile > t.vixElevatedPct ? "ELEVATED" : vixPercentile < t.vixCalmPct ? "CALM" : "NORMAL"
      : null;

    // Leadership
    const lr = segReturn(large, date);
    const mr = segReturn(mid, date);
    const sr = segReturn(small, date);
    let leadership: LeadershipState | null = null;
    if (isNum(lr) && isNum(mr) && isNum(sr)) {
      const m = t.leadershipMarginPp;
      leadership = mr - lr > m && sr - lr > m ? "BROAD" : lr - mr > m && lr - sr > m ? "LARGE_CAP_LED" : "MIXED";
    }

    const prev = out.at(-1);
    const sameAsPrev = prev && prev.label === label;
    out.push({
      date,
      label,
      score,
      sessionsInRegime: sameAsPrev ? prev.sessionsInRegime + 1 : 1,
      since: sameAsPrev ? prev.since : date,
      trend: trend[i]!,
      breadth: { score: breadthScore, rules: breadthRules },
      volatility: { state: volState, vix, vixPercentile, benchmarkHv20Pct: isNum(hv[i]) ? hv[i]! * 100 : null },
      leadership: { state: leadership, lookback: t.leadershipLookback, largePct: lr, midPct: mr, smallPct: sr },
      others: others.map((o) => o.byDate.get(date) ?? { name: o.name, date: null, close: null, score: null, rules: [] }),
      notes,
    });
  }
  return out;
}

/** The regime as of a date: the last session on or before it (the latest session without a date). */
export function marketRegime(input: RegimeInput, opts: { asOf?: string | null; thresholds?: Partial<RegimeThresholds> } = {}): RegimeReport | null {
  const series = regimeSeries(input, opts.thresholds);
  if (!opts.asOf) return series.at(-1) ?? null;
  for (let i = series.length - 1; i >= 0; i--) if (series[i]!.date <= opts.asOf) return series[i]!;
  return null;
}
