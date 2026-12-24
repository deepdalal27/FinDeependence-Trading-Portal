/**
 * Signals (Phase 5): a recommendation per horizon from a stock's composite score (Phase 4b), with an entry zone,
 * a stop, two targets, the risk/reward, the holding period, invalidation conditions and an explanation that keeps
 * facts, calculations, assumptions and the model's opinion apart.
 *
 * Long-only, for a read-only / paper-trading platform: BUY and STRONG BUY are entries; HOLD, REDUCE and SELL speak
 * to someone who already holds the stock (no short selling); AVOID means a hard filter rules the stock out;
 * INSUFFICIENT DATA means the evidence needed is missing. Intraday is not supported: the stored data is daily.
 *
 * Every threshold is a starting hypothesis to be validated in Phase 6. Confidence is the model's own measure of how
 * complete and consistent its evidence is, not a probability of profit.
 */
import type { RegimeReport } from "../regime/market.js";
import type { SectorStrength } from "../regime/sectors.js";
import { COMPONENT_LABELS, HORIZON_LABELS, type ComponentKey, type Horizon, type StockScore } from "../scoring/score.js";
import { isNum } from "../series.js";

export type Recommendation = "STRONG_BUY" | "BUY" | "HOLD" | "REDUCE" | "SELL" | "AVOID" | "INSUFFICIENT_DATA";
export const RECOMMENDATION_LABELS: Record<Recommendation, string> = {
  STRONG_BUY: "Strong buy", BUY: "Buy", HOLD: "Hold", REDUCE: "Reduce", SELL: "Sell", AVOID: "Avoid", INSUFFICIENT_DATA: "Insufficient data",
};

export interface HorizonSignalConfig {
  /** Composite at or above which the base call is STRONG BUY, BUY, HOLD, REDUCE; below `reduce`, SELL. */
  strongBuy: number;
  buy: number;
  hold: number;
  reduce: number;
  /** Trend component a BUY needs (STRONG BUY: `strongBuyTrend`). */
  buyTrend: number;
  strongBuyTrend: number;
  /** Entry zone: from `pullbackAtr` ATRs below the close (or the nearest support above that) to `chaseAtr` above. */
  pullbackAtr: number;
  chaseAtr: number;
  /** A resistance or the 52-week high within this many ATRs above the close is a breakout trigger, not a target:
   * the entry is then a daily close above it. */
  breakoutAtr: number;
  /** Stop: at most `maxStopAtr` ATRs below the entry, at least `minStopAtr`; under a support when one fits. */
  maxStopAtr: number;
  minStopAtr: number;
  /** Targets when no resistance is in the way: this many times the risk above the entry. */
  target1R: number;
  target2R: number;
  /** Reward to the first target, in multiples of the risk, that a BUY needs. */
  minRewardRisk: number;
  holding: string;
  /** Sessions after which an entry that has not reached the first target is reviewed. */
  timeStopSessions: number;
}

export const DEFAULT_SIGNAL_CONFIG = {
  horizons: {
    SWING: {
      strongBuy: 75, buy: 62, hold: 45, reduce: 35, buyTrend: 50, strongBuyTrend: 65,
      pullbackAtr: 0.5, chaseAtr: 0.25, breakoutAtr: 1, maxStopAtr: 2, minStopAtr: 1, target1R: 1.5, target2R: 3, minRewardRisk: 1.5,
      holding: "2–15 sessions", timeStopSessions: 15,
    },
    POSITIONAL: {
      strongBuy: 75, buy: 62, hold: 45, reduce: 35, buyTrend: 55, strongBuyTrend: 70,
      pullbackAtr: 1, chaseAtr: 0.25, breakoutAtr: 1.5, maxStopAtr: 3, minStopAtr: 1.5, target1R: 2, target2R: 4, minRewardRisk: 1.5,
      holding: "2–12 weeks", timeStopSessions: 60,
    },
    INVESTMENT: {
      strongBuy: 75, buy: 62, hold: 45, reduce: 35, buyTrend: 40, strongBuyTrend: 55,
      pullbackAtr: 2, chaseAtr: 0.5, breakoutAtr: 3, maxStopAtr: 6, minStopAtr: 3, target1R: 2, target2R: 4, minRewardRisk: 1.5,
      holding: "6–24 months", timeStopSessions: 500,
    },
  } as Record<Horizon, HorizonSignalConfig>,
  /** Model confidence a STRONG BUY needs. */
  strongBuyConfidence: 60,
  /** A support or resistance within this many ATRs of a computed price is used instead (stop under it, target at it). */
  bufferAtr: 0.25,
};
export type SignalConfig = typeof DEFAULT_SIGNAL_CONFIG;

