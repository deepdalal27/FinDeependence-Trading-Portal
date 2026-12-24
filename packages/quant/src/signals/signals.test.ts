import { describe, expect, it } from "vitest";
import type { PriceBar } from "../engine.js";
import type { RegimeReport } from "../regime/market.js";
import type { SectorStrength } from "../regime/sectors.js";
import { scoreStocks, stockFeatures, type ComponentKey, type Horizon, type PriceLevels, type StockScore } from "../scoring/score.js";
import { DEFAULT_SIGNAL_CONFIG, describeChange, generateSignals, signalFor, tradePlan, type SignalContext } from "./signal.js";

const ASOF = "2026-12-04";
const regime = (label: RegimeReport["label"], score = 70) => ({ date: ASOF, label, score }) as RegimeReport;
const LEVELS: PriceLevels = {
  atr: 2, supports: [{ price: 97, touches: 3 }, { price: 90, touches: 2 }], resistances: [{ price: 120, touches: 2 }], swingLow: 97, swingHigh: 120,
  sma20: 99, sma50: 96, sma200: 90, high52: 120, low52: 80, worstGapDownPct: -2,
};
const KEYS: ComponentKey[] = ["trend", "momentum", "volume", "priceAction", "relativeStrength", "fundamentalQuality", "valuation", "regime"];

/** A score with every component at `level` unless overridden; fundamentals missing, as in the daily pipeline. */
function fakeScore(o: {
  composite?: number; components?: Partial<Record<ComponentKey, number | null>>; status?: "SCORED" | "BLOCKED" | "INSUFFICIENT_DATA";
  risk?: "LOW" | "MODERATE" | "HIGH" | "EXTREME"; levels?: Partial<PriceLevels>; date?: string; close?: number;
} = {}): StockScore {
  const comp = (k: ComponentKey) => {
    const v = o.components?.[k] !== undefined ? o.components[k]! : k === "fundamentalQuality" || k === "valuation" ? null : (o.composite ?? 70);
    return {
      key: k, score: v, note: v == null ? "not assessed" : null,
      rules: v == null ? [] : [{ key: `${k}Rule`, label: `${k} rule`, value: v, points: v / 100, detail: `${k} detail` }],
    };
  };
  const components = Object.fromEntries(KEYS.map((k) => [k, comp(k)])) as StockScore["components"];
  const weights = { trend: 20, momentum: 20, volume: 20, priceAction: 13.3, relativeStrength: 13.3, regime: 13.3 };
  const horizon = (h: Horizon) => ({
    horizon: h, status: o.status ?? "SCORED", composite: o.status === "INSUFFICIENT_DATA" ? null : (o.composite ?? 70), coverage: 0.75, weights,
    reasons: o.status === "INSUFFICIENT_DATA" ? ["needs 200 sessions of history (has 120)"] : [],
  });
  return {
    symbol: "TEST", date: o.date ?? ASOF, close: o.close ?? 100, sector: "Information Technology", capCategory: "LARGE", components,
    risk: { score: 20, level: o.risk ?? "LOW", metrics: {} as StockScore["risk"]["metrics"], rules: [] },
    filters: o.status === "BLOCKED"
      ? [{ code: "LIQUIDITY", label: "Median daily traded value of at least ₹1 crore (20 sessions)", status: "FAIL", detail: "₹0.40 crore" }]
      : [],
    horizons: { SWING: horizon("SWING"), POSITIONAL: horizon("POSITIONAL"), INVESTMENT: horizon("INVESTMENT") },
    summary: { technical: null, momentum: null, fundamental: null, risk: 20 },
    returns: { r3m: null, r6m: null, r12m: null, rel3m: null, rel6m: null, mansfield: null },
    levels: { ...LEVELS, ...o.levels },
  };
}
const ctx = (over: Partial<SignalContext> = {}): SignalContext => ({ asOf: ASOF, regime: regime("BULLISH"), ...over });

