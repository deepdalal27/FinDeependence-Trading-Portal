/**
 * Price action on daily bars: gaps, 52-week range, swing points, market structure, support/resistance,
 * breakouts and consolidation. Same rules as the indicators: values at bar i use bars 0..i only (anything that
 * describes later history, such as when a gap was filled, says so and has an "as of" helper), and undefined
 * values are null. Bars must be one consistent, adjusted series sorted by date (see engine.ts).
 */
import type { PriceBar } from "./engine.js";
import { assertPeriod, nulls, rollingMax, rollingMin, type Series } from "./series.js";
import { bollinger } from "./volatility.js";
import { relativeVolume } from "./volume.js";

// ---------------------------------------------------------------- gaps

export interface Gap {
  index: number;
  direction: "up" | "down";
  /** Opening gap in percent: open ÷ previous close − 1 (negative for a gap down). */
  pct: number;
  /** The price zone the bar never traded back into: [previous close, low] for a gap up, [high, previous close] down. */
  zoneLow: number;
  zoneHigh: number;
  /** First later bar that traded back to the previous close. Describes later history: see openGapsAt. */
  filledIndex: number | null;
}

/**
 * Gaps of at least `minPct`: a gap up opens above the previous close and stays above it all session
 * (low > previous close); a gap down mirrors it. This is the convention of Indian market commentary and of
 * StockScans' charts ("gap-up opening of 3%"); a stricter full gap (low > previous high) is `kind: "range"`.
 */
export function findGaps(bars: readonly PriceBar[], minPct = 2, kind: "close" | "range" = "close"): Gap[] {
  if (!(minPct >= 0)) throw new RangeError("minPct must be >= 0");
  const out: Gap[] = [];
  for (let i = 1; i < bars.length; i++) {
    const p = bars[i - 1]!;
    const b = bars[i]!;
    const pct = (b.open / p.close - 1) * 100;
    const upEdge = kind === "close" ? p.close : p.high;
    const downEdge = kind === "close" ? p.close : p.low;
    let g: Gap | null = null;
    if (b.low > upEdge && pct >= minPct) g = { index: i, direction: "up", pct, zoneLow: upEdge, zoneHigh: b.low, filledIndex: null };
    else if (b.high < downEdge && -pct >= minPct) g = { index: i, direction: "down", pct, zoneLow: b.high, zoneHigh: downEdge, filledIndex: null };
    if (!g) continue;
    for (let j = i + 1; j < bars.length; j++) {
      if (g.direction === "up" ? bars[j]!.low <= g.zoneLow : bars[j]!.high >= g.zoneHigh) {
        g.filledIndex = j;
        break;
      }
    }
    out.push(g);
  }
  return out;
}

/** The gaps known and still unfilled at bar t. */
export const openGapsAt = (gaps: readonly Gap[], t: number): Gap[] =>
  gaps.filter((g) => g.index <= t && (g.filledIndex === null || g.filledIndex > t));

// ---------------------------------------------------------------- 52-week range

const DAY_MS = 86_400_000;
const toDay = (d: string) => Date.parse(`${d}T00:00:00Z`) / DAY_MS;

/** The same calendar date `years` earlier (29 Feb becomes 28 Feb). */
function yearsBefore(date: string, years: number): string {
  const y = Number(date.slice(0, 4)) - years;
  const md = date.slice(5) === "02-29" ? "02-28" : date.slice(5);
  return `${String(y).padStart(4, "0")}-${md}`;
}

export interface YearRange {
  /** Highest high / lowest low of the sessions in (date − 1 year, date], this bar included. */
  high: Series;
  low: Series;
  highIndex: Array<number | null>;
  lowIndex: Array<number | null>;
  /** The same over the window without this bar: what a close has to beat to make a new 52-week high. */
  priorHigh: Series;
  priorLow: Series;
  /** Close relative to the 52-week high and low, in percent. */
  fromHighPct: Series;
  fromLowPct: Series;
  /** This bar's high exceeds every other high in the window (low mirrored). */
  newHigh: Array<boolean | null>;
  newLow: Array<boolean | null>;
}