export interface Factor {
  component: ComponentKey;
  rule: string;
  label: string;
  detail: string;
}

export interface TradePlan {
  /** PULLBACK: buy within the zone around the last close. BREAKOUT: buy only on a daily close above `entry`, a
   * resistance or the 52-week high just overhead. HOLDING: no entry; the stop and levels for a position already
   * held, measured from the last close (the zone is just the close). */
  entryType: "PULLBACK" | "BREAKOUT" | "HOLDING";
  /** Last close (adjusted for splits and bonuses). */
  reference: number;
  /** The planned entry the risk and reward are measured from: the last close, or the breakout level. */
  entry: number;
  entryLow: number;
  entryHigh: number;
  stop: number;
  /** How the stop was set. */
  stopBasis: string;
  target1: number;
  target1Basis: string;
  target2: number;
  target2Basis: string;
  /** Risk per share from the planned entry to the stop, and as a percent of the entry. */
  risk: number;
  riskPct: number;
  /** Reward to each target ÷ risk, from the planned entry. */
  rewardRisk1: number;
  rewardRisk2: number;
  /** The largest opening gap down in the last year, and whether one like it would open below the stop. */
  gapRisk: string | null;
}

export interface Signal {
  symbol: string;
  horizon: Horizon;
  /** The session the signal is for, and the stock's own last bar (they differ only for stale data). */
  date: string;
  barDate: string | null;
  /** CURRENT: built on the session's close; STALE: the stock has no close on it (the call is then INSUFFICIENT DATA). */
  freshness: "CURRENT" | "STALE";
  sector: string | null;
  capCategory: string | null;
  recommendation: Recommendation;
  composite: number | null;
  /** Component scores behind the composite (null: not available), to explain later changes. */
  components: Record<ComponentKey, number | null>;
  /** The market regime label on the session. */
  regime: string | null;
  /** 0–100: coverage of the evidence × (agreement of the components, distance from the nearest band boundary).
   * The model's own measure, not a probability. */
  confidence: number | null;
  /** Entry, stop and targets: for BUY and STRONG BUY an entry plan; for HOLD and REDUCE the holder's stop and the
   * levels above, from the last close (entryType HOLDING, no entry); none for SELL, AVOID and INSUFFICIENT DATA. */
  plan: TradePlan | null;
  holding: string;
  /** One-paragraph thesis in plain words. */
  thesis: string;
  /** Why the recommendation is what it is, including every step that capped or lowered it. */
  reasons: string[];
  /** Conditions under which the call no longer stands. */
  invalidation: string[];
  bullish: Factor[];
  bearish: Factor[];
  assessments: { technical: string; fundamental: string; volume: string; regime: string };
  explanation: { facts: string[]; calculations: string[]; assumptions: string[]; opinion: string };
}