describe("trade plan", () => {
  it("stop under the nearest support that leaves room; targets at resistance or a multiple of the risk", () => {
    const swing = DEFAULT_SIGNAL_CONFIG.horizons.SWING;
    const p = tradePlan(fakeScore(), swing)!;
    // ATR 2: pullback to 99 (the support at 97 is further), at most a quarter ATR above the close.
    expect(p).toMatchObject({ entryType: "PULLBACK", entry: 100 });
    expect([p.entryLow, p.entryHigh]).toEqual([99, 100.5]);
    // Support 97 less a quarter ATR = 96.5: 1.75 ATR below, inside 1–2 ATR.
    expect(p.stop).toBeCloseTo(96.5, 10);
    expect(p.stopBasis).toMatch(/support at ₹97\.00 \(3 touches\)/);
    expect(p.risk).toBeCloseTo(3.5, 10);
    // Resistance at 120 is beyond 1.5R (105.25) and 3R (110.5): both targets are multiples of the risk.
    expect(p.target1).toBeCloseTo(105.25, 10);
    expect(p.target2).toBeCloseTo(110.5, 10);
    expect([p.rewardRisk1, p.rewardRisk2].map((x) => +x.toFixed(6))).toEqual([1.5, 3]);
    expect(p.gapRisk).toMatch(/would open above the stop/);
  });

  it("a resistance before the measured move becomes the first target; a gap bigger than the stop is flagged", () => {
    const p = tradePlan(fakeScore({ levels: { resistances: [{ price: 104, touches: 2 }, { price: 109, touches: 4 }], high52: 109, worstGapDownPct: -6 } }), DEFAULT_SIGNAL_CONFIG.horizons.SWING)!;
    expect(p.target1).toBe(104);
    expect(p.target1Basis).toMatch(/resistance at ₹104\.00/);
    expect(p.target2).toBe(109); // the next resistance, at least half a risk beyond the first and within 3R
    expect(p.gapRisk).toMatch(/would open below the stop/);
  });

  it("a level just overhead is a breakout trigger: entry on a close above it, risk and targets from there", () => {
    // Resistance 0.75 ATR above the close: within the swing horizon's 1 ATR.
    const p = tradePlan(fakeScore({ levels: { resistances: [{ price: 101.5, touches: 3 }, { price: 120, touches: 2 }] } }), DEFAULT_SIGNAL_CONFIG.horizons.SWING)!;
    expect(p).toMatchObject({ entryType: "BREAKOUT", entry: 101.5, entryLow: 101.5, entryHigh: 102 });
    // The support at 97 would be 2.5 ATR below the entry, over the 2 allowed: stop 2 ATR under the entry.
    expect(p.stop).toBeCloseTo(97.5, 10);
    expect(p.target1).toBeCloseTo(101.5 + 1.5 * 4, 10);
    // At the 52-week high there is nothing overhead: a pullback entry with measured targets.
    const atHigh = tradePlan(fakeScore({ levels: { resistances: [], high52: 100 } }), DEFAULT_SIGNAL_CONFIG.horizons.SWING)!;
    expect(atHigh.entryType).toBe("PULLBACK");
    expect(atHigh.target1Basis).toMatch(/× risk above the entry/);
  });

  it("no support in reach: the stop is the horizon's ATR multiple; no ATR: no plan", () => {
    const p = tradePlan(fakeScore({ levels: { supports: [] } }), DEFAULT_SIGNAL_CONFIG.horizons.POSITIONAL)!;
    expect(p.stop).toBeCloseTo(100 - 3 * 2, 10);
    expect(p.stopBasis).toMatch(/3\.00 ATR under the entry/);
    expect(tradePlan(fakeScore({ levels: { atr: null } }), DEFAULT_SIGNAL_CONFIG.horizons.SWING)).toBeNull();
  });
});

