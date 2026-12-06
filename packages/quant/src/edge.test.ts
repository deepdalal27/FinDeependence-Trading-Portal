import { describe, expect, it } from "vitest";
import { alignByDate } from "./align.js";
import { computeIndicators } from "./engine.js";
import { cci, relativeStrength, rsi, stochastic, williamsR } from "./momentum.js";
import { assertPeriod, ema, rollingMax, rollingStdev, rollingSum, sma, wilder } from "./series.js";
import { adx, ichimoku, supertrend } from "./trend.js";
import { atr, beta, bollinger, drawdown, historicalVolatility, maxDrawdown } from "./volatility.js";
import { chaikinMoneyFlow, deliveryPercent, moneyFlowIndex, obv, relativeVolume, rollingVwap, volumeExpansion } from "./volume.js";

const flat = (n: number, v = 100) => new Array<number>(n).fill(v);
const ramp = (n: number, start = 100, step = 1) => Array.from({ length: n }, (_, i) => start + i * step);

describe("undefined values are null, never invented", () => {
  it("a series that never moves has no RSI, stochastic, Williams %R or CCI", () => {
    const x = flat(40);
    expect(rsi(x).every((v) => v === null)).toBe(true);
    expect(stochastic(x, x, x).k.every((v) => v === null)).toBe(true);
    expect(williamsR(x, x, x).every((v) => v === null)).toBe(true);
    expect(cci(x, x, x).every((v) => v === null)).toBe(true);
  });
  it("a flat window has zero width and zero volatility, exactly", () => {
    const x = [...ramp(30), ...flat(25, 129)];
    const bb = bollinger(x, 20, 2);
    expect(bb.upper.at(-1)).toBe(129);
    expect(bb.lower.at(-1)).toBe(129);
    expect(rollingStdev(x, 20).at(-1)).toBe(0);
    expect(historicalVolatility(x, 20).at(-1)).toBe(0);
  });
  it("no trades: no money-flow index, CMF, VWAP or relative volume; OBV unchanged", () => {
    const c = ramp(30);
    const h = c.map((v) => v + 1);
    const l = c.map((v) => v - 1);
    const v = flat(30, 0);
    expect(moneyFlowIndex(h, l, c, v).every((x) => x === null)).toBe(true);
    expect(chaikinMoneyFlow(h, l, c, v).every((x) => x === null)).toBe(true);
    expect(rollingVwap(c.map((p) => p * 0), v).every((x) => x === null)).toBe(true);
    expect(relativeVolume(v).every((x) => x === null)).toBe(true);
    expect(obv(c, v).every((x) => x === 0)).toBe(true);
  });
  it("delivery percentage only where the source publishes delivery", () => {
    expect(deliveryPercent([null, 600, 50], [1000, 1000, 0])).toEqual([null, 60, null]);
  });
  it("a gap is never bridged: SMA windows with a gap are null, EMA and RSI restart", () => {
    const x: Array<number | null> = [...ramp(10), null, ...ramp(10, 111)];
    const s3 = sma(x, 3);
    expect(s3.slice(10, 13)).toEqual([null, null, null]);
    expect(s3[13]).toBe(112);
    const e3 = ema(x, 3);
    expect(e3[11]).toBeNull();
    expect(e3[12]).toBeNull();
    expect(e3[13]).toBe(112); // re-seeded with the mean of 111, 112, 113
    expect(rsi(x, 5)[15]).toBeNull();
    expect(rsi(x, 5)[16]).toBe(100);
    expect(rollingMax(x, 3)[12]).toBeNull();
  });
  it("Supertrend starts afresh after a gap, as if the data began there", () => {
    const c = [...ramp(30, 100, 1), ...ramp(30, 140, -1)];
    const [h, l] = [c.map((v) => v + 1), c.map((v) => v - 1)];
    const gapped = (x: number[]) => [...x.slice(0, 30), null, ...x.slice(31)];
    const g = supertrend(gapped(h), gapped(l), gapped(c), 10, 3);
    const fresh = supertrend(h.slice(31), l.slice(31), c.slice(31), 10, 3);
    expect(g.line.slice(31)).toEqual(fresh.line);
    expect(g.direction.slice(31)).toEqual(fresh.direction);
    expect(g.line.slice(30, 41).every((v) => v === null)).toBe(true); // ATR(10) needs 10 fresh true ranges
    expect(g.line[41]).not.toBeNull();
  });
  it("too little history gives nulls, not partial averages", () => {
    expect(sma([1, 2], 3)).toEqual([null, null]);
    expect(wilder([1, 2], 3)).toEqual([null, null]);
    expect(rollingSum([], 5)).toEqual([]);
    expect(adx(ramp(20), ramp(20), ramp(20), 14).adx.every((v) => v === null)).toBe(true);
  });
  it("rejects nonsensical parameters", () => {
    expect(() => assertPeriod("period", 0)).toThrow(RangeError);
    expect(() => sma([1, 2, 3], 2.5)).toThrow(RangeError);
    expect(() => supertrend([1], [1], [1], 10, 0)).toThrow(RangeError);
    expect(() => beta([1, 2], [1], 2)).toThrow(RangeError);
    expect(() => relativeStrength([1, 2], [1])).toThrow(RangeError);
  });
});

