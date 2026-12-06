import { describe, expect, it } from "vitest";
import { loadPolycab } from "./__fixtures__/load.js";
import type { PriceBar } from "./engine.js";
import { resample } from "./resample.js";

const bar = (date: string, o: number, h: number, l: number, c: number, v: number, tv: number | null = v * c): PriceBar => ({
  date, open: o, high: h, low: l, close: c, volume: v, tradedValue: tv,
});

describe("resample", () => {
  const days = [
    bar("2026-11-26", 10, 12, 9, 11, 100), // Thu
    bar("2026-11-27", 11, 13, 10, 12, 200), // Fri
    bar("2026-11-30", 12, 12.5, 8, 9, 300), // Mon (new week, still November)
    bar("2026-12-01", 9, 10, 8.5, 9.5, 400, null), // Tue (December)
    bar("2026-12-02", 9.5, 11, 9, 10.5, 500), // Wed
  ];
  it("weeks: first open, highest high, lowest low, last close, summed volume, dated by the last session", () => {
    const w = resample(days, "week");
    expect(w.map((x) => [x.periodStart, x.date, x.open, x.high, x.low, x.close, x.volume, x.sessions])).toEqual([
      ["2026-11-26", "2026-11-27", 10, 13, 9, 12, 300, 2],
      ["2026-11-30", "2026-12-02", 12, 12.5, 8, 10.5, 1200, 3],
    ]);
    expect(w[0]!.tradedValue).toBe(100 * 11 + 200 * 12);
    expect(w[1]!.tradedValue).toBeNull(); // one session without traded value: no total is invented
    expect(w.map((x) => x.partial)).toEqual([false, true]); // Wednesday: the week can still have sessions
  });
  it("months, and a finished last period is not partial", () => {
    const m = resample(days, "month");
    expect(m.map((x) => [x.date, x.open, x.close, x.sessions])).toEqual([["2026-11-30", 10, 9, 3], ["2026-12-02", 9, 10.5, 2]]);
    expect(resample(days.slice(0, 3), "month").at(-1)!.partial).toBe(false); // 30 Nov is the month's last weekday
  });
  it("real data: POLYCAB's 260 sessions make 55 weeks whose volumes add up", () => {
    const poly = loadPolycab();
    const w = resample(poly, "week");
    expect(w.reduce((s, x) => s + x.sessions, 0)).toBe(poly.length);
    expect(w.reduce((s, x) => s + x.volume, 0)).toBe(poly.reduce((s, x) => s + x.volume, 0));
    expect(w).toHaveLength(55);
    expect(w.at(-1)!.date).toBe("2026-12-04");
    expect(w.at(-1)!.partial).toBe(false); // a Friday
  });
  it("rejects unsorted bars", () => {
    expect(() => resample([days[1]!, days[0]!], "week")).toThrow(RangeError);
  });
});
