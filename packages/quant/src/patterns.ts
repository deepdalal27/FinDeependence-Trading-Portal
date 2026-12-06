/**
 * Chart patterns with objective rules (docs/PATTERNS.md has every rule and default). A pattern is evaluated "as
 * of" a bar: it uses swing points confirmed by then and bars up to it, so the same call on a history cut at that
 * bar gives the same answer. Each match says whether it is still forming, confirmed by a close through its
 * trigger, or failed, with the volume on the deciding bar, a measured-move target and an invalidation level.
 * These are descriptions of price history, not forecasts; how often they work is measured in backtests (Phase 6).
 */
import type { PriceBar } from "./engine.js";
import { findPivots, swingsAsOf, type Swing } from "./priceaction.js";
import type { Series } from "./series.js";
import { atr as atrSeries } from "./volatility.js";
import { relativeVolume } from "./volume.js";

export type PatternName =
  | "doubleTop" | "doubleBottom" | "headAndShoulders" | "inverseHeadAndShoulders"
  | "ascendingTriangle" | "descendingTriangle" | "symmetricalTriangle" | "rectangle"
  | "risingChannel" | "fallingChannel" | "risingWedge" | "fallingWedge"
  | "bullFlag" | "bearFlag" | "bullPennant" | "bearPennant" | "cupAndHandle";

export interface PatternPoint {
  role: string;
  index: number;
  price: number;
}

/** A straight line between two bars, for drawing (and evaluating sloped triggers). */
export interface PatternLine {
  role: "upper" | "lower" | "neckline";
  fromIndex: number;
  fromPrice: number;
  toIndex: number;
  toPrice: number;
}

export interface PatternMatch {
  name: PatternName;
  bias: "bullish" | "bearish" | "neutral";
  status: "forming" | "confirmed" | "failed";
  startIndex: number;
  points: PatternPoint[];
  lines: PatternLine[];
  /** The level a close must clear to confirm: at the breakout bar if there was one, else at the evaluation bar. */
  trigger: number;
  /** The bar whose close confirmed or failed the pattern. */
  breakoutIndex: number | null;
  direction: "up" | "down" | null;
  /** The first bar at which this status could be known (all swings confirmed, the deciding close printed). */
  knownIndex: number;
  /** Volume on the deciding bar ÷ the average of the 20 sessions before it. */
  volumeRatio: number | null;
  volumeConfirmed: boolean | null;
  /** Measured move from the trigger; null for a neutral shape that has not broken out. */
  target: number | null;
  /** A close beyond this level voids the pattern. */
  invalidation: number | null;
  /** The numbers the rules were checked on (depths in %, lengths in bars). */
  measures: Record<string, number>;
}

export interface PatternOptions {
  /** Fractal size of the swing points (default 3 bars on each side, as on StockScans' daily charts). */
  left?: number;
  right?: number;
  /** A pattern still forming is dropped once its last swing is older than this many bars (default 60). */
  maxAgeBars?: number;
  /** A confirmed or failed pattern is reported for this many bars after its deciding close (default 10). */
  recentBars?: number;
  /** Volume ratio that confirms a breakout (default 1.5; cup and handle uses 1.4, O'Neil's rule). */
  volumeMultiple?: number;
}

interface Ctx {
  bars: readonly PriceBar[];
  t: number;
  highs: Swing[];
  lows: Swing[];
  swings: Swing[];
  atr: number;
  rv: Series;
  o: Required<PatternOptions>;
}

const DOUBLE = { minSpacing: 10, maxSpacing: 150, tolerancePct: 3, minDepthPct: 3, minDepthAtr: 1.5, priorBars: 60 };
const HS = { maxSpan: 120, minSymmetry: 0.4, maxSymmetry: 2.5, minHeightPct: 3, minHeightAtr: 2, priorBars: 60 };
const TWO_LINE = { maxSpan: 120, minSpan: 15, minTouches: 5, flatAtr: 0.75, touchAtr: 0.5, insideAtr: 0.25, contraction: 0.75 };
const FLAG = { poleMaxBars: 15, poleMinPct: 8, minBody: 5, maxBody: 20, maxRetrace: 0.5 };
const CUP = { minLength: 30, maxLength: 325, rimTolerancePct: 5, minDepthPct: 12, maxDepthPct: 35, minHandle: 5, maxHandle: 25, maxHandlePct: 15, volumeMultiple: 1.4 };