describe("behaviour on constructed series", () => {
  it("Supertrend turns down when an uptrend breaks", () => {
    const c = [...ramp(40, 100, 2), ...ramp(20, 170, -6)];
    const h = c.map((v) => v + 1.5);
    const l = c.map((v) => v - 1.5);
    const { direction, line } = supertrend(h, l, c, 10, 3);
    expect(direction[39]).toBe(1);
    expect(line[39]!).toBeLessThan(c[39]!);
    expect(direction.at(-1)).toBe(-1);
    expect(line.at(-1)!).toBeGreaterThan(c.at(-1)!);
  });
  it("ADX is high and +DI leads in a steady uptrend", () => {
    const c = ramp(80, 100, 1);
    const d = adx(c.map((v) => v + 0.5), c.map((v) => v - 0.5), c, 14);
    expect(d.adx.at(-1)!).toBeGreaterThan(90);
    expect(d.plusDi.at(-1)!).toBeGreaterThan(d.minusDi.at(-1)!);
  });
  it("Ichimoku's cloud at a bar is the one projected 25 bars earlier", () => {
    const c = ramp(120, 100, 0.5);
    const ich = ichimoku(c.map((v) => v + 1), c.map((v) => v - 1));
    expect(ich.spanA[100]).toBe(ich.spanAAhead[75]);
    expect(ich.spanB[100]).toBe(ich.spanBAhead[75]);
  });
  it("beta of a series that moves twice the benchmark is 2", () => {
    const b = [100];
    const a = [100];
    for (let i = 1; i < 300; i++) {
      const r = 0.01 * Math.sin(i * 1.7);
      b.push(b[i - 1]! * (1 + r));
      a.push(a[i - 1]! * (1 + 2 * r));
    }
    expect(beta(a, b, 252).at(-1)!).toBeCloseTo(2, 12);
  });
  it("drawdown and maximum drawdown", () => {
    const x = [100, 120, 90, 130, 104];
    const dd = drawdown(x);
    [0, 0, -25, 0, -20].forEach((want, i) => expect(dd[i]!).toBeCloseTo(want, 12));
    expect(maxDrawdown(x)).toEqual({ pct: -25, peakIndex: 1, troughIndex: 2 });
    expect(maxDrawdown([])).toBeNull();
  });
  it("volume expansion flags sessions at 1.5x their 20-day average", () => {
    const v = [...flat(20, 1000), 1600, 1400];
    expect(volumeExpansion(v).slice(-2)).toEqual([true, false]);
  });
  it("ATR of a constant-range series equals that range", () => {
    const c = ramp(40, 100, 0);
    expect(atr(c.map((v) => v + 2), c.map((v) => v - 2), c, 14).at(-1)).toBe(4);
  });
});

describe("date alignment", () => {
  it("joins on dates both series traded and never fills the rest", () => {
    const a = [{ date: "2026-12-01", close: 1 }, { date: "2026-12-02", close: 2 }, { date: "2026-12-04", close: 4 }];
    const b = [{ date: "2026-12-01", close: 10 }, { date: "2026-12-03", close: 30 }, { date: "2026-12-04", close: 40 }];
    expect(alignByDate(a, b).map(([x, y]) => [x.date, x.close, y.close])).toEqual([["2026-12-01", 1, 10], ["2026-12-04", 4, 40]]);
  });
  it("benchmark-relative values sit on the asset's dates, null where the benchmark has no bar", () => {
    const bars = Array.from({ length: 300 }, (_, i) => {
      const d = new Date(Date.UTC(2025, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
      const p = 100 + Math.sin(i / 7) * 5 + i * 0.1;
      return { date: d, open: p, high: p + 1, low: p - 1, close: p, volume: 1000 + i };
    });
    const bench = bars.filter((_, i) => i !== 290).map((b, i) => ({ date: b.date, close: 1000 + i }));
    const out = computeIndicators(bars, { benchmark: bench });
    expect(out.benchmark!.relativeStrength.ratio[290]).toBeNull();
    expect(out.benchmark!.relativeStrength.ratio[291]).not.toBeNull();
    expect(out.benchmark!.beta252.at(-1)).not.toBeNull();
  });
  it("rejects unsorted or duplicate dates", () => {
    const b = { open: 1, high: 1, low: 1, close: 1, volume: 1 };
    expect(() => computeIndicators([{ date: "2026-12-02", ...b }, { date: "2026-12-01", ...b }])).toThrow(RangeError);
    expect(() => computeIndicators([{ date: "2026-12-01", ...b }, { date: "2026-12-01", ...b }])).toThrow(RangeError);
  });
});