describe("recommendations", () => {
  it("a strong composite in a bullish market is a strong buy with a full plan and invalidation", () => {
    const s = signalFor(fakeScore({ composite: 82 }), "SWING", ctx());
    expect(s.recommendation).toBe("STRONG_BUY");
    expect(s.plan).not.toBeNull();
    expect(s.confidence!).toBeGreaterThanOrEqual(60);
    expect(s.invalidation[0]).toMatch(/close below the stop, ₹96\.50/);
    expect(s.thesis).toMatch(/Entry ₹99\.00–₹100\.50, stop ₹96\.50/);
    expect(s.freshness).toBe("CURRENT");
    expect(s.explanation.assumptions.join(" ")).toMatch(/starting hypotheses/);
    expect(s.explanation.facts[0]).toMatch(/not live/);
  });

  it("one report of adverse news caps a strong buy and is named beside any call", () => {
    const withCaution = (composite: number) => {
      const s = fakeScore({ composite });
      return { ...s, filters: [...s.filters, { code: "ADVERSE_EVENTS" as const, label: "News", status: "PASS" as const, detail: "d", caution: "One Site reported a default" }] };
    };
    const strong = signalFor(withCaution(82), "SWING", ctx());
    expect(strong.recommendation).toBe("BUY");
    expect(strong.reasons.join(" ")).toContain("One Site reported a default");
    const hold = signalFor(withCaution(50), "SWING", ctx());
    expect(hold.recommendation).toBe(signalFor(fakeScore({ composite: 50 }), "SWING", ctx()).recommendation);
    expect(hold.reasons.join(" ")).toContain("Caution: One Site reported a default");
  });

  it("the market comes first: bearish caps a buy at hold, sideways or unknown caps it at buy", () => {
    const bear = signalFor(fakeScore({ composite: 82 }), "SWING", ctx({ regime: regime("BEARISH", 25) }));
    expect(bear.recommendation).toBe("HOLD");
    expect(bear.reasons.join(" ")).toMatch(/bearish, and one stock's strength is not enough/);
    expect(bear.thesis).toMatch(/in the buy band, but the market regime is bearish/);
    // A hold plans no entry: the stop and levels are for holders, from the last close.
    expect(bear.plan).toMatchObject({ entryType: "HOLDING", entry: 100, entryLow: 100, entryHigh: 100 });
    expect(bear.plan!.stop).toBeCloseTo(96.5, 10);
    expect(bear.thesis).toMatch(/close stays above ₹96\.50/);
    expect(bear.explanation.calculations.join(" ")).toMatch(/stop for holders ₹96\.50/);
    expect(signalFor(fakeScore({ composite: 82 }), "SWING", ctx({ regime: regime("SIDEWAYS", 50) })).recommendation).toBe("BUY");
    expect(signalFor(fakeScore({ composite: 82 }), "SWING", ctx({ regime: null })).reasons.join(" ")).toMatch(/not known/);
  });

  it("a buy needs a confirmed trend, reward worth the risk, and risk that is not high", () => {
    const weakTrend = signalFor(fakeScore({ composite: 66, components: { trend: 40 } }), "SWING", ctx());
    expect(weakTrend.recommendation).toBe("HOLD");
    expect(weakTrend.reasons.join(" ")).toMatch(/no confirmed up-trend/);
    // Resistance 1.75 ATR overhead (beyond the breakout trigger), stop 1.75 ATR below: only 1R of room.
    const capped = signalFor(fakeScore({ composite: 70, levels: { resistances: [{ price: 103.5, touches: 3 }], high52: 103.5 } }), "SWING", ctx());
    expect(capped.recommendation).toBe("HOLD");
    expect(capped.reasons.join(" ")).toMatch(/only 1\.00 × the risk away/);
    // A breakout level overhead does not move a holder's stop: it is measured from the close.
    const heldUnderBreakout = signalFor(fakeScore({ composite: 70, components: { trend: 40 }, levels: { resistances: [{ price: 101.5, touches: 3 }], high52: 101.5 } }), "SWING", ctx());
    expect(heldUnderBreakout.recommendation).toBe("HOLD");
    expect(heldUnderBreakout.plan).toMatchObject({ entryType: "HOLDING", entry: 100 });
    expect(heldUnderBreakout.plan!.stop).toBeCloseTo(96.5, 10);
    const breakout = signalFor(fakeScore({ composite: 70, levels: { resistances: [{ price: 101.5, touches: 3 }], high52: 101.5 } }), "SWING", ctx());
    expect(breakout.recommendation).toBe("BUY");
    expect(breakout.thesis).toMatch(/Buy on a daily close above ₹101\.50/);
    expect(breakout.invalidation[0]).toMatch(/No daily close above ₹101\.50 within 10 sessions/);
    expect(signalFor(fakeScore({ composite: 82, risk: "HIGH" }), "SWING", ctx()).recommendation).toBe("BUY");
    const lagging = { name: "Information Technology", quadrant: "LAGGING", rank: 18 } as SectorStrength;
    expect(signalFor(fakeScore({ composite: 82 }), "SWING", ctx({ sector: lagging })).recommendation).toBe("BUY");
  });

  it("weak composites: reduce keeps a stop for what is left, sell plans no entry", () => {
    const reduce = signalFor(fakeScore({ composite: 40 }), "POSITIONAL", ctx());
    expect(reduce.recommendation).toBe("REDUCE");
    expect(reduce.plan).toMatchObject({ entryType: "HOLDING", entry: 100 });
    const sell = signalFor(fakeScore({ composite: 20 }), "POSITIONAL", ctx());
    expect(sell.recommendation).toBe("SELL");
    expect(sell.plan).toBeNull();
    expect(sell.explanation.calculations.join(" ")).not.toMatch(/stop/);
    expect(sell.invalidation[0]).toMatch(/composite back at 35/);
  });

  it("a hard filter means avoid, whatever the score; missing evidence means insufficient data", () => {
    const avoid = signalFor(fakeScore({ composite: 85, status: "BLOCKED" }), "SWING", ctx());
    expect(avoid.recommendation).toBe("AVOID");
    expect(avoid.reasons[0]).toMatch(/traded value .* failed \(₹0\.40 crore\)/);
    expect(avoid.plan).toBeNull();
    const none = signalFor(fakeScore({ status: "INSUFFICIENT_DATA", date: "2026-12-02" }), "POSITIONAL", ctx());
    expect(none).toMatchObject({ recommendation: "INSUFFICIENT_DATA", plan: null, confidence: null, freshness: "STALE" });
    expect(none.thesis).toMatch(/needs 200 sessions/);
  });

  it("confidence is higher when the components agree than when they are mixed, and missing evidence caps it", () => {
    const agree = signalFor(fakeScore({ composite: 70 }), "SWING", ctx());
    const mixed = signalFor(fakeScore({ composite: 70, components: { momentum: 30, volume: 35, priceAction: 40 } }), "SWING", ctx());
    expect(agree.recommendation).toBe("BUY");
    // 75% coverage × (60% × agreement 0.8 [components 20 points above 50] + 40% × margin 0.5 [5 points from 75]).
    expect(agree.confidence).toBe(51);
    expect(mixed.confidence!).toBeLessThan(agree.confidence!);
    // Unanimous, far from every boundary, but a quarter of the weight missing: at most 75.
    expect(signalFor(fakeScore({ composite: 90 }), "SWING", ctx()).confidence).toBe(75);
  });

  it("a first target at exactly the minimum reward/risk is enough (no floating-point near miss)", () => {
    // Swing: no resistance before 1.5R, so the first target is 1.5R away: equal to the minimum, not under it.
    for (const close of [100, 347.95, 1587.7, 2312.3, 12922.24]) {
      const s = signalFor(fakeScore({ composite: 70, close, levels: { atr: close / 50, supports: [], resistances: [], high52: null } }), "SWING", ctx());
      expect(s.recommendation, `close ${close}`).toBe("BUY");
    }
  });
});

describe("change log lines", () => {
  it("say what changed: the call, the composite, the components that moved and the regime", () => {
    const before = signalFor(fakeScore({ composite: 70 }), "SWING", ctx());
    const after = signalFor(fakeScore({ composite: 70, components: { trend: 40 } }), "SWING", ctx({ regime: regime("SIDEWAYS", 50) }));
    expect(before.recommendation).toBe("BUY");
    expect(after.recommendation).toBe("HOLD");
    const line = describeChange(before, after);
    expect(line).toMatch(/^Buy → Hold; composite 70\.00 → 70\.00; technical trend 70 → 40; market BULLISH → SIDEWAYS\. /);
    expect(line).toMatch(/no confirmed up-trend/);
    expect(describeChange(null, before)).toMatch(/^First call: Buy/);
  });
});

describe("signals from real scores", () => {
  function dates(n: number): string[] {
    const out: string[] = [];
    const d = new Date("2025-08-01T00:00:00Z");
    while (out.length < n) {
      if (d.getUTCDay() % 6 !== 0) out.push(d.toISOString().slice(0, 10));
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return out;
  }
  const ds = dates(260);
  const walk = (drift: number, seed: number): PriceBar[] => {
    let x = seed;
    const r = () => ((x = (x * 16807) % 2147483647) / 2147483647);
    let c = 100;
    return ds.map((date, i) => {
      const prev = c;
      if (i) c = prev * (1 + drift + 0.012 * (r() * 2 - 1));
      return { date, open: prev, high: Math.max(prev, c) * 1.004, low: Math.min(prev, c) * 0.996, close: c, volume: c >= prev ? 160_000 : 100_000, tradedValue: c * 1e6 };
    });
  };
  const bench = walk(0.0004, 3).map((b) => ({ date: b.date, close: b.close }));
  const asOf = ds.at(-1)!;
  const scores = scoreStocks(
    [stockFeatures({ symbol: "UP", bars: walk(0.004, 11), series: "EQ", benchmark: bench }), stockFeatures({ symbol: "DOWN", bars: walk(-0.004, 12), series: "EQ", benchmark: bench })],
    { asOf, regime: { date: asOf, label: "BULLISH", score: 75 } as RegimeReport },
  );

  it("each horizon gets its own call: a steady advance is not a sell, a steady decline is not a buy", () => {
    const up = generateSignals(scores[0]!, { asOf, regime: { date: asOf, label: "BULLISH", score: 75 } as RegimeReport });
    const down = generateSignals(scores[1]!, { asOf, regime: { date: asOf, label: "BULLISH", score: 75 } as RegimeReport });
    expect(["STRONG_BUY", "BUY", "HOLD"]).toContain(up.SWING.recommendation);
    expect(["STRONG_BUY", "BUY", "HOLD"]).toContain(up.POSITIONAL.recommendation);
    expect(["SELL", "REDUCE"]).toContain(down.POSITIONAL.recommendation);
    // Without fundamentals the investment horizon says so.
    expect(up.INVESTMENT.recommendation).toBe("INSUFFICIENT_DATA");
    expect(up.INVESTMENT.thesis).toMatch(/fundamental quality, valuation/);
    // A plan is ordered: stop < entry zone < targets, the entry inside the zone (a breakout entry above the close).
    let plans = 0;
    for (const s of [up.SWING, up.POSITIONAL]) {
      if (!s.plan) continue;
      plans++;
      const p = s.plan;
      expect(p.stop).toBeLessThan(p.entryLow);
      expect(p.entryLow).toBeLessThanOrEqual(p.entry);
      expect(p.entry).toBeLessThanOrEqual(p.entryHigh);
      expect(p.entry).toBeLessThan(p.target1);
      expect(p.target1).toBeLessThan(p.target2);
      if (p.entryType === "BREAKOUT") expect(p.entry).toBeGreaterThan(p.reference);
      else expect(p.entry).toBe(p.reference);
      if (p.entryType === "HOLDING") expect([p.entryLow, p.entryHigh]).toEqual([p.reference, p.reference]);
      expect(p.entryType === "HOLDING").toBe(s.recommendation === "HOLD");
    }
    expect(plans).toBe(2);
    expect(JSON.parse(JSON.stringify(up))).toEqual(up);
  });
});