/**
 * 52-week high and low by calendar, as exchanges and data vendors define them: the sessions dated within one
 * year up to and including the bar. Null until the history covers that year (a stock with less history, or a
 * new listing, has no 52-week figure yet: a shorter range is not passed off as one).
 */
export function fiftyTwoWeek(bars: readonly PriceBar[], years = 1): YearRange {
  assertPeriod("years", years);
  const n = bars.length;
  const out: YearRange = {
    high: nulls(n), low: nulls(n), highIndex: nulls(n), lowIndex: nulls(n), priorHigh: nulls(n), priorLow: nulls(n),
    fromHighPct: nulls(n), fromLowPct: nulls(n), newHigh: nulls(n) as Array<boolean | null>, newLow: nulls(n) as Array<boolean | null>,
  };
  if (n === 0) return out;
  const firstDay = toDay(bars[0]!.date);
  const qMax: number[] = [];
  const qMin: number[] = [];
  let hMax = 0;
  let hMin = 0;
  for (let i = 0; i < n; i++) {
    const b = bars[i]!;
    const start = yearsBefore(b.date, years); // exclusive
    while (hMax < qMax.length && bars[qMax[hMax]!]!.date <= start) hMax++;
    while (hMin < qMin.length && bars[qMin[hMin]!]!.date <= start) hMin++;
    // a full window: the history reaches back to its start (4 days' slack for a weekend or holiday)
    const covered = firstDay <= toDay(start) + 4;
    if (covered && hMax < qMax.length) {
      out.priorHigh[i] = bars[qMax[hMax]!]!.high;
      out.priorLow[i] = bars[qMin[hMin]!]!.low;
    }
    while (qMax.length > hMax && bars[qMax[qMax.length - 1]!]!.high <= b.high) qMax.pop();
    qMax.push(i);
    while (qMin.length > hMin && bars[qMin[qMin.length - 1]!]!.low >= b.low) qMin.pop();
    qMin.push(i);
    if (!covered) continue;
    const hi = qMax[hMax]!;
    const lo = qMin[hMin]!;
    out.high[i] = bars[hi]!.high;
    out.low[i] = bars[lo]!.low;
    out.highIndex[i] = hi;
    out.lowIndex[i] = lo;
    out.fromHighPct[i] = (b.close / bars[hi]!.high - 1) * 100;
    out.fromLowPct[i] = (b.close / bars[lo]!.low - 1) * 100;
    if (out.priorHigh[i] != null) {
      out.newHigh[i] = b.high > out.priorHigh[i]!;
      out.newLow[i] = b.low < out.priorLow[i]!;
    }
  }
  return out;
}

// ---------------------------------------------------------------- swings and structure

export interface Swing {
  index: number;
  type: "high" | "low";
  price: number;
  /** The bar at which the swing is known: it needs `right` later bars to qualify. */
  confirmedIndex: number;
}

/**
 * Fractal pivots: a high above each of the `left` previous highs and not below any of the `right` following
 * highs (lows mirrored). A bar that is both (an outside bar) is skipped as ambiguous.
 */
export function findPivots(bars: readonly PriceBar[], left = 5, right = 5): Swing[] {
  assertPeriod("left", left);
  assertPeriod("right", right);
  const out: Swing[] = [];
  for (let j = left; j + right < bars.length; j++) {
    const { high: h, low: l } = bars[j]!;
    let isHigh = true;
    let isLow = true;
    for (let k = j - left; k <= j + right && (isHigh || isLow); k++) {
      if (k === j) continue;
      const before = k < j;
      if (before ? bars[k]!.high >= h : bars[k]!.high > h) isHigh = false;
      if (before ? bars[k]!.low <= l : bars[k]!.low < l) isLow = false;
    }
    if (isHigh && isLow) continue;
    if (isHigh) out.push({ index: j, type: "high", price: h, confirmedIndex: j + right });
    if (isLow) out.push({ index: j, type: "low", price: l, confirmedIndex: j + right });
  }
  return out;
}

