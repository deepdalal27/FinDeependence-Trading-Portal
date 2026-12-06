import { describe, expect, it } from "vitest";
import { loadPolycab } from "./__fixtures__/load.js";
import { pathBars } from "./__fixtures__/paths.js";
import type { PriceBar } from "./engine.js";
import {
  breakoutState, consolidation, fiftyTwoWeek, findBreakouts, findGaps, findPivots, marketStructure, openGapsAt, structureOf,
  supportResistance, swingsAsOf,
} from "./priceaction.js";
import { atr } from "./volatility.js";

const poly = loadPolycab();

/** Facts StockScans' analyzeChart published for POLYCAB on 2026-12-06 (daily, 28 Nov 2025 to 4 Dec 2026). */
describe("agrees with StockScans' chart facts for POLYCAB", () => {
  it("52-week high and low, by calendar", () => {
    const y = fiftyTwoWeek(poly);
    const last = poly.length - 1;
    expect(y.high[last]).toBe(10126);
    expect(poly[y.highIndex[last]!]!.date).toBe("2026-06-22");
    expect(y.low[last]).toBe(6663);
    expect(poly[y.lowIndex[last]!]!.date).toBe("2026-01-27");
    expect(y.fromHighPct[last]).toBeCloseTo(-27.4, 1); // "27.4% below the 52-week high"
  });

  it("the five gaps it lists from April, with their zones and fills", () => {
    const listed = findGaps(poly, 2).filter((g) => poly[g.index]!.date >= "2026-04-01");
    const fmt = listed.map((g) => [poly[g.index]!.date, g.direction, Math.abs(g.pct).toFixed(1), g.zoneLow, g.zoneHigh, g.filledIndex == null ? "open" : poly[g.filledIndex]!.date]);
    expect(fmt).toEqual([
      ["2026-04-01", "up", "4.5", 6843.5, 6882, "2026-04-02"],
      ["2026-04-08", "up", "3.1", 7227, 7442, "open"],
      ["2026-04-13", "down", "2.8", 7604, 7728, "2026-04-15"],
      ["2026-09-01", "down", "2.6", 9209, 9445, "open"],
      ["2026-09-04", "down", "3.5", 8500, 8807.5, "open"],
    ]);
  });

  it("swing points (3-bar fractals) and structure: lower highs and lower lows", () => {
    const swings = swingsAsOf(findPivots(poly, 3, 3), poly.length - 1).filter((s) => poly[s.index]!.date >= "2026-11-01");
    expect(swings.map((s) => [poly[s.index]!.date, s.type, s.price])).toEqual([
      ["2026-11-05", "high", 7975],
      ["2026-11-06", "low", 7526.5],
      ["2026-11-12", "high", 8277],
      ["2026-11-19", "low", 7238],
      ["2026-12-01", "high", 7662],
    ]);
    const s = structureOf(swingsAsOf(findPivots(poly, 3, 3), poly.length - 1));
    expect([s.highs, s.lows, s.trend]).toEqual(["LH", "LL", "down"]);
  });
});

describe("52-week range", () => {
  it("is null until the history covers a year, and flags new highs and lows", () => {
    const bars = pathBars([[0, 100], [300, 130], [320, 90]]);
    const y = fiftyTwoWeek(bars);
    const first = y.high.findIndex((v) => v != null);
    expect(bars[first]!.date).toBe("2024-12-30"); // history from Monday 2024-01-01 covers (2023-12-30, 2024-12-30]
    expect(y.high.slice(0, first).every((v) => v === null)).toBe(true);
    expect(y.newHigh[300]).toBe(true);
    expect(y.newHigh[301]).toBe(false);
    expect(y.newLow[320]).toBe(true);
    expect(y.priorHigh[301]).toBe(130.5);
  });
});

describe("gaps", () => {
  const bars: PriceBar[] = [
    { date: "2026-01-01", open: 100, high: 102, low: 99, close: 101, volume: 1 },
    { date: "2026-01-02", open: 104, high: 106, low: 101.5, close: 105, volume: 1 }, // up 3%, above the close but not the high
    { date: "2026-01-05", open: 105, high: 106, low: 103, close: 104, volume: 1 },
    { date: "2026-01-06", open: 104, high: 105, low: 101, close: 102, volume: 1 }, // fills to 101
  ];
  it("close-based by default, range-based on request, with the fill bar", () => {
    expect(findGaps(bars, 2)).toEqual([{ index: 1, direction: "up", pct: expect.closeTo(2.97, 2), zoneLow: 101, zoneHigh: 101.5, filledIndex: 3 }]);
    expect(findGaps(bars, 2, "range")).toEqual([]);
    expect(findGaps(bars, 5)).toEqual([]);
  });
  it("a gap is open only between its bar and its fill", () => {
    const g = findGaps(bars, 2);
    expect(openGapsAt(g, 0)).toEqual([]);
    expect(openGapsAt(g, 2)).toHaveLength(1);
    expect(openGapsAt(g, 3)).toEqual([]);
  });
});

