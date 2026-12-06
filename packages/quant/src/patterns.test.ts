import { describe, expect, it } from "vitest";
import { loadPolycab } from "./__fixtures__/load.js";
import { pathBars } from "./__fixtures__/paths.js";
import type { PriceBar } from "./engine.js";
import { detectPatterns, patternEvents, type PatternMatch, type PatternName } from "./patterns.js";

const find = (bars: PriceBar[], name: PatternName, asOf?: number): PatternMatch | undefined =>
  detectPatterns(bars, { asOf }).find((m) => m.name === name);

describe("double top and bottom", () => {
  const bottom = pathBars([[0, 130], [20, 100], [35, 118], [50, 101], [70, 125]]);
  it("forms once the second bottom is a confirmed swing, and confirms on the close above the neckline", () => {
    expect(find(bottom, "doubleBottom", 52)).toBeUndefined(); // second bottom not yet a swing (3 bars needed)
    expect(find(bottom, "doubleBottom", 60)).toMatchObject({ status: "forming", trigger: 118.5, invalidation: 99.5, knownIndex: 53 });
    const m = find(bottom, "doubleBottom", 70)!;
    expect(m).toMatchObject({ status: "confirmed", direction: "up", breakoutIndex: 65, knownIndex: 65, target: 137.5 });
    expect(m.points.map((p) => [p.role, p.index])).toEqual([["firstBottom", 20], ["neckline", 35], ["secondBottom", 50]]);
  });
  it("a top: mirror rules; a close above the tops fails it", () => {
    const top = pathBars([[0, 100], [20, 130], [35, 112], [50, 129], [70, 105]]);
    expect(find(top, "doubleTop")).toMatchObject({ status: "confirmed", direction: "down", breakoutIndex: 65, target: 92.5 });
    const failed = pathBars([[0, 100], [20, 130], [35, 112], [50, 129], [56, 125], [62, 134]]);
    expect(find(failed, "doubleTop")).toMatchObject({ status: "failed", direction: "up" });
  });
  it("rejects tops too far apart in price, too shallow, or with no rise before them", () => {
    expect(find(pathBars([[0, 100], [20, 130], [35, 112], [50, 124], [70, 105]]), "doubleTop")).toBeUndefined(); // 4.6% apart
    expect(find(pathBars([[0, 100], [20, 130], [35, 128], [50, 129.5], [70, 105]]), "doubleTop")).toBeUndefined(); // 1.5% deep
    expect(find(pathBars([[0, 115], [10, 125], [20, 130], [35, 112], [50, 129], [70, 105]]), "doubleTop")).toBeUndefined(); // no rise from below the neckline
  });
});

describe("head and shoulders", () => {
  it("confirms on the close below the sloped neckline, with a measured target", () => {
    const bars = pathBars([[0, 100], [20, 120], [30, 110], [45, 135], [60, 111], [72, 121], [95, 95]]);
    const m = find(bars, "headAndShoulders", 85)!;
    expect(m).toMatchObject({ status: "confirmed", direction: "down", breakoutIndex: 81, invalidation: 121.5 });
    expect(m.points.map((p) => p.role)).toEqual(["leftShoulder", "neckline1", "head", "neckline2", "rightShoulder"]);
    const neckAt = (x: number) => 109.5 + (x - 30) / 30;
    expect(m.trigger).toBeCloseTo(neckAt(81), 9);
    expect(m.target).toBeCloseTo(neckAt(81) - (135.5 - neckAt(45)), 9);
  });
  it("inverse: mirror rules", () => {
    const bars = pathBars([[0, 140], [20, 120], [30, 130], [45, 105], [60, 129], [72, 119], [95, 145]]);
    expect(find(bars, "inverseHeadAndShoulders", 85)).toMatchObject({ status: "confirmed", direction: "up", breakoutIndex: 81 });
  });
  it("rejects lopsided shoulders and a head that barely stands out", () => {
    expect(find(pathBars([[0, 100], [20, 112], [30, 110], [45, 135], [60, 111], [72, 128], [95, 95]]), "headAndShoulders", 85)).toBeUndefined();
    expect(find(pathBars([[0, 100], [20, 120], [30, 110], [45, 122], [60, 111], [72, 121], [95, 95]]), "headAndShoulders", 85)).toBeUndefined();
  });
});

describe("two-line shapes", () => {
  it("ascending triangle: flat top, rising lows, five touches, breakout up", () => {
    const bars = pathBars([[0, 100], [10, 120], [20, 106], [30, 120], [40, 111], [50, 120], [58, 115], [62, 126]]);
    expect(find(bars, "ascendingTriangle", 52)).toBeUndefined(); // four touches are not enough
    expect(find(bars, "ascendingTriangle", 61)).toMatchObject({ status: "confirmed", direction: "up", breakoutIndex: 61, bias: "bullish" });
  });
  it("falling wedge and rectangle", () => {
    const wedge = pathBars([[0, 110], [10, 120], [20, 100], [30, 114], [40, 98], [50, 108], [60, 97], [64, 112]]);
    expect(find(wedge, "fallingWedge")).toMatchObject({ status: "confirmed", direction: "up", bias: "bullish" });
    const box = pathBars([[0, 95], [8, 110], [16, 100], [24, 110], [32, 100], [40, 110], [48, 101], [52, 115]]);
    const m = find(box, "rectangle")!;
    expect(m).toMatchObject({ status: "confirmed", direction: "up", bias: "bullish", breakoutIndex: 51 });
    expect(find(box, "rectangle", 49)).toMatchObject({ status: "forming", target: null }); // neutral until it breaks
  });
  it("a close outside the lines before the last touch means no shape", () => {
    const bars = pathBars([[0, 100], [10, 120], [20, 106], [24, 125], [26, 112], [30, 120], [40, 111], [50, 120], [58, 115], [62, 126]]);
    expect(find(bars, "ascendingTriangle", 61)).toBeUndefined();
  });
});