// ---------------------------------------------------------------- helpers

function extreme(bars: readonly PriceBar[], from: number, to: number, kind: "high" | "low"): PatternPoint | null {
  let best: PatternPoint | null = null;
  for (let k = Math.max(0, from); k <= to; k++) {
    const p = bars[k]![kind];
    if (!best || (kind === "high" ? p > best.price : p < best.price)) best = { role: kind, index: k, price: p };
  }
  return best;
}

const avgVolume = (bars: readonly PriceBar[], from: number, to: number) => {
  let s = 0;
  for (let k = from; k <= to; k++) s += bars[k]!.volume;
  return to >= from ? s / (to - from + 1) : 0;
};

/** Least-squares line through points. */
function fit(points: ReadonlyArray<{ index: number; price: number }>): { slope: number; at: (x: number) => number } {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.index, 0) / n;
  const my = points.reduce((s, p) => s + p.price, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (const p of points) {
    sxy += (p.index - mx) * (p.price - my);
    sxx += (p.index - mx) ** 2;
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  return { slope, at: (x) => my + slope * (x - mx) };
}

const line = (role: PatternLine["role"], f: (x: number) => number, from: number, to: number): PatternLine => ({
  role, fromIndex: from, fromPrice: f(from), toIndex: to, toPrice: f(to),
});

/** First close after `from` that crosses `up` (above) or `down` (below), each given as a level per bar. */
function firstCross(c: Ctx, from: number, up: ((k: number) => number) | null, down: ((k: number) => number) | null) {
  for (let k = from + 1; k <= c.t; k++) {
    const close = c.bars[k]!.close;
    if (up && close > up(k)) return { index: k, dir: "up" as const };
    if (down && close < down(k)) return { index: k, dir: "down" as const };
  }
  return null;
}

/** Fills the shared fields and applies the reporting window. */
function finish(
  c: Ctx,
  m: Omit<PatternMatch, "status" | "knownIndex" | "volumeRatio" | "volumeConfirmed" | "breakoutIndex" | "direction">,
  lastSwing: Swing,
  cross: { index: number; dir: "up" | "down" } | null,
  confirmDir: "up" | "down" | "either",
  volumeMultiple = c.o.volumeMultiple,
): PatternMatch | null {
  if (!cross) {
    if (c.t - lastSwing.index > c.o.maxAgeBars) return null;
    return { ...m, status: "forming", breakoutIndex: null, direction: null, knownIndex: lastSwing.confirmedIndex, volumeRatio: null, volumeConfirmed: null };
  }
  if (c.t - cross.index > c.o.recentBars) return null;
  const ok = confirmDir === "either" || cross.dir === confirmDir;
  const r = c.rv[cross.index] ?? null;
  return {
    ...m,
    status: ok ? "confirmed" : "failed",
    breakoutIndex: cross.index,
    direction: cross.dir,
    knownIndex: Math.max(cross.index, lastSwing.confirmedIndex),
    volumeRatio: r,
    volumeConfirmed: r == null ? null : r >= volumeMultiple,
  };
}

/**
 * Candidates for a pattern's last key swing, most recent first: the last few swings of a type that no later swing
 * of that type has exceeded. A minor swing inside a pattern (a bounce in a handle) does not hide the real one.
 */
function lastExtremes(list: readonly Swing[], top: boolean, maxBack = 3): Swing[] {
  const out: Swing[] = [];
  let best: number | null = null;
  for (let k = list.length - 1; k >= 0 && out.length < maxBack; k--) {
    const s = list[k]!;
    if (best === null || (top ? s.price > best : s.price < best)) {
      out.push(s);
      best = s.price;
    }
  }
  return out;
}

// ---------------------------------------------------------------- double top / bottom

function double(c: Ctx, top: boolean): PatternMatch | null {
  const list = top ? c.highs : c.lows;
  for (const p2 of lastExtremes(list, top)) {
    const m = doubleAt(c, top, list, list.indexOf(p2));
    if (m) return m;
  }
  return null;
}

function doubleAt(c: Ctx, top: boolean, list: readonly Swing[], i2: number): PatternMatch | null {
  const { bars } = c;
  const p2 = list[i2]!;
  const worse = (x: number, y: number) => (top ? x > y : x < y); // further from the neckline
  for (let k = i2 - 1; k >= 0; k--) {
    const p1 = list[k]!;
    const spacing = p2.index - p1.index;
    if (spacing < DOUBLE.minSpacing) continue;
    if (spacing > DOUBLE.maxSpacing) break;
    if ((Math.abs(p1.price - p2.price) / Math.max(p1.price, p2.price)) * 100 > DOUBLE.tolerancePct) continue;
    const inner = top ? Math.min(p1.price, p2.price) : Math.max(p1.price, p2.price);
    if (list.slice(k + 1, i2).some((s) => worse(s.price, inner))) continue; // the two must be the extremes
    const neck = extreme(bars, p1.index + 1, p2.index - 1, top ? "low" : "high");
    if (!neck || p1.index < 5) continue;
    const depth = Math.abs(inner - neck.price);
    const depthPct = (depth / Math.max(inner, neck.price)) * 100;
    if (depthPct < DOUBLE.minDepthPct || depth < DOUBLE.minDepthAtr * c.atr) continue;
    // the move into the first peak (trough) started beyond the neckline: a reversal needs a trend to reverse
    const prior = extreme(bars, p1.index - DOUBLE.priorBars, p1.index - 1, top ? "low" : "high");
    if (!prior || (top ? prior.price > neck.price : prior.price < neck.price)) continue;
    const outer = top ? Math.max(p1.price, p2.price) : Math.min(p1.price, p2.price);
    const cross = top ? firstCross(c, p2.index, () => outer, () => neck.price) : firstCross(c, p2.index, () => neck.price, () => outer);
    const height = Math.abs(outer - neck.price);
    return finish(c, {
      name: top ? "doubleTop" : "doubleBottom",
      bias: top ? "bearish" : "bullish",
      startIndex: p1.index,
      points: [
        { role: top ? "firstTop" : "firstBottom", index: p1.index, price: p1.price },
        { ...neck, role: "neckline" },
        { role: top ? "secondTop" : "secondBottom", index: p2.index, price: p2.price },
      ],
      lines: [line("neckline", () => neck.price, p1.index, c.t)],
      trigger: neck.price,
      target: top ? neck.price - height : neck.price + height,
      invalidation: outer,
      measures: { spacingBars: spacing, peakDifferencePct: (Math.abs(p1.price - p2.price) / Math.max(p1.price, p2.price)) * 100, depthPct },
    }, p2, cross, top ? "down" : "up");
  }
  return null;
}

// ---------------------------------------------------------------- head and shoulders

function headAndShoulders(c: Ctx, inverse: boolean): PatternMatch | null {
  const list = inverse ? c.lows : c.highs;
  // the right shoulder is the last swing high, or an earlier one if only lower swing highs followed it
  for (const rs of lastExtremes(list, !inverse)) {
    const m = headAndShouldersAt(c, inverse, list, rs);
    if (m) return m;
  }
  return null;
}

function headAndShouldersAt(c: Ctx, inverse: boolean, list: readonly Swing[], rs: Swing): PatternMatch | null {
  const { bars } = c;
  const beyond = (x: number, y: number) => (inverse ? x < y : x > y); // further from the neckline
  const before = list.filter((s) => s.index < rs.index && s.index >= rs.index - HS.maxSpan);
  if (before.length < 2) return null;
  const head = before.reduce((a, b) => (beyond(b.price, a.price) ? b : a));
  if (!beyond(head.price, rs.price)) return null;
  if (list.some((s) => s.index > head.index && s.index < rs.index && beyond(s.price, rs.price))) return null;
  const span = rs.index - head.index;
  const lsCandidates = list.filter((s) => s.index <= head.index - span * HS.minSymmetry && s.index >= head.index - span * HS.maxSymmetry);
  if (lsCandidates.length === 0) return null;
  const ls = lsCandidates.reduce((a, b) => (beyond(b.price, a.price) ? b : a));
  if (!beyond(head.price, ls.price)) return null;
  if (list.some((s) => s.index > ls.index && s.index < head.index && beyond(s.price, head.price))) return null;
  const kind = inverse ? "high" : "low";
  const t1 = extreme(bars, ls.index + 1, head.index - 1, kind);
  const t2 = extreme(bars, head.index + 1, rs.index - 1, kind);
  if (!t1 || !t2 || t1.index === t2.index) return null;
  const neck = (x: number) => t1.price + ((t2.price - t1.price) * (x - t1.index)) / (t2.index - t1.index);
  const height = Math.abs(head.price - neck(head.index));
  if ((height / head.price) * 100 < HS.minHeightPct || height < HS.minHeightAtr * c.atr) return null;
  const above = (s: Swing) => Math.abs(s.price - neck(s.index)) * (beyond(s.price, neck(s.index)) ? 1 : -1);
  if (above(ls) < 0.25 * height || above(rs) < 0.25 * height) return null; // shoulders clearly beyond the neckline
  if (Math.abs(ls.price - rs.price) > 0.5 * height) return null; // shoulders of similar height
  if (Math.min(Math.abs(head.price - ls.price), Math.abs(head.price - rs.price)) < 0.25 * height) return null; // a distinct head
  if (Math.abs(t2.price - t1.price) > 0.5 * height) return null; // neckline not too steep
  const prior = extreme(bars, ls.index - HS.priorBars, ls.index - 1, inverse ? "high" : "low");
  if (!prior || (inverse ? prior.price < neck(ls.index) : prior.price > neck(ls.index))) return null;
  const cross = inverse
    ? firstCross(c, rs.index, (k) => neck(k), () => head.price)
    : firstCross(c, rs.index, () => head.price, (k) => neck(k));
  const at = cross ? cross.index : c.t;
  return finish(c, {
    name: inverse ? "inverseHeadAndShoulders" : "headAndShoulders",
    bias: inverse ? "bullish" : "bearish",
    startIndex: ls.index,
    points: [
      { role: "leftShoulder", index: ls.index, price: ls.price },
      { ...t1, role: "neckline1" },
      { role: "head", index: head.index, price: head.price },
      { ...t2, role: "neckline2" },
      { role: "rightShoulder", index: rs.index, price: rs.price },
    ],
    lines: [line("neckline", neck, t1.index, c.t)],
    trigger: neck(at),
    target: inverse ? neck(at) + height : neck(at) - height,
    invalidation: rs.price,
    measures: { heightPct: (height / head.price) * 100, symmetry: span / (head.index - ls.index), lengthBars: rs.index - ls.index },
  }, rs, cross, inverse ? "up" : "down");
}

// ---------------------------------------------------------------- triangles, wedges, channels, rectangles

function twoLine(c: Ctx): PatternMatch | null {
  const { bars } = c;
  const recent = c.swings.filter((s) => s.index >= c.t - TWO_LINE.maxSpan);
  for (let k = Math.min(6, recent.length); k >= TWO_LINE.minTouches; k--) {
    const set = recent.slice(-k);
    const hi = set.filter((s) => s.type === "high");
    const lo = set.filter((s) => s.type === "low");
    if (hi.length < 2 || lo.length < 2) continue;
    const start = set[0]!.index;
    const last = set.at(-1)!;
    if (last.index - start < TWO_LINE.minSpan) continue;
    const up = fit(hi);
    const dn = fit(lo);
    const tol = TWO_LINE.touchAtr * c.atr;
    if (hi.some((s) => Math.abs(s.price - up.at(s.index)) > tol) || lo.some((s) => Math.abs(s.price - dn.at(s.index)) > tol)) continue;
    const w0 = up.at(start) - dn.at(start);
    const w1 = up.at(last.index) - dn.at(last.index);
    if (!(w0 > 0 && w1 > 0)) continue;
    const inside = TWO_LINE.insideAtr * c.atr;
    let contained = true;
    for (let j = start; j <= last.index && contained; j++) {
      const cl = bars[j]!.close;
      if (cl > up.at(j) + inside || cl < dn.at(j) - inside) contained = false;
    }
    if (!contained) continue;
    const spanBars = last.index - start;
    const dir = (slope: number) => {
      const move = (slope * spanBars) / c.atr;
      return move > TWO_LINE.flatAtr ? 1 : move < -TWO_LINE.flatAtr ? -1 : 0;
    };
    const [du, dl] = [dir(up.slope), dir(dn.slope)];
    const converging = w1 < w0 * TWO_LINE.contraction;
    const parallel = !converging && w1 <= w0 / TWO_LINE.contraction;
    let name: PatternName | null = null;
    let bias: PatternMatch["bias"] = "neutral";
    if (converging && du === 0 && dl === 1) [name, bias] = ["ascendingTriangle", "bullish"];
    else if (converging && du === -1 && dl === 0) [name, bias] = ["descendingTriangle", "bearish"];
    else if (converging && du === -1 && dl === 1) name = "symmetricalTriangle";
    else if (converging && du === 1 && dl === 1) [name, bias] = ["risingWedge", "bearish"];
    else if (converging && du === -1 && dl === -1) [name, bias] = ["fallingWedge", "bullish"];
    else if (parallel && du === 0 && dl === 0) name = "rectangle";
    else if (parallel && du === 1 && dl === 1) name = "risingChannel";
    else if (parallel && du === -1 && dl === -1) name = "fallingChannel";
    if (!name) continue;
    // converging lines meet at the apex; a shape that reaches it without a break has failed
    const apex = converging && up.slope !== dn.slope ? (dn.at(0) - up.at(0)) / (up.slope - dn.slope) : Infinity;
    let cross = firstCross(c, last.index, (j) => up.at(j), (j) => dn.at(j));
    if (cross && cross.index > apex) cross = null;
    if (!cross && c.t > apex) return null;
    const confirmDir = bias === "bullish" ? "up" : bias === "bearish" ? "down" : "either";
    const at = cross ? cross.index : c.t;
    const brokeUp = cross?.dir === "up";
    const m = finish(c, {
      name,
      bias: bias === "neutral" && cross ? (brokeUp ? "bullish" : "bearish") : bias,
      startIndex: start,
      points: set.map((s) => ({ role: s.type === "high" ? "upperTouch" : "lowerTouch", index: s.index, price: s.price })),
      lines: [line("upper", up.at, start, Math.min(c.t, Number.isFinite(apex) ? Math.floor(apex) : c.t)), line("lower", dn.at, start, Math.min(c.t, Number.isFinite(apex) ? Math.floor(apex) : c.t))],
      trigger: bias === "bearish" ? dn.at(at) : up.at(at),
      target: !cross && bias === "neutral" ? null : (cross ? brokeUp : bias === "bullish") ? up.at(at) + w0 : dn.at(at) - w0,
      invalidation: cross ? (brokeUp ? dn.at(at) : up.at(at)) : bias === "bearish" ? up.at(at) : dn.at(at),
      measures: { lengthBars: spanBars, heightPct: (w0 / up.at(start)) * 100, contraction: w1 / w0, touches: k },
    }, last, cross, confirmDir);
    return m;
  }
  return null;
}

// ---------------------------------------------------------------- flags and pennants

function flag(c: Ctx, bull: boolean): PatternMatch | null {
  const { bars } = c;
  const recent = (bull ? c.highs : c.lows).filter((s) => s.index >= c.t - FLAG.maxBody - 1);
  if (recent.length === 0) return null;
  const top = recent.reduce((a, b) => (bull ? (b.price > a.price ? b : a) : b.price < a.price ? b : a));
  const base = extreme(bars, top.index - FLAG.poleMaxBars, top.index - 1, bull ? "low" : "high");
  if (!base) return null;
  const pole = Math.abs(top.price - base.price);
  const poleMove = (pole / base.price) * 100;
  if (poleMove < FLAG.poleMinPct) return null;
  // the body runs from the pole's end to the breakout (or today); the breakout is the first close beyond every
  // bar of the body, once the body has lasted `minBody` sessions
  let cross: { index: number; dir: "up" | "down" } | null = null;
  let edge = bull ? -Infinity : Infinity;
  for (let k = top.index + 1; k <= Math.min(c.t, top.index + FLAG.maxBody + 1); k++) {
    const cl = bars[k]!.close;
    if (k - top.index > FLAG.minBody && (bull ? cl > edge : cl < edge)) {
      cross = { index: k, dir: bull ? "up" : "down" };
      break;
    }
    edge = bull ? Math.max(edge, bars[k]!.high) : Math.min(edge, bars[k]!.low);
  }
  const end = cross ? cross.index - 1 : c.t;
  const bodyLen = end - top.index;
  if (bodyLen < FLAG.minBody || (!cross && bodyLen > FLAG.maxBody)) return null;
  const body = bars.slice(top.index, end + 1);
  // a body that gives back more than half the pole is not a flag (a close beyond that level ends it)
  const failLevel = bull ? top.price - FLAG.maxRetrace * pole : top.price + FLAG.maxRetrace * pole;
  const retrace = bull ? top.price - Math.min(...body.map((b) => b.low)) : Math.max(...body.map((b) => b.high)) - top.price;
  if (retrace > FLAG.maxRetrace * pole) return null;
  // the body drifts against the pole or sideways (a flag), or contracts (a pennant); moving with the pole, it
  // is a continuation of the move, not a pause
  const inner = body.slice(1);
  const drift = (fit(inner.map((b, j) => ({ index: top.index + 1 + j, price: b.close }))).slope * bodyLen) / c.atr;
  if (bull ? drift > 1 : drift < -1) return null;
  const half = Math.floor(inner.length / 2);
  const range = (xs: readonly PriceBar[]) => Math.max(...xs.map((b) => b.high)) - Math.min(...xs.map((b) => b.low));
  const pennant = range(inner.slice(half)) <= 0.6 * range(inner.slice(0, half)) && Math.abs(drift) <= 1;
  const hiFit = fit(body.map((b, j) => ({ index: top.index + j, price: b.high })));
  const loFit = fit(inner.map((b, j) => ({ index: top.index + 1 + j, price: b.low })));
  // volume should dry up in the body compared with the pole
  const poleVol = avgVolume(bars, base.index, top.index);
  const bodyVol = avgVolume(bars, top.index + 1, end);
  if (!(bodyVol <= poleVol)) return null;
  const name: PatternName = bull ? (pennant ? "bullPennant" : "bullFlag") : pennant ? "bearPennant" : "bearFlag";
  return finish(c, {
    name,
    bias: bull ? "bullish" : "bearish",
    startIndex: base.index,
    points: [
      { ...base, role: "poleStart" },
      { role: "poleEnd", index: top.index, price: top.price },
    ],
    lines: [line("upper", hiFit.at, top.index, end), line("lower", loFit.at, top.index, end)],
    trigger: edge,
    target: bull ? edge + pole : edge - pole,
    invalidation: failLevel,
    measures: { poleMovePct: poleMove, poleBars: top.index - base.index, bodyBars: bodyLen, retracePct: (retrace / pole) * 100, driftAtr: drift, bodyVolumeRatio: poleVol > 0 ? bodyVol / poleVol : 0 },
  }, top, cross, bull ? "up" : "down");
}

// ---------------------------------------------------------------- cup and handle

function cupAndHandle(c: Ctx): PatternMatch | null {
  const { bars } = c;
  // the right rim: the highest swing high recent enough to have a handle after it (a bounce inside the
  // handle is a lower swing high and does not replace it)
  const recent = c.highs.filter((s) => s.index >= c.t - CUP.maxHandle - 1);
  if (recent.length === 0) return null;
  const r = recent.reduce((a, b) => (b.price > a.price ? b : a));
  for (let k = c.highs.indexOf(r) - 1; k >= 0; k--) {
    const l = c.highs[k]!;
    const length = r.index - l.index;
    if (length < CUP.minLength) continue;
    if (length > CUP.maxLength) break;
    if ((Math.abs(r.price - l.price) / l.price) * 100 > CUP.rimTolerancePct) continue;
    const inner = extreme(bars, l.index + 1, r.index - 1, "high");
    if (!inner || inner.price > Math.max(l.price, r.price)) continue; // the rims are the cup's highest points
    const bottom = extreme(bars, l.index + 1, r.index - 1, "low")!;
    const depthPct = ((l.price - bottom.price) / l.price) * 100;
    if (depthPct < CUP.minDepthPct || depthPct > CUP.maxDepthPct) continue;
    // rounded, not a V: the low sits in the middle 60% of the cup, and the price spends at least 40% of the
    // cup's sessions in its lowest third
    const pos = (bottom.index - l.index) / length;
    let nearBottom = 0;
    const third = bottom.price + (l.price - bottom.price) / 3;
    for (let j = l.index + 1; j < r.index; j++) if (bars[j]!.low <= third) nearBottom++;
    const bottomShare = nearBottom / (length - 1);
    if (pos < 0.2 || pos > 0.8 || bottomShare < 0.4) continue; // a V spends about a third of its time there, a U more
    // the handle: a pullback after the right rim, in the upper half of the cup
    const cross0 = firstCross(c, r.index, () => r.price, null);
    const end = cross0 ? cross0.index - 1 : c.t;
    const handleLen = end - r.index;
    if (handleLen < CUP.minHandle || (!cross0 && handleLen > CUP.maxHandle)) continue;
    // the handle stays in the upper half of the cup and dips at most 15%; deeper, it is not a handle
    const handleLow = extreme(bars, r.index + 1, end, "low")!;
    const floor = Math.max(r.price - 0.5 * (r.price - bottom.price), r.price * (1 - CUP.maxHandlePct / 100));
    if (handleLow.price < floor) return null;
    const cross = cross0;
    return finish(c, {
      name: "cupAndHandle",
      bias: "bullish",
      startIndex: l.index,
      points: [
        { role: "leftRim", index: l.index, price: l.price },
        { ...bottom, role: "cupBottom" },
        { role: "rightRim", index: r.index, price: r.price },
        { ...handleLow, role: "handleLow" },
      ],
      lines: [line("upper", () => r.price, l.index, c.t)],
      trigger: r.price,
      target: r.price + (r.price - bottom.price),
      invalidation: floor,
      measures: { cupBars: length, depthPct, handleBars: handleLen, handleDepthPct: ((r.price - handleLow.price) / r.price) * 100, bottomShare },
    }, r, cross, "up", CUP.volumeMultiple);
  }
  return null;
}

// ---------------------------------------------------------------- entry points

export interface PatternInputs {
  /** Pivots from findPivots(bars, left, right), to avoid recomputing in a scan. */
  pivots?: readonly Swing[];
  /** atr(…, 14) on the same bars. */
  atr?: Series;
  /** relativeVolume(volume, 20) on the same bars. */
  relativeVolume?: Series;
}

const defaults = (o: PatternOptions): Required<PatternOptions> => ({
  left: o.left ?? 3, right: o.right ?? 3, maxAgeBars: o.maxAgeBars ?? 60, recentBars: o.recentBars ?? 10, volumeMultiple: o.volumeMultiple ?? 1.5,
});

/** Every pattern present at bar `asOf` (default: the last bar), as it could be seen then. */
export function detectPatterns(bars: readonly PriceBar[], opts: PatternOptions & PatternInputs & { asOf?: number } = {}): PatternMatch[] {
  const t = opts.asOf ?? bars.length - 1;
  if (t < 0 || t >= bars.length) return [];
  const o = defaults(opts);
  const a = (opts.atr ?? atrSeries(bars.map((b) => b.high), bars.map((b) => b.low), bars.map((b) => b.close), 14))[t];
  if (a == null || !(a > 0)) return []; // too little history, or no movement at all
  const swings = swingsAsOf(opts.pivots ?? findPivots(bars, o.left, o.right), t);
  const c: Ctx = {
    bars, t, swings, atr: a, o,
    highs: swings.filter((s) => s.type === "high"),
    lows: swings.filter((s) => s.type === "low"),
    rv: opts.relativeVolume ?? relativeVolume(bars.map((b) => b.volume), 20),
  };
  return [
    double(c, true), double(c, false), headAndShoulders(c, false), headAndShoulders(c, true),
    twoLine(c), flag(c, true), flag(c, false), cupAndHandle(c),
  ].filter((m): m is PatternMatch => m !== null);
}

/**
 * Every confirmed pattern in a history, reported at the bar it became known: what a backtest may act on.
 * Patterns are deduplicated by name, start and breakout bar.
 */
export function patternEvents(bars: readonly PriceBar[], opts: PatternOptions = {}): PatternMatch[] {
  const o = defaults(opts);
  const inputs: PatternInputs = {
    pivots: findPivots(bars, o.left, o.right),
    atr: atrSeries(bars.map((b) => b.high), bars.map((b) => b.low), bars.map((b) => b.close), 14),
    relativeVolume: relativeVolume(bars.map((b) => b.volume), 20),
  };
  const seen = new Set<string>();
  const out: PatternMatch[] = [];
  for (let t = 0; t < bars.length; t++) {
    for (const m of detectPatterns(bars, { ...o, ...inputs, asOf: t })) {
      if (m.status !== "confirmed") continue;
      const key = `${m.name}|${m.startIndex}|${m.breakoutIndex}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(m);
    }
  }
  return out;
}