describe("swings", () => {
  it("are known only `right` bars later, and alternate keeping the more extreme", () => {
    const bars = pathBars([[0, 100], [10, 110], [14, 107], [18, 112], [28, 95]]);
    const pivots = findPivots(bars, 3, 3);
    expect(pivots.map((p) => [p.index, p.type])).toEqual([[10, "high"], [14, "low"], [18, "high"]]);
    expect(swingsAsOf(pivots, 12)).toEqual([]);
    expect(swingsAsOf(pivots, 13).map((s) => s.index)).toEqual([10]);
    const noLow = pivots.filter((p) => p.type === "high");
    expect(swingsAsOf(noLow, 30).map((s) => s.index)).toEqual([18]); // two highs in a row: the higher one stays
  });
  it("market structure per bar uses only swings confirmed by that bar", () => {
    const bars = pathBars([[0, 100], [10, 110], [20, 104], [30, 116], [40, 108], [50, 120], [56, 110]]);
    const st = marketStructure(bars, 3, 3);
    expect(st[42]!.trend).toBe(null); // second low not yet confirmed
    expect(st[43]).toMatchObject({ highs: "HH", lows: "HL", trend: "up" });
    const cut = marketStructure(bars.slice(0, 44), 3, 3);
    expect(cut[43]).toEqual(st[43]);
  });
});

describe("support and resistance", () => {
  const bars = pathBars([[0, 100], [8, 110], [16, 100], [24, 110.4], [32, 100.3], [40, 109.8], [48, 104]]);
  const a = atr(bars.map((b) => b.high), bars.map((b) => b.low), bars.map((b) => b.close), 14);
  it("clusters repeated swing highs and lows into levels on each side of the close", () => {
    const levels = supportResistance(bars, bars.length - 1, { pivots: findPivots(bars, 3, 3), atr: a });
    expect(levels.map((l) => [l.kind, l.touches])).toEqual([["resistance", 3], ["support", 2]]);
    expect(levels[0]!.price).toBeCloseTo((110.5 + 110.9 + 110.3) / 3, 9);
    expect(levels[1]!.price).toBeCloseTo((99.5 + 99.8) / 2, 9);
    expect(levels[0]!.distanceAtr!).toBeGreaterThan(0);
    expect(levels[1]!.distancePct).toBeLessThan(0);
  });
  it("ignores swings not yet confirmed at the evaluation bar", () => {
    const early = supportResistance(bars, 30, { pivots: findPivots(bars, 3, 3), atr: a });
    expect(early.map((l) => [l.kind, l.touches])).toEqual([["resistance", 2]]);
  });
});

describe("breakouts", () => {
  const vol = (i: number) => (i === 41 ? 4000 : 1000);
  const bars = pathBars([[0, 100], [5, 104], [10, 100], [15, 104], [20, 100], [25, 104], [30, 100], [35, 104], [40, 101], [41, 108], [46, 112]], { volume: vol });
  const events = findBreakouts(bars, { lookback: 20 });
  const up = events.find((e) => e.direction === "up" && e.against === "range")!;
  it("finds the first close above the prior 20-bar range, with volume and the base it left", () => {
    expect(up).toMatchObject({ index: 41, level: 104.5, volumeConfirmed: true, fromConsolidation: true });
    expect(up.volumeRatio).toBeCloseTo(4, 9);
    expect(events.filter((e) => e.direction === "up" && e.against === "range").map((e) => e.index)).toEqual([41]);
  });
  it("is pending, then held; a close back inside fails it", () => {
    expect(breakoutState(bars, up, 42)).toBe("pending");
    expect(breakoutState(bars, up, 44)).toBe("held");
    const back = pathBars([[0, 100], [5, 104], [10, 100], [15, 104], [20, 100], [25, 104], [30, 100], [35, 104], [40, 101], [41, 108], [43, 103]]);
    const b = findBreakouts(back, { lookback: 20 }).find((e) => e.index === 41)!;
    expect(breakoutState(back, b, 43)).toBe("failed");
  });
});

describe("consolidation", () => {
  it("measures range and band-width rank: a quiet stretch after a volatile one is tight and squeezed", () => {
    const anchors: Array<[number, number]> = [];
    for (let i = 0; i <= 120; i += 4) anchors.push([i, i % 8 === 0 ? 100 : 120]);
    anchors.push([150, 110]);
    const bars = pathBars(anchors, { spread: 0.2 });
    const k = consolidation(bars, { period: 20 });
    expect(k.tight[60]).toBe(false);
    expect(k.tight[150]).toBe(true);
    expect(k.squeeze[150]).toBe(true);
    expect(k.bandwidthRank[150]!).toBeLessThan(0.05);
  });
});