describe("flags and pennants", () => {
  const vol = (i: number) => (i >= 20 && i <= 30 ? 3000 : i > 42 ? 4000 : 1000);
  it("bull flag: a steep pole, a drifting body on lower volume, then a close above the body", () => {
    const bars = pathBars([[0, 100], [20, 102], [30, 120], [42, 114], [46, 124]], { volume: vol });
    expect(find(bars, "bullFlag", 36)).toMatchObject({ status: "forming" });
    const m = find(bars, "bullFlag")!;
    expect(m).toMatchObject({ status: "confirmed", breakoutIndex: 45, volumeConfirmed: true, trigger: 120.5 });
    expect(m.measures.poleMovePct!).toBeGreaterThan(8);
    expect(m.measures.bodyVolumeRatio!).toBeLessThan(1);
  });
  it("bull pennant: the body contracts", () => {
    const bars = pathBars([[0, 100], [20, 102], [30, 120], [32, 114], [34, 119], [36, 115.5], [38, 118], [40, 116.5], [42, 117.5], [43, 124], [46, 127]], { volume: vol });
    expect(find(bars, "bullPennant", 40)).toMatchObject({ status: "forming" });
    expect(find(bars, "bullPennant")).toMatchObject({ status: "confirmed", direction: "up", breakoutIndex: 43, volumeConfirmed: true });
  });
  it("no flag without volume drying up, or when the body gives back more than half the pole", () => {
    const loud = pathBars([[0, 100], [20, 102], [30, 120], [42, 114], [46, 124]], { volume: (i) => (i > 30 ? 5000 : 1000) });
    expect(find(loud, "bullFlag")).toBeUndefined();
    const deep = pathBars([[0, 100], [20, 102], [30, 120], [42, 109], [46, 124]], { volume: vol });
    expect(find(deep, "bullFlag")).toBeUndefined();
  });
});

describe("cup and handle", () => {
  const cup: Array<[number, number]> = [[0, 80], [20, 100], [30, 88], [40, 80], [50, 78], [60, 80], [70, 88], [80, 99], [86, 94], [90, 97], [93, 103]];
  it("a rounded cup, a shallow handle in its upper half, a close above the right rim", () => {
    const bars = pathBars(cup, { volume: (i) => (i === 92 ? 2000 : 1000) });
    const m = find(bars, "cupAndHandle")!;
    expect(m).toMatchObject({ status: "confirmed", breakoutIndex: 92, trigger: 99.5, volumeConfirmed: true });
    expect(m.points.map((p) => [p.role, p.index])).toEqual([["leftRim", 20], ["cupBottom", 50], ["rightRim", 80], ["handleLow", 86]]);
    expect(m.measures.depthPct!).toBeCloseTo(22.9, 1);
    expect(find(bars, "cupAndHandle", 84)).toBeUndefined(); // the handle needs 5 sessions
    expect(find(bars, "cupAndHandle", 88)).toMatchObject({ status: "forming" });
  });
  it("rejects a V and a handle that falls into the lower half", () => {
    expect(find(pathBars([[0, 80], [20, 100], [50, 78], [80, 99], [86, 94], [90, 97], [93, 103]]), "cupAndHandle")).toBeUndefined();
    expect(find(pathBars([...cup.slice(0, 8), [86, 86], [90, 97], [93, 103]]), "cupAndHandle")).toBeUndefined();
  });
});

describe("no look-ahead", () => {
  const strip = (ms: PatternMatch[]) => JSON.parse(JSON.stringify(ms)) as unknown;
  const cases: Array<[string, PriceBar[]]> = [
    ["POLYCAB", loadPolycab()],
    ["head and shoulders", pathBars([[0, 100], [20, 120], [30, 110], [45, 135], [60, 111], [72, 121], [95, 95]])],
    ["cup", pathBars([[0, 80], [20, 100], [30, 88], [40, 80], [50, 78], [60, 80], [70, 88], [80, 99], [86, 94], [90, 97], [93, 103]])],
  ];
  it.each(cases)("%s: patterns at every bar equal those on the history cut there", (_name, bars) => {
    for (let k = 20; k < bars.length; k += 3) {
      expect(strip(detectPatterns(bars.slice(0, k + 1))), `bar ${k}`).toEqual(strip(detectPatterns(bars, { asOf: k })));
    }
  });
  it("events are reported at the bar they became known, never before their deciding close", () => {
    for (const m of patternEvents(loadPolycab())) {
      expect(m.knownIndex).toBeGreaterThanOrEqual(m.breakoutIndex!);
      expect(m.points.every((p) => p.index <= m.knownIndex)).toBe(true);
    }
  });
});

describe("POLYCAB, 4 December 2026", () => {
  it("a possible double bottom on the same two lows StockScans reports (23 Oct, 19 Nov), not yet confirmed", () => {
    const poly = loadPolycab();
    const m = detectPatterns(poly).find((x) => x.name === "doubleBottom")!;
    expect(m.status).toBe("forming");
    expect(m.points.filter((p) => p.role !== "neckline").map((p) => [poly[p.index]!.date, p.price])).toEqual([["2026-10-23", 7372.5], ["2026-11-19", 7238]]);
    // our neckline is the highest high between the lows (8,277 on 12 Nov); StockScans uses the highest close (8,080.50)
    expect(m.trigger).toBe(8277);
  });
});