/**
 * The alternating swing sequence as known at bar `asOf`: pivots confirmed by then, and of two pivots of the
 * same type in a row only the more extreme (the first, if equal). Recomputed per bar, so it never uses a pivot
 * before it is confirmed.
 */
export function swingsAsOf(pivots: readonly Swing[], asOf: number): Swing[] {
  const out: Swing[] = [];
  for (const p of pivots) {
    if (p.confirmedIndex > asOf) continue;
    const last = out[out.length - 1];
    if (last && last.type === p.type) {
      if (p.type === "high" ? p.price > last.price : p.price < last.price) out[out.length - 1] = p;
      continue;
    }
    out.push(p);
  }
  return out;
}

export interface Structure {
  /** The last swing high against the one before: higher high, lower high or equal. */
  highs: "HH" | "LH" | "EH" | null;
  lows: "HL" | "LL" | "EL" | null;
  /** Higher highs and higher lows: up; lower highs and lower lows: down; anything else: range. */
  trend: "up" | "down" | "range" | null;
  lastHigh: Swing | null;
  lastLow: Swing | null;
}

export function structureOf(swings: readonly Swing[]): Structure {
  const hs = swings.filter((s) => s.type === "high").slice(-2);
  const ls = swings.filter((s) => s.type === "low").slice(-2);
  const cmp = (a: Swing[], up: string, down: string, eq: string) =>
    a.length < 2 ? null : a[1]!.price > a[0]!.price ? up : a[1]!.price < a[0]!.price ? down : eq;
  const highs = cmp(hs, "HH", "LH", "EH") as Structure["highs"];
  const lows = cmp(ls, "HL", "LL", "EL") as Structure["lows"];
  const trend = highs && lows ? (highs === "HH" && lows === "HL" ? "up" : highs === "LH" && lows === "LL" ? "down" : "range") : null;
  return { highs, lows, trend, lastHigh: hs.at(-1) ?? null, lastLow: ls.at(-1) ?? null };
}

/** Market structure as known at every bar (it changes only when a new swing is confirmed). */
export function marketStructure(bars: readonly PriceBar[], left = 5, right = 5): Structure[] {
  const pivots = findPivots(bars, left, right);
  const out: Structure[] = [];
  let current = structureOf([]);
  let next = 0;
  for (let i = 0; i < bars.length; i++) {
    let changed = false;
    while (next < pivots.length && pivots[next]!.confirmedIndex <= i) {
      next++;
      changed = true;
    }
    if (changed) current = structureOf(swingsAsOf(pivots.slice(0, next), i));
    out.push(current);
  }
  return out;
}

// ---------------------------------------------------------------- support and resistance

export interface Level {
  price: number;
  kind: "support" | "resistance";
  /** Swing highs and lows clustered into this level. */
  touches: number;
  firstIndex: number;
  lastIndex: number;
  /** Level relative to the close, in percent, and in ATRs (null without an ATR). */
  distancePct: number;
  distanceAtr: number | null;
}

export interface LevelOptions {
  /** Pivots from findPivots on the same bars; computed if omitted. */
  pivots?: readonly Swing[];
  /** ATR series for the tolerance and distances (atr(…, 14) on the same bars). */
  atr?: Series;
  /** Only swings from the last `lookback` bars count (default 250, about a year). */
  lookback?: number;
  /** Swings within this many ATRs of a level's average join it (default 0.5); 1% of price without an ATR. */
  toleranceAtr?: number;
  /** Swings a level needs (default 2). */
  minTouches?: number;
  /** Levels returned on each side (default 5). */
  max?: number;
}

/**
 * Support and resistance at bar `asOf`: swing highs and lows confirmed by then, within the lookback, clustered
 * by price; a level is the average of its swings. Levels below the close are support, above it resistance,
 * nearest first.
 */