const f2 = (x: number) => x.toFixed(2);
const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
const f0 = (x: number) => x.toFixed(0);
const inr = (x: number) => `₹${x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const rank: Record<Recommendation, number> = { SELL: 0, REDUCE: 1, HOLD: 2, BUY: 3, STRONG_BUY: 4, AVOID: -1, INSUFFICIENT_DATA: -2 };

function baseCall(c: number, h: HorizonSignalConfig): Recommendation {
  return c >= h.strongBuy ? "STRONG_BUY" : c >= h.buy ? "BUY" : c >= h.hold ? "HOLD" : c >= h.reduce ? "REDUCE" : "SELL";
}

/** Distance of the composite from the nearest band boundary, as a 0–1 margin (10 points or more: 1). */
function margin(c: number, h: HorizonSignalConfig): number {
  const d = Math.min(...[h.strongBuy, h.buy, h.hold, h.reduce].map((t) => Math.abs(c - t)));
  return Math.min(1, d / 10);
}

/** Points from 50 at which a component counts fully for (or, for a hold, against) the call's direction. */
const FULL_AGREEMENT = 25;

/**
 * Model confidence, 0–100: coverage × (60% agreement + 40% margin). Coverage is the share of the horizon's weight
 * that had data, so missing evidence caps the confidence. Agreement is graded: a component counts fully when it is
 * 25 points or more on the call's side of 50 (for a hold, when it sits at 50) and not at all on the other side.
 * Margin is the composite's distance from the nearest band boundary, full at 10 points.
 */
function confidenceOf(score: StockScore, horizon: Horizon, call: Recommendation, c: number, h: HorizonSignalConfig): number {
  const weights = score.horizons[horizon].weights;
  const bullishCall = call === "BUY" || call === "STRONG_BUY";
  const bearishCall = call === "SELL" || call === "REDUCE";
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  let agree = 0, total = 0;
  for (const [k, w] of Object.entries(weights) as Array<[ComponentKey, number]>) {
    const s = score.components[k].score;
    if (s == null || !w) continue;
    total += w;
    agree += w * clamp(bullishCall ? (s - 50) / FULL_AGREEMENT : bearishCall ? (50 - s) / FULL_AGREEMENT : 1 - Math.abs(s - 50) / FULL_AGREEMENT);
  }
  const agreement = total > 0 ? agree / total : 0;
  return Math.round(100 * score.horizons[horizon].coverage * (0.6 * agreement + 0.4 * margin(c, h)));
}

/** Rules that scored well (bullish) or badly (bearish), heaviest components first. */
function factors(score: StockScore, horizon: Horizon, max = 6): { bullish: Factor[]; bearish: Factor[] } {
  const weights = score.horizons[horizon].weights;
  const comps = (Object.keys(weights) as ComponentKey[]).sort((a, b) => (weights[b] ?? 0) - (weights[a] ?? 0));
  const bullish: Factor[] = [], bearish: Factor[] = [];
  for (const k of comps) {
    for (const r of score.components[k].rules) {
      if (r.points == null) continue;
      const fct = { component: k, rule: r.key, label: r.label, detail: r.detail };
      if (r.points >= 0.75) bullish.push(fct);
      else if (r.points <= 0.25) bearish.push(fct);
    }
  }
  return { bullish: bullish.slice(0, max), bearish: bearish.slice(0, max) };
}

/**
 * Entry zone, stop and targets for a long entry, from the ATR and the support and resistance levels (prices
 * adjusted, as the bars). A level just overhead is a breakout trigger; otherwise the entry is around the close.
 * With `holding`, the stop and levels for a position already held, from the last close, with no entry.
 */
export function tradePlan(
  score: StockScore,
  h: HorizonSignalConfig,
  cfg: Pick<SignalConfig, "bufferAtr"> = DEFAULT_SIGNAL_CONFIG,
  opts: { holding?: boolean } = {},
): TradePlan | null {
  const close = score.close;
  const lv = score.levels;
  const atr = lv.atr;
  if (!isNum(close) || !isNum(atr) || atr <= 0) return null;
  const buffer = cfg.bufferAtr * atr;

  // Overhead: clustered resistances and the 52-week high, nearest first.
  const overhead: Array<{ price: number; touches: number; what: string }> = lv.resistances
    .filter((r) => r.price > close)
    .map((r) => ({ ...r, what: `resistance at ${inr(r.price)} (${r.touches} touches)` }));
  if (isNum(lv.high52) && lv.high52 > close && !overhead.some((r) => Math.abs(r.price - lv.high52!) <= buffer)) {
    overhead.push({ price: lv.high52, touches: 1, what: `52-week high ${inr(lv.high52)}` });
  }
  overhead.sort((a, b) => a.price - b.price);

  // A level within `breakoutAtr` ATRs is the trigger: buy on a close above it, not under it.
  const trigger = opts.holding ? null : (overhead.find((r) => r.price - close <= h.breakoutAtr * atr) ?? null);
  const entry = trigger ? trigger.price : close;
  let entryLow: number;
  let entryHigh: number;
  if (opts.holding) {
    entryLow = close;
    entryHigh = close;
  } else if (trigger) {
    entryLow = trigger.price;
    entryHigh = trigger.price + h.chaseAtr * atr;
  } else {
    const pullback = close - h.pullbackAtr * atr;
    const nearSupport = lv.supports.find((x) => x.price < close && x.price >= pullback);
    entryLow = nearSupport ? nearSupport.price : pullback;
    entryHigh = close + h.chaseAtr * atr;
  }

  // Stop: under the highest support that leaves at least `minStopAtr` and at most `maxStopAtr` ATRs below the entry.
  const fits = lv.supports.find((x) => {
    const d = entry - (x.price - buffer);
    return d >= h.minStopAtr * atr && d <= h.maxStopAtr * atr;
  });
  const stop = fits ? fits.price - buffer : entry - h.maxStopAtr * atr;
  const stopBasis = fits
    ? `${f2(cfg.bufferAtr)} ATR under the support at ${inr(fits.price)} (${fits.touches} touches)`
    : `${f2(h.maxStopAtr)} ATR under the entry (no support ${f2(h.minStopAtr)}–${f2(h.maxStopAtr)} ATR below it)`;
  if (!(stop > 0)) return null;
  const risk = entry - stop;

  // Targets: the nearest level above the entry within the measured move, then the next one at least half a risk
  // further within the second; otherwise multiples of the risk.
  const above = overhead.filter((r) => r.price > entry + buffer);
  const r1 = above.find((r) => r.price <= entry + h.target1R * risk) ?? null;
  const target1 = r1 ? r1.price : entry + h.target1R * risk;
  const from = opts.holding ? "the last close" : "the entry";
  const target1Basis = r1 ? r1.what : `${f2(h.target1R)} × risk above ${from} (no resistance before it)`;
  const r2 = above.find((r) => r.price >= target1 + 0.5 * risk && r.price <= entry + h.target2R * risk) ?? null;
  const target2 = r2 ? r2.price : Math.max(entry + h.target2R * risk, target1 + 0.5 * risk);
  const target2Basis = r2 ? r2.what : `${f2(h.target2R)} × risk above ${from}`;

  const gap = lv.worstGapDownPct;
  const gapRisk = !isNum(gap)
    ? null
    : gap >= 0
      ? "no opening gap down in the last year"
      : entry * (1 + gap / 100) < stop
        ? `the largest gap down in a year (${f2(gap)}%) would open below the stop: a stop cannot cap the loss on such a day`
        : `the largest gap down in a year (${f2(gap)}%) would open above the stop`;
  return {
    entryType: opts.holding ? "HOLDING" : trigger ? "BREAKOUT" : "PULLBACK", reference: close, entry, entryLow, entryHigh, stop,
    stopBasis: opts.holding ? stopBasis.replace("under the entry", "under the last close") : stopBasis,
    target1, target1Basis, target2, target2Basis, risk, riskPct: (100 * risk) / entry,
    // Rounded to 6 decimals: a target set at 1.5 × the risk reads 1.5, not 1.4999999999999973.
    rewardRisk1: round6((target1 - entry) / risk), rewardRisk2: round6((target2 - entry) / risk), gapRisk,
  };
}

export interface SignalContext {
  /** The session the signals are for (the market's latest session). */
  asOf: string;
  /** The market regime on that session. */
  regime: RegimeReport | null;
  /** The stock's sector strength (equal-weight composite), when known. */
  sector?: SectorStrength | null;
  config?: SignalConfig;
}

/** One signal per horizon (swing, positional, investment), each from that horizon's composite only. */
export function generateSignals(score: StockScore, ctx: SignalContext): Record<Horizon, Signal> {
  const out = {} as Record<Horizon, Signal>;
  for (const h of ["SWING", "POSITIONAL", "INVESTMENT"] as const) out[h] = signalFor(score, h, ctx);
  return out;
}

export function signalFor(score: StockScore, horizon: Horizon, ctx: SignalContext): Signal {
  const cfg = ctx.config ?? DEFAULT_SIGNAL_CONFIG;
  const h = cfg.horizons[horizon];
  const hs = score.horizons[horizon];
  const c = hs.composite;
  const regime = ctx.regime;
  const reasons: string[] = [];
  const comps = score.components;
  const fct = factors(score, horizon);
  const label = HORIZON_LABELS[horizon];

  const facts = [
    `${score.symbol}: last close ${isNum(score.close) ? inr(score.close) : "n/a"} on ${score.date ?? "n/a"} (NSE bhavcopy, adjusted for splits and bonuses; end of day, not live)`,
    `Sector ${score.sector ?? "not classified"}, size ${score.capCategory ?? "UNKNOWN"} (NSE index membership)`,
    regime ? `Market regime ${regime.label} on ${regime.date}${isNum(regime.score) ? ` (score ${f0(regime.score)})` : ""}` : "Market regime not available",
  ];
  const calculations = (Object.keys(hs.weights) as ComponentKey[]).map((k) => `${COMPONENT_LABELS[k]} ${f0(comps[k].score!)} (weight ${f0(hs.weights[k]!)}%)`);
  if (isNum(c)) calculations.unshift(`${label} composite ${f2(c)} of 100 (coverage ${f0(hs.coverage * 100)}%)`);
  const assumptions = [
    "Weights and thresholds are starting hypotheses, not validated; Phase 6 tests them out of sample",
    "Long only: SELL and REDUCE are for holders; no short selling",
    "Risk/reward is measured from the last close and leaves out brokerage, taxes and slippage",
    ...(comps.fundamentalQuality.score == null ? ["No fundamental data in the automated pipeline: fundamentals are not part of this call"] : []),
  ];
  const assess = {
    technical: `Trend ${fmtScore(comps.trend.score)}, price action ${fmtScore(comps.priceAction.score)}, relative strength ${fmtScore(comps.relativeStrength.score)}, momentum ${fmtScore(comps.momentum.score)}`,
    fundamental: comps.fundamentalQuality.score == null ? (comps.fundamentalQuality.note ?? "not assessed") : `Quality ${fmtScore(comps.fundamentalQuality.score)}, valuation ${fmtScore(comps.valuation.score)}`,
    volume: `Volume ${fmtScore(comps.volume.score)}${comps.volume.rules.find((r) => r.key === "delivery")?.points == null ? "; delivery not assessed" : ""}`,
    regime: `Market ${regime?.label ?? "n/a"}${ctx.sector ? `; sector ${ctx.sector.name}${ctx.sector.rank != null ? ` ranked ${ctx.sector.rank}` : ""}${ctx.sector.quadrant ? `, ${ctx.sector.quadrant.toLowerCase()}` : ""}` : ""}`,
  };
  const base = {
    symbol: score.symbol, horizon, date: ctx.asOf, barDate: score.date, freshness: score.date === ctx.asOf ? ("CURRENT" as const) : ("STALE" as const),
    sector: score.sector, capCategory: score.capCategory, regime: regime?.label ?? null,
    components: Object.fromEntries((Object.keys(comps) as ComponentKey[]).map((k) => [k, comps[k].score])) as Record<ComponentKey, number | null>,
    composite: c, holding: h.holding, bullish: fct.bullish, bearish: fct.bearish, assessments: assess,
  };
  const done = (recommendation: Recommendation, plan: TradePlan | null, confidence: number | null, thesis: string, invalidation: string[]): Signal => ({
    ...base, recommendation, plan, confidence, thesis, reasons, invalidation,
    explanation: { facts, calculations, assumptions, opinion: `${label}: ${RECOMMENDATION_LABELS[recommendation]}. ${thesis}` },
  });

  if (hs.status === "INSUFFICIENT_DATA" || !isNum(c)) {
    reasons.push(...hs.reasons);
    return done("INSUFFICIENT_DATA", null, null, `Not enough evidence for a ${label.toLowerCase()} call: ${hs.reasons.join("; ")}.`, []);
  }
  if (hs.status === "BLOCKED") {
    const failed = score.filters.filter((x) => x.status === "FAIL");
    reasons.push(...failed.map((x) => `${x.label}: failed (${x.detail})`));
    return done("AVOID", null, null, `Ruled out by ${failed.map((x) => x.code.toLowerCase().replace(/_/g, " ")).join(", ")}, whatever the composite (${f2(c)}).`,
      failed.map((x) => `${x.label} passes again`));
  }

  let call = baseCall(c, h);
  const banded = call;
  reasons.push(`Composite ${f2(c)}: ${RECOMMENDATION_LABELS[call].toLowerCase()} band (strong buy ≥ ${h.strongBuy}, buy ≥ ${h.buy}, hold ≥ ${h.hold}, reduce ≥ ${h.reduce})`);
  let heldBack: string | null = null; // why a buy became a hold
  const cap = (to: Recommendation, why: string) => {
    if (rank[call] > rank[to]) {
      reasons.push(`${RECOMMENDATION_LABELS[call]} lowered to ${RECOMMENDATION_LABELS[to].toLowerCase()}: ${why}`);
      if (to === "HOLD") heldBack = why;
      call = to;
    }
  };

  // The market comes first: a stock's own strength is not enough for a BUY in an adverse market.
  if (!regime || regime.label === "INSUFFICIENT_DATA") cap("BUY", "the market regime is not known");
  else if (regime.label === "BEARISH") cap("HOLD", "the market regime is bearish, and one stock's strength is not enough for a buy against it");
  else if (regime.label === "SIDEWAYS") cap("BUY", "a strong buy needs a bullish market; it is sideways");
  if (ctx.sector?.quadrant === "LAGGING" && ctx.sector.rank != null) cap("BUY", `its sector (${ctx.sector.name}) is lagging`);

  const trend = comps.trend.score;
  if (trend == null) cap("HOLD", "the trend cannot be computed");
  else {
    if (call === "STRONG_BUY" && trend < h.strongBuyTrend) cap("BUY", `trend ${f0(trend)} is under ${h.strongBuyTrend}`);
    if (call === "BUY" && trend < h.buyTrend) cap("HOLD", `trend ${f0(trend)} is under ${h.buyTrend}: no confirmed up-trend`);
  }
  if (score.risk.level === "HIGH" || score.risk.level === "EXTREME") cap("BUY", `risk is ${score.risk.level.toLowerCase()} (${f0(score.risk.score ?? 0)} of 100)`);

  const caution = score.filters.find((x) => x.caution)?.caution;
  if (caution) {
    cap("BUY", caution);
    if (call !== "STRONG_BUY" && !reasons.some((r) => r.includes(caution))) reasons.push(`Caution: ${caution}`);
  }

  const entryPlan = tradePlan(score, h, cfg);
  const holdingPlan = tradePlan(score, h, cfg, { holding: true });
  if (!entryPlan || !holdingPlan) {
    reasons.push("No ATR or price to set a stop");
    return done("INSUFFICIENT_DATA", null, null, "No stop can be set without an ATR and a price.", []);
  }
  // (A tolerance: a first target at exactly the minimum multiple must not fail on floating-point rounding.)
  if (rank[call] >= rank.BUY && entryPlan.rewardRisk1 < h.minRewardRisk - 1e-9) {
    cap("HOLD", `the first target (${entryPlan.target1Basis}) is only ${f2(entryPlan.rewardRisk1)} × the risk away, under ${f2(h.minRewardRisk)}; a close above it would open the way`);
  }

  const confidence = confidenceOf(score, horizon, call, c, h);
  if (call === "STRONG_BUY" && confidence < cfg.strongBuyConfidence) cap("BUY", `model confidence ${confidence} is under ${cfg.strongBuyConfidence}`);
  // A buy plans an entry; hold and reduce give the stop and levels for a position already held; sell plans nothing.
  const shown = call === "BUY" || call === "STRONG_BUY" ? entryPlan : call === "SELL" ? null : holdingPlan;
  const plan = shown ?? holdingPlan;
  if (!shown) calculations.push(`ATR(14) ${f2(score.levels.atr!)}`);
  else calculations.push(
    plan.entryType === "HOLDING"
      ? `ATR(14) ${f2(score.levels.atr!)}; stop for holders ${inr(plan.stop)} (${plan.stopBasis}); risk ${inr(plan.risk)} a share (${f2(plan.riskPct)}%) from the last close`
      : `ATR(14) ${f2(score.levels.atr!)}; ${plan.entryType === "BREAKOUT" ? "breakout entry on a close above" : "entry"} ${inr(plan.entryLow)}–${inr(plan.entryHigh)}; stop ${inr(plan.stop)} (${plan.stopBasis}); risk ${inr(plan.risk)} a share (${f2(plan.riskPct)}%)`,
    `${plan.entryType === "HOLDING" ? "Levels above" : "Targets"} ${inr(plan.target1)} (${plan.target1Basis}; ${f2(plan.rewardRisk1)}R) and ${inr(plan.target2)} (${plan.target2Basis}; ${f2(plan.rewardRisk2)}R)`,
  );
  if (shown?.gapRisk) calculations.push(`Gap risk: ${shown.gapRisk}`);

  const top = (xs: Factor[]) => xs.slice(0, 3).map((x) => x.label.toLowerCase().split(" (")[0]).join("; ") || "none";
  const invalidation: string[] = [];
  let thesis: string;
  switch (call) {
    case "STRONG_BUY":
    case "BUY": {
      const how = plan.entryType === "BREAKOUT"
        ? `Buy on a daily close above ${inr(plan.entryLow)} (up to ${inr(plan.entryHigh)})`
        : `Entry ${inr(plan.entryLow)}–${inr(plan.entryHigh)}`;
      thesis = `${label} ${RECOMMENDATION_LABELS[call].toLowerCase()}: composite ${f0(c)} with ${top(fct.bullish)}. ${how}, stop ${inr(plan.stop)}, targets ${inr(plan.target1)} and ${inr(plan.target2)} (${f2(plan.rewardRisk1)}R and ${f2(plan.rewardRisk2)}R).`;
      if (plan.entryType === "BREAKOUT") invalidation.push(`No daily close above ${inr(plan.entryLow)} within ${Math.min(h.timeStopSessions, 10)} sessions: the breakout has not happened, no entry`);
      invalidation.push(
        `A daily close below the stop, ${inr(plan.stop)}`,
        `The first target not reached within ${h.timeStopSessions} sessions (time stop: review)`,
        `The market regime turning bearish`,
        `The ${label.toLowerCase()} composite falling under ${h.hold}`,
      );
      break;
    }
    case "HOLD":
      thesis = heldBack && rank[banded] >= rank.BUY
        ? `Hold: composite ${f0(c)} is in the buy band, but ${heldBack}. Holders keep the position while the close stays above ${inr(plan.stop)}; no new entry until that changes.`
        : `Hold: composite ${f0(c)} is between ${h.hold} and ${h.buy}, not enough for a new entry. Holders keep the position while the close stays above ${inr(plan.stop)}.`;
      invalidation.push(`A daily close below ${inr(plan.stop)} (the stop for holders)`, `The composite falling under ${h.hold}`);
      break;
    case "REDUCE":
      thesis = `Reduce: composite ${f0(c)} is under ${h.hold}, with ${top(fct.bearish)}. Holders may cut the position and keep the rest only above ${inr(plan.stop)}.`;
      invalidation.push(`The composite back at ${h.hold} or more`, isNum(score.levels.sma50) ? `A close back above the 50-session average, ${inr(score.levels.sma50)}` : "A recovery in trend");
      break;
    default:
      thesis = `Sell: composite ${f0(c)} is under ${h.reduce}, with ${top(fct.bearish)}. The evidence points down for this horizon; holders exit. No entry is planned.`;
      invalidation.push(`The composite back at ${h.reduce} or more`, isNum(score.levels.sma50) ? `A close back above the 50-session average, ${inr(score.levels.sma50)}` : "A recovery in trend");
  }
  return done(call, shown, confidence, thesis, invalidation);
}

/** What is kept of a signal to explain the next change. */
export interface SignalSnapshot {
  recommendation: Recommendation;
  composite: number | null;
  components: Partial<Record<ComponentKey, number | null>>;
  regime: string | null;
}

/**
 * One line explaining a change of recommendation: the old and new call, the composite, the components that moved
 * most, the market regime when it changed, and the rule that decided the new call.
 */
export function describeChange(prev: SignalSnapshot | null, next: Signal): string {
  const lbl = (r: Recommendation) => RECOMMENDATION_LABELS[r];
  const why = next.reasons.length > 1 ? next.reasons.slice(1).join("; ") : (next.reasons[0] ?? "");
  if (!prev) return `First call: ${lbl(next.recommendation)}${why ? ` (${why})` : ""}`;
  const parts = [`${lbl(prev.recommendation)} → ${lbl(next.recommendation)}`];
  if (isNum(prev.composite) || isNum(next.composite)) parts.push(`composite ${isNum(prev.composite) ? f2(prev.composite) : "n/a"} → ${isNum(next.composite) ? f2(next.composite) : "n/a"}`);
  const moves = (Object.keys(next.components) as ComponentKey[])
    .map((k) => ({ k, a: prev.components[k] ?? null, b: next.components[k] }))
    .filter((m) => isNum(m.a) && isNum(m.b) && Math.abs(m.b - m.a) >= 5)
    .sort((x, y) => Math.abs(y.b! - y.a!) - Math.abs(x.b! - x.a!))
    .slice(0, 3)
    .map((m) => `${COMPONENT_LABELS[m.k].toLowerCase()} ${f0(m.a!)} → ${f0(m.b!)}`);
  if (moves.length) parts.push(moves.join(", "));
  if (prev.regime !== next.regime) parts.push(`market ${prev.regime ?? "n/a"} → ${next.regime ?? "n/a"}`);
  return `${parts.join("; ")}${why ? `. ${why}` : ""}`;
}

function fmtScore(x: number | null): string {
  return x == null ? "n/a" : `${f0(x)}/100`;
}

export const SIGNAL_DISCLAIMER =
  "Decision support from rule-based scores on end-of-day data; not investment advice, not from a SEBI-registered adviser, and not validated out of sample yet.";
