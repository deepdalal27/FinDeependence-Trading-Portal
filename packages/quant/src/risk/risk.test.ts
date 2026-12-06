import { describe, expect, it } from "vitest";
import { correlation, lossLimits, portfolioRisk, positionSize } from "./risk.js";

describe("position size", () => {
  const settings = { capital: 1_000_000, riskPerTradePct: 1, maxPositionPct: 10, maxParticipationPct: 1 };

  it("fixed fractional: 1% of ₹10 lakh at risk with a ₹20 stop distance is 500 shares", () => {
    const p = positionSize({ entry: 200, stop: 180, settings, medianTradedValue: 5e9 })!;
    expect(p).toMatchObject({ method: "FIXED_FRACTIONAL", shares: 500, positionValue: 100_000, positionPct: 10, capitalAtRisk: 10_000, capitalAtRiskPct: 1, limitedBy: "RISK" });
  });

  it("a tight stop is capped by the largest position allowed; a thin stock by its liquidity", () => {
    const capped = positionSize({ entry: 200, stop: 198, settings, medianTradedValue: 5e9 })!;
    expect(capped).toMatchObject({ shares: 500, limitedBy: "POSITION_CAP" }); // risk alone would allow 5,000
    expect(capped.capitalAtRiskPct).toBeCloseTo(0.1, 10);
    const thin = positionSize({ entry: 200, stop: 180, settings, medianTradedValue: 2_000_000 })!; // ₹20 lakh a day
    expect(thin).toMatchObject({ shares: 100, limitedBy: "LIQUIDITY" });
    expect(positionSize({ entry: 200, stop: 180, settings })!.notes.join(" ")).toMatch(/no liquidity cap/);
  });

  it("ATR sizing uses the volatility, and warns when the stop is further than the ATR multiple", () => {
    const p = positionSize({ entry: 200, stop: 190, method: "ATR", atr: 4, atrMultiple: 2, settings, medianTradedValue: 5e9 })!;
    expect(p.sizingRiskPerShare).toBe(8);
    expect(p.shares).toBe(500); // ₹10,000 ÷ ₹8 = 1,250, capped at 10% of capital = 500
    const wide = positionSize({ entry: 200, stop: 180, method: "ATR", atr: 4, atrMultiple: 2, settings: { ...settings, maxPositionPct: 100 }, medianTradedValue: 5e9 })!;
    expect(wide.shares).toBe(1250);
    expect(wide.capitalAtRisk).toBe(25_000); // to the real stop: over the budget, and said so
    expect(wide.notes.join(" ")).toMatch(/exceeds the risk budget/);
  });

  it("nothing to size without a stop below the entry; a budget smaller than one share's risk buys nothing", () => {
    expect(positionSize({ entry: 200, stop: 200 })).toBeNull();
    expect(positionSize({ entry: 200, stop: 210 })).toBeNull();
    const none = positionSize({ entry: 50_000, stop: 10_000, settings: { capital: 10_000, riskPerTradePct: 1 } })!;
    expect(none.shares).toBe(0);
    expect(none.notes.join(" ")).toMatch(/does not cover one share/);
  });

  it("the size never depends on a score: the input has no place for one", () => {
    const a = positionSize({ entry: 200, stop: 180, settings, medianTradedValue: 5e9 });
    const b = positionSize({ entry: 200, stop: 180, settings, medianTradedValue: 5e9, ...({ score: 99 } as object) });
    expect(b).toEqual(a);
  });
});

describe("portfolio risk", () => {
  const dates = Array.from({ length: 130 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
  const series = (f: (i: number) => number) => {
    let c = 100;
    return dates.map((date, i) => ({ date, close: (c *= 1 + f(i)) }));
  };
  const wave = (i: number) => 0.01 * Math.sin(i * 1.3);

  it("weights, sectors, open risk and every limit breached", () => {
    const r = portfolioRisk({
      cash: 100_000,
      holdings: [
        { symbol: "TCS", sector: "Information Technology", shares: 100, price: 3_000, cost: 2_500, stop: 2_800 },
        { symbol: "INFY", sector: "Information Technology", shares: 100, price: 1_500, stop: 1_200 },
        { symbol: "HDFCBANK", sector: "Financial Services", shares: 50, price: 1_000 },
      ],
      closes: new Map([
        ["TCS", series(wave)],
        ["INFY", series((i) => wave(i) * 1.1 + 0.0005)],
        ["HDFCBANK", series((i) => 0.01 * Math.cos(i * 2.1))],
      ]),
    });
    expect(r.total).toBe(600_000);
    expect(r.exposurePct).toBeCloseTo(83.33, 2);
    expect(r.positions[0]).toMatchObject({ symbol: "TCS", value: 300_000, weightPct: 50, unrealisedPnl: 50_000, capitalAtRisk: 20_000 });
    expect(r.sectors[0]).toMatchObject({ sector: "Information Technology", value: 450_000, weightPct: 75 });
    expect(r.openRiskPct).toBeCloseTo((100 * (20_000 + 30_000)) / 600_000, 10);
    const codes = r.breaches.map((b) => `${b.code}:${b.key}`);
    expect(codes).toEqual(expect.arrayContaining(["POSITION_SIZE:TCS", "POSITION_SIZE:INFY", "SECTOR_CONCENTRATION:Information Technology", "OPEN_RISK:portfolio", "NO_STOP:HDFCBANK", "HIGH_CORRELATION:TCS/INFY"]));
    expect(r.correlatedPairs).toHaveLength(1);
    expect(r.correlatedPairs[0]!.correlation).toBeGreaterThan(0.95);
    expect(r.averageCorrelation).not.toBeNull();
  });

  it("correlation: identical moves 1, opposite −1, flat series undefined", () => {
    expect(correlation([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1, 12);
    expect(correlation([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1, 12);
    expect(correlation([1, 1, 1], [1, 2, 3])).toBeNull();
  });
});

describe("loss limits", () => {
  it("a 2% day and a 10% fall from the peak stop new trades", () => {
    const v = [100, 110, 105, 99, 96.9].map((value, i) => ({ date: `2026-12-0${i + 1}`, value: value * 10_000 }));
    const r = lossLimits(v, { dailyLossLimitPct: 2, maxDrawdownPct: 10 });
    expect(r.dayChangePct).toBeCloseTo(-2.1212, 3);
    expect(r.drawdownPct).toBeCloseTo(11.909, 2);
    expect(r.breaches.map((b) => b.code)).toEqual(["DAILY_LOSS", "DRAWDOWN"]);
    expect(lossLimits([]).breaches).toEqual([]);
  });
});