export function supportResistance(bars: readonly PriceBar[], asOf: number, opts: LevelOptions = {}): Level[] {
  if (asOf < 0 || asOf >= bars.length) throw new RangeError(`asOf ${asOf} outside the bars`);
  const lookback = opts.lookback ?? 250;
  const minTouches = opts.minTouches ?? 2;
  const max = opts.max ?? 5;
  const pivots = opts.pivots ?? findPivots(bars);
  const close = bars[asOf]!.close;
  const a = opts.atr?.[asOf] ?? null;
  const tol = a != null ? (opts.toleranceAtr ?? 0.5) * a : 0.01 * close;
  const pts = pivots
    .filter((p) => p.confirmedIndex <= asOf && p.index >= asOf - lookback)
    .sort((x, y) => x.price - y.price);
  const clusters: Swing[][] = [];
  let sum = 0;
  for (const p of pts) {
    const cur = clusters[clusters.length - 1];
    if (cur && Math.abs(p.price - sum / cur.length) <= tol) {
      cur.push(p);
      sum += p.price;
    } else {
      clusters.push([p]);
      sum = p.price;
    }
  }
  const levels: Level[] = clusters
    .filter((c) => c.length >= minTouches)
    .map((c) => {
      const price = c.reduce((s, p) => s + p.price, 0) / c.length;
      return {
        price,
        kind: price <= close ? ("support" as const) : ("resistance" as const),
        touches: c.length,
        firstIndex: Math.min(...c.map((p) => p.index)),
        lastIndex: Math.max(...c.map((p) => p.index)),
        distancePct: (price / close - 1) * 100,
        distanceAtr: a ? (price - close) / a : null,
      };
    });
  const support = levels.filter((l) => l.kind === "support").sort((x, y) => y.price - x.price).slice(0, max);
  const resistance = levels.filter((l) => l.kind === "resistance").sort((x, y) => x.price - y.price).slice(0, max);
  return [...resistance.reverse(), ...support];
}

// ---------------------------------------------------------------- breakouts

export interface Breakout {
  index: number;
  direction: "up" | "down";
  /** What was broken: the prior `lookback`-bar range, or the 52-week high/low. */
  against: "range" | "52w";
  level: number;
  /** Volume ÷ the average of the previous 20 sessions (null with no volume history). */
  volumeRatio: number | null;
  volumeConfirmed: boolean | null;
  /** The range before the break was tight (consolidation, see `maxRangePct`): a base or channel breakout. */
  fromConsolidation: boolean;
}

export interface BreakoutOptions {
  /** Bars in the range a close must clear (default 20). */
  lookback?: number;
  /** Volume ratio that confirms a break (default 1.5). */
  volumeMultiple?: number;
  /** A prior range at most this wide (high − low, % of close) counts as a consolidation (default 10). */
  maxRangePct?: number;
}

/**
 * Closes that clear the prior `lookback`-bar high (or low), and closes above the prior 52-week high (below
 * the low). Only the first close beyond a level counts: the bar before must not already have closed beyond its
 * own level.
 */
export function findBreakouts(bars: readonly PriceBar[], opts: BreakoutOptions = {}): Breakout[] {
  const lookback = opts.lookback ?? 20;
  assertPeriod("lookback", lookback, 2);
  const vm = opts.volumeMultiple ?? 1.5;
  const maxRange = opts.maxRangePct ?? 10;
  const n = bars.length;
  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const close = bars.map((b) => b.close);
  const hh = rollingMax(high, lookback);
  const ll = rollingMin(low, lookback);
  const rv = relativeVolume(bars.map((b) => b.volume), 20);
  const yr = fiftyTwoWeek(bars);
  const out: Breakout[] = [];
  const event = (i: number, direction: "up" | "down", against: "range" | "52w", level: number): Breakout => {
    const r = rv[i] ?? null;
    const top = hh[i - 1];
    const bottom = ll[i - 1];
    return {
      index: i, direction, against, level, volumeRatio: r, volumeConfirmed: r == null ? null : r >= vm,
      fromConsolidation: top != null && bottom != null && ((top - bottom) / close[i - 1]!) * 100 <= maxRange,
    };
  };
  for (let i = 1; i < n; i++) {
    const c = close[i]!;
    const prevUp = hh[i - 1];
    const prevDown = ll[i - 1];
    const before = (k: number, s: Series) => (k >= 1 && s[k - 1] != null ? s[k - 1]! : null);
    if (prevUp != null && c > prevUp) {
      const was = before(i - 1, hh);
      if (was == null || !(close[i - 1]! > was)) out.push(event(i, "up", "range", prevUp));
    } else if (prevDown != null && c < prevDown) {
      const was = before(i - 1, ll);
      if (was == null || !(close[i - 1]! < was)) out.push(event(i, "down", "range", prevDown));
    }
    const ph = yr.priorHigh[i];
    const pl = yr.priorLow[i];
    if (ph != null && c > ph && !(yr.priorHigh[i - 1] != null && close[i - 1]! > yr.priorHigh[i - 1]!)) out.push(event(i, "up", "52w", ph));
    if (pl != null && c < pl && !(yr.priorLow[i - 1] != null && close[i - 1]! < yr.priorLow[i - 1]!)) out.push(event(i, "down", "52w", pl));
  }
  return out;
}

/**
 * A breakout's state at bar `asOf`: failed if a close within `holdBars` sessions went back through the level,
 * held once `holdBars` closes stayed beyond it, otherwise pending.
 */
export function breakoutState(bars: readonly PriceBar[], b: Breakout, asOf: number, holdBars = 3): "pending" | "held" | "failed" {
  assertPeriod("holdBars", holdBars);
  const end = Math.min(asOf, b.index + holdBars, bars.length - 1);
  for (let k = b.index + 1; k <= end; k++) {
    const c = bars[k]!.close;
    if (b.direction === "up" ? c < b.level : c > b.level) return "failed";
  }
  return asOf >= b.index + holdBars ? "held" : "pending";
}

// ---------------------------------------------------------------- consolidation

export interface Consolidation {
  /** (Highest high − lowest low) of the last `period` bars, in percent of the close. */
  rangePct: Series;
  /** Bollinger (20, 2) band width ÷ middle band, in percent. */
  bandwidthPct: Series;
  /** Where today's band width ranks among the last `rankLookback` sessions, 0 (narrowest) to 1. */
  bandwidthRank: Series;
  /** The range is at most `maxRangePct`. */
  tight: Array<boolean | null>;
  /** Band width in the narrowest `squeezeRank` of its recent history (a volatility squeeze). */
  squeeze: Array<boolean | null>;
}

export function consolidation(
  bars: readonly PriceBar[],
  { period = 20, maxRangePct = 10, rankLookback = 120, squeezeRank = 0.2 } = {},
): Consolidation {
  assertPeriod("period", period, 2);
  assertPeriod("rankLookback", rankLookback, 2);
  const close = bars.map((b) => b.close);
  const hh = rollingMax(bars.map((b) => b.high), period);
  const ll = rollingMin(bars.map((b) => b.low), period);
  const rangePct = hh.map((h, i) => (h == null || ll[i] == null ? null : ((h - ll[i]!) / close[i]!) * 100));
  const bb = bollinger(close, 20, 2);
  const bandwidthPct = bb.middle.map((m, i) => (m == null || m === 0 ? null : ((bb.upper[i]! - bb.lower[i]!) / m) * 100));
  const bandwidthRank = nulls(bars.length);
  for (let i = rankLookback - 1; i < bars.length; i++) {
    const v = bandwidthPct[i];
    if (v == null) continue;
    let below = 0;
    let ok = true;
    for (let k = i - rankLookback + 1; k <= i; k++) {
      const w = bandwidthPct[k];
      if (w == null) {
        ok = false;
        break;
      }
      if (w < v) below++;
    }
    if (ok) bandwidthRank[i] = below / (rankLookback - 1);
  }
  return {
    rangePct,
    bandwidthPct,
    bandwidthRank,
    tight: rangePct.map((r) => (r == null ? null : r <= maxRangePct)),
    squeeze: bandwidthRank.map((r) => (r == null ? null : r <= squeezeRank)),
  };
}
