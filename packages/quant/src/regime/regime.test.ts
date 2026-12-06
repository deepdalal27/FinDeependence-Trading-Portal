import { describe, expect, it } from "vitest";
import { BreadthAccumulator, breadthFromCloses, type BreadthPoint } from "./breadth.js";
import { marketRegime, regimeSeries, trendSeries, type IndexBarLike } from "./market.js";
import { EqualWeightComposites } from "./composite.js";
import { quadrantOf, sectorStrength } from "./sectors.js";
import { historicalVolatility } from "../volatility.js";

/** Business-day dates from 2024-01-01. */
function dates(n: number, start = "2024-01-01"): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  while (out.length < n) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Index bars from a path of closes, with a high and low 0.5% around each close. */
const bars = (closes: number[], ds = dates(closes.length)): IndexBarLike[] => closes.map((c, i) => ({ date: ds[i]!, close: c, high: c * 1.005, low: c * 0.995 }));
const geometric = (n: number, daily: number, start = 100) => Array.from({ length: n }, (_, i) => start * (1 + daily) ** i);
const walk = (n: number, seed: number, drift = 0, vol = 0.01) => {
  const r = mulberry32(seed);
  const out = [100];
  for (let i = 1; i < n; i++) out.push(out[i - 1]! * (1 + drift + vol * (r() * 2 - 1)));
  return out;
};

describe("breadth from stock closes", () => {
  it("counts advances, stocks above their averages and 52-week highs per date", () => {
    const ds = dates(260);
    const up = geometric(260, 0.002).map((c, i) => ({ date: ds[i]!, close: c }));
    const down = geometric(260, -0.002).map((c, i) => ({ date: ds[i]!, close: c }));
    const flat = ds.map((date) => ({ date, close: 50 }));
    const pts = breadthFromCloses([up, down, flat]);
    expect(pts).toHaveLength(260);
    expect(pts[0]).toMatchObject({ traded: 0, with50: 0 });
    const last = pts.at(-1)!;
    expect(last).toMatchObject({ traded: 3, advances: 1, declines: 1, unchanged: 1, with50: 3, above50: 1, with200: 3, above200: 1, with252: 3, newHighs: 1, newLows: 1 });
    expect(pts[49]).toMatchObject({ with50: 3, above50: 1 }); // the 50th session is the first with an average
    expect(pts[250]).toMatchObject({ with252: 0 });
    expect(pts[251]).toMatchObject({ with252: 3 }); // 251 earlier closes needed
  });

  it("a stock counts only on the dates it traded, and later bars never change earlier points", () => {
    const ds = dates(300);
    const a = walk(300, 1).map((c, i) => ({ date: ds[i]!, close: c }));
    const b = walk(200, 2).map((c, i) => ({ date: ds[i + 100]!, close: c })); // listed later
    const full = breadthFromCloses([a, b]);
    const cutAt = 230;
    const cut = breadthFromCloses([a.slice(0, cutAt + 1), b.filter((x) => x.date <= ds[cutAt]!)]);
    expect(cut).toEqual(full.slice(0, cutAt + 1));
    expect(full[99]!.traded).toBe(1);
    expect(full[101]!.traded).toBe(2);
  });

  it("streams one stock at a time and rejects unsorted bars", () => {
    const acc = new BreadthAccumulator();
    acc.add([{ date: "2024-01-01", close: 1 }]);
    expect(acc.stockCount).toBe(1);
    expect(() => acc.add([{ date: "2024-01-02", close: 1 }, { date: "2024-01-01", close: 2 }])).toThrow(RangeError);
  });
});

describe("trend rules", () => {
  it("a steady rise passes every rule; a steady fall passes none", () => {
    const up = trendSeries("Up", bars(geometric(300, 0.004))).at(-1)!;
    expect(up.score).toBe(100);
    expect(up.rules.map((r) => r.points)).toEqual([1, 1, 1, 1, 1, 1]);
    const down = trendSeries("Down", bars(geometric(300, -0.004))).at(-1)!;
    expect(down.score).toBe(0);
  });

  it("needs four computable rules: about 220 sessions for the full set", () => {
    const s = trendSeries("Short", bars(geometric(120, 0.004)));
    expect(s.at(-1)!.score).toBeNull(); // only 50-day, ADX and 3-month rules exist
    expect(s.at(-1)!.rules.filter((r) => r.points != null).map((r) => r.key)).toEqual(["aboveSma50", "adxDirection", "return3m"]);
    const s2 = trendSeries("Longer", bars(geometric(205, 0.004)));
    expect(s2.at(-1)!.score).toBe(100); // 200-day rules appear; the slope rule still needs 220
    expect(s2.at(-1)!.rules.find((r) => r.key === "sma200Rising")!.points).toBeNull();
  });

  it("ADX below the trending threshold counts as neutral", () => {
    // A tight sawtooth: no directional movement worth the name.
    const saw = Array.from({ length: 300 }, (_, i) => 100 + (i % 2 === 0 ? 0.2 : -0.2));
    const adxRule = trendSeries("Flat", bars(saw)).at(-1)!.rules.find((r) => r.key === "adxDirection")!;
    expect(adxRule.value!).toBeLessThan(20);
    expect(adxRule.points).toBe(0.5);
  });

  it("a bar without high and low stops ADX from that bar on, not before", () => {
    const b = bars(geometric(300, 0.004));
    const gap = b.map((x, i) => (i === 250 ? { ...x, high: null, low: null } : x));
    const s = trendSeries("Gap", gap);
    expect(s[249]!.rules.find((r) => r.key === "adxDirection")!.points).toBe(1);
    expect(s[299]!.rules.find((r) => r.key === "adxDirection")).toMatchObject({ points: null, detail: "high and low not available" });
    expect(s[249]).toEqual(trendSeries("Gap", b)[249]);
  });
});

describe("market regime", () => {
  const n = 320;
  const ds = dates(n);
  const breadthAt = (pctAbove: number): BreadthPoint[] =>
    ds.map((date) => ({ date, traded: 500, advances: 300, declines: 200, unchanged: 0, with50: 500, above50: (500 * pctAbove) / 100, with200: 500, above200: (500 * pctAbove) / 100, with252: 500, newHighs: 6, newLows: 4 }));

  it("bullish needs an up-trend and breadth of at least half", () => {
    const r = marketRegime({ benchmark: { name: "Nifty 50", bars: bars(geometric(n, 0.003), ds) }, breadth: breadthAt(70) })!;
    expect(r.label).toBe("BULLISH");
    expect(r.trend.score).toBe(100);
    // breadth = mean(70%, 70%, 60% advances, 60% highs) = 65
    expect(r.breadth.score).toBeCloseTo(65, 9);
    expect(r.score).toBeCloseTo(0.6 * 100 + 0.4 * 65, 9);
    expect(r.breadth.rules.find((x) => x.key === "advanceShare")!.detail).toMatch(/stock universe/);
  });

  it("an up-trend on narrow breadth is sideways, and says why", () => {
    const r = marketRegime({ benchmark: { name: "Nifty 50", bars: bars(geometric(n, 0.003), ds) }, breadth: breadthAt(20).map((p) => ({ ...p, advances: 100, declines: 400, newHighs: 1, newLows: 9 })) })!;
    expect(r.label).toBe("SIDEWAYS");
    expect(r.notes).toContain("trend and breadth disagree: treated as sideways");
  });

  it("bearish needs a down-trend and breadth of at most half; exchange-wide advances are preferred", () => {
    const ad = ds.map((date) => ({ date, advances: 900, declines: 2700 }));
    const r = marketRegime({ benchmark: { name: "Nifty 50", bars: bars(geometric(n, -0.003), ds) }, breadth: breadthAt(30), advanceDecline: ad })!;
    expect(r.label).toBe("BEARISH");
    expect(r.breadth.rules.find((x) => x.key === "advanceShare")).toMatchObject({ value: 25, detail: "25.0% (exchange-wide, 10 sessions)" });
  });

  it("without breadth the label comes from the trend alone, noted", () => {
    const r = marketRegime({ benchmark: { name: "Nifty 50", bars: bars(geometric(n, 0.003), ds) } })!;
    expect(r).toMatchObject({ label: "BULLISH", score: 100 });
    expect(r.notes).toContain("breadth not available: regime from the benchmark's trend alone");
  });

  it("too short a history is INSUFFICIENT_DATA, not a guess", () => {
    const r = marketRegime({ benchmark: { name: "Nifty 50", bars: bars(geometric(150, 0.003)) } })!;
    expect(r).toMatchObject({ label: "INSUFFICIENT_DATA", score: null });
  });

  it("breadth needs enough stocks on a date", () => {
    const thin = breadthAt(70).map((p) => ({ ...p, with50: 40, with200: 40, with252: 40, traded: 40 }));
    const r = marketRegime({ benchmark: { name: "Nifty 50", bars: bars(geometric(n, 0.003), ds) }, breadth: thin })!;
    expect(r.breadth.score).toBeNull();
  });

  it("volatility: India VIX against its own last year", () => {
    const vixUp = ds.map((date, i) => ({ date, close: 10 + i * 0.05 }));
    expect(marketRegime({ benchmark: { name: "Nifty 50", bars: bars(geometric(n, 0.003), ds) }, vix: vixUp })!.volatility).toMatchObject({ state: "EXTREME", vixPercentile: 100 });
    const vixDown = ds.map((date, i) => ({ date, close: 30 - i * 0.05 }));
    const v = marketRegime({ benchmark: { name: "Nifty 50", bars: bars(geometric(n, 0.003), ds) }, vix: vixDown })!.volatility;
    expect(v.state).toBe("CALM");
    expect(v.vixPercentile).toBeCloseTo(100 / 252, 9);
    expect(v.benchmarkHv20Pct).toBeCloseTo(0, 6); // a constant daily return has no volatility
  });

  it("the benchmark's 20-session volatility is annualised percent", () => {
    // Alternating +1% and −1% days: about 16% a year.
    const closes = Array.from({ length: n }, (_, i) => 100 * (i % 2 === 0 ? 1 : 1.01));
    const hv = marketRegime({ benchmark: { name: "Nifty 50", bars: bars(closes, ds) } })!.volatility.benchmarkHv20Pct!;
    expect(hv).toBeCloseTo(historicalVolatility(closes, 20).at(-1)!, 9);
    expect(hv).toBeGreaterThan(14);
    expect(hv).toBeLessThan(18);
  });

  it("leadership: smaller companies ahead of large ones by more than 2 points is broad", () => {
    const capSegments = { large: bars(geometric(n, 0.001), ds), mid: bars(geometric(n, 0.002), ds), small: bars(geometric(n, 0.003), ds) };
    const r = marketRegime({ benchmark: { name: "Nifty 50", bars: bars(geometric(n, 0.001), ds) }, capSegments })!;
    expect(r.leadership.state).toBe("BROAD");
    expect(r.leadership.largePct).toBeCloseTo((1.001 ** 63 - 1) * 100, 9);
    const r2 = marketRegime({ benchmark: { name: "Nifty 50", bars: bars(geometric(n, 0.001), ds) }, capSegments: { ...capSegments, large: bars(geometric(n, 0.004), ds) } })!;
    expect(r2.leadership.state).toBe("LARGE_CAP_LED");
  });

  it("counts sessions in the current regime and reports other indices on the same rules", () => {
    const path = [...geometric(260, 0.003), ...geometric(60, -0.004, 100 * 1.003 ** 260)];
    const series = regimeSeries({ benchmark: { name: "Nifty 50", bars: bars(path, ds) }, others: [{ name: "Nifty Bank", bars: bars(geometric(n, 0.002), ds) }] });
    const last = series.at(-1)!;
    expect(last.label).not.toBe("BULLISH");
    const firstOfRun = series.findIndex((x, i) => i > 0 && x.label === last.label && series.slice(i).every((y) => y.label === last.label));
    expect(last.since).toBe(ds[firstOfRun]);
    expect(last.sessionsInRegime).toBe(n - firstOfRun);
    expect(last.others[0]).toMatchObject({ name: "Nifty Bank", score: 100 });
  });

  it("no look-ahead: the report for a date is the same with or without later data", () => {
    const N = 400;
    const ds2 = dates(N);
    const close = walk(N, 7, 0.0004, 0.012);
    const stocks = Array.from({ length: 150 }, (_, k) => walk(N, 100 + k, 0.0003, 0.02).map((c, i) => ({ date: ds2[i]!, close: c })));
    const input = (upTo: number) => ({
      benchmark: { name: "Nifty 50", bars: bars(close, ds2).slice(0, upTo + 1) },
      vix: ds2.slice(0, upTo + 1).map((date, i) => ({ date, close: 12 + 3 * Math.sin(i / 9) })),
      breadth: breadthFromCloses(stocks.map((s) => s.slice(0, upTo + 1))),
      capSegments: { large: bars(walk(N, 8), ds2).slice(0, upTo + 1), mid: bars(walk(N, 9), ds2).slice(0, upTo + 1), small: bars(walk(N, 10), ds2).slice(0, upTo + 1) },
    });
    const full = regimeSeries(input(N - 1));
    for (const d of [230, 271, 333, 398]) {
      expect(regimeSeries(input(d)).at(-1), ds2[d]).toEqual(full[d]);
      expect(marketRegime(input(N - 1), { asOf: ds2[d] })).toEqual(full[d]);
    }
  });
});

describe("sector strength", () => {
  const n = 300;
  const ds = dates(n);
  const series = (name: string, daily: number) => ({ name, bars: geometric(n, daily).map((close, i) => ({ date: ds[i]!, close })) });
  const bench = { name: "Nifty 50", bars: geometric(n, 0.001).map((close, i) => ({ date: ds[i]!, close })) };

  it("relative return, rank and the rotation quadrant", () => {
    const r = sectorStrength([series("Strong", 0.002), series("Weak", 0.0), series("Flat", 0.001), series("Better", 0.0015), series("Worse", 0.0005)], bench);
    expect(r.asOf).toBe(ds.at(-1));
    expect(r.sectors.map((s) => s.name)).toEqual(["Strong", "Better", "Flat", "Worse", "Weak"]);
    const strong = r.sectors[0]!;
    expect(strong.returns["1M"]).toBeCloseTo((1.002 ** 21 - 1) * 100, 9);
    expect(strong.relative["1M"]).toBeCloseTo((1.002 ** 21 - 1.001 ** 21) * 100, 9);
    // A constant lead or lag keeps relative strength's momentum at 100: steadily ahead is leading, steadily behind lagging.
    expect(strong.rsMomentum!).toBeCloseTo(100, 9);
    expect(strong).toMatchObject({ rank: 1, score: 100, quadrant: "LEADING" });
    expect(r.sectors.at(-1)).toMatchObject({ name: "Weak", rank: 5, score: 0, quadrant: "LAGGING" });
    expect(r.sectors.at(-1)!.rsMomentum!).toBeCloseTo(100, 9);
    expect(r.sectors[2]).toMatchObject({ name: "Flat", rsTrend: 100, rsMomentum: 100, quadrant: "LAGGING" }); // level is not ahead
    expect(r.leading).toEqual(["Strong", "Better"]);
    expect(r.lagging).toEqual(["Worse", "Weak"]);
    expect(strong.trend).toEqual({ aboveSma50: true, aboveSma200: true, sma50AboveSma200: true });
  });

  it("a sector that turns: ahead of its relative trend but losing ground is weakening", () => {
    // Out-performs for 250 sessions, then under-performs for the last 8.
    const turning = { name: "Turning", bars: [...geometric(292, 0.003), ...geometric(8, -0.002, 100 * 1.003 ** 292)].map((close, i) => ({ date: ds[i]!, close })) };
    const s = sectorStrength([turning], bench).sectors[0]!;
    expect(s.rsTrend!).toBeGreaterThan(100);
    expect(s.rsMomentum!).toBeLessThan(100);
    expect(s.quadrant).toBe("WEAKENING");
  });

  it("a sector that turns up from behind is improving", () => {
    // Under-performs for 292 sessions, then out-performs for the last 8.
    const recovering = { name: "Recovering", bars: [...geometric(292, -0.001), ...geometric(8, 0.003, 100 * 0.999 ** 292)].map((close, i) => ({ date: ds[i]!, close })) };
    const s = sectorStrength([recovering], bench).sectors[0]!;
    expect(s.rsTrend!).toBeLessThan(100);
    expect(s.rsMomentum!).toBeGreaterThan(100);
    expect(s.quadrant).toBe("IMPROVING");
  });

  it("quadrant boundaries: changes smaller than rounding are no change", () => {
    expect(quadrantOf(101, 101)).toBe("LEADING");
    expect(quadrantOf(101, 99)).toBe("WEAKENING");
    expect(quadrantOf(99, 99)).toBe("LAGGING");
    expect(quadrantOf(99, 101)).toBe("IMPROVING");
    expect(quadrantOf(101, 100 + 1e-12)).toBe("LEADING");
    expect(quadrantOf(99, 100 + 1e-12)).toBe("LAGGING");
    expect(quadrantOf(101, 100 - 1e-12)).toBe("LEADING");
    expect(quadrantOf(100, 101)).toBe("IMPROVING"); // crossing the trend line upwards
    expect(quadrantOf(100, 99)).toBe("WEAKENING");
    expect(quadrantOf(100, 100)).toBe("LAGGING");
  });

  it("leaves out stale sectors and windows too few sectors have, and says so", () => {
    const stale = { name: "Stale", bars: series("Stale", 0.002).bars.slice(0, -1) };
    const young = { name: "Young", bars: series("Young", 0.002).bars.slice(-80) }; // 1M and 3M only
    const r = sectorStrength([series("A", 0.002), series("B", 0.001), series("C", 0.0), series("D", 0.0005), stale, young], bench);
    expect(r.sectors.find((s) => s.name === "Stale")!.excluded).toMatch(/no value on the benchmark's session/);
    const y = r.sectors.find((s) => s.name === "Young")!;
    expect(y.returns["6M"]).toBeNull();
    expect(y.rank).not.toBeNull(); // ranked on 1M and 3M
    expect(r.sectors.filter((s) => s.rank != null)).toHaveLength(5);
  });

  it("uses only sessions up to the date", () => {
    const sectors = [series("A", 0.002), series("B", 0.001), series("C", 0.0), series("D", 0.0005), series("E", -0.001)];
    const asOf = ds[200]!;
    const cut = sectorStrength(sectors.map((s) => ({ ...s, bars: s.bars.filter((b) => b.date <= asOf) })), { ...bench, bars: bench.bars.filter((b) => b.date <= asOf) });
    expect(sectorStrength(sectors, bench, { asOf })).toEqual(cut);
  });
});

describe("equal-weight composites", () => {
  const cal = dates(5);
  const closes = (xs: Array<number | null>) => xs.flatMap((c, i) => (c == null ? [] : [{ date: cal[i]!, close: c }]));

  it("averages members' daily returns; the first session with enough members is the base of 100", () => {
    const ew = new EqualWeightComposites(cal);
    ew.add(["Tech", "ALL"], closes([100, 110, 121, 121, 133.1]));
    ew.add(["Tech", "ALL"], closes([50, 50, 50, 55, 55]));
    ew.add(["Bank", "ALL"], closes([10, 10, 9, 9, 9]));
    expect(ew.groups).toEqual(["ALL", "Bank", "Tech"]);
    expect(ew.size("ALL")).toBe(3);
    const tech = ew.series("Tech", 2);
    expect(tech.map((p) => p.date)).toEqual(cal.slice(1)); // no returns on the first session
    expect(tech[0]).toEqual({ date: cal[1], close: 100, members: 2 });
    expect(tech[1]!.close).toBeCloseTo(105, 10); // (10% + 0%) / 2
    expect(tech[2]!.close).toBeCloseTo(105 * 1.05, 10);
    expect(tech[3]!.close).toBeCloseTo(105 * 1.05 * 1.05, 10);
    expect(ew.series("Bank", 2)).toEqual([]); // one member is never enough
    expect(ew.series("ALL", 3)[1]!.close).toBeCloseTo(100 * (1 + (0.1 + 0 - 0.1) / 3), 10);
  });

  it("a stock that skipped a session adds no return for the gap; dates off the calendar are ignored", () => {
    const ew = new EqualWeightComposites(cal);
    ew.add(["G"], closes([100, 100, 100, 100, 100]));
    ew.add(["G"], closes([100, null, 150, 150, 150])); // missing session 1: its 50% jump spans two sessions
    ew.add(["G"], [{ date: "2023-12-29", close: 1 }, ...closes([100, 100, 100, 100, 100])]);
    const g = ew.series("G", 2);
    expect(g.find((p) => p.date === cal[2])).toEqual({ date: cal[2], close: 100, members: 2 });
    expect(g.at(-1)!.close).toBe(100);
    expect(() => ew.add(["G"], [{ date: cal[1]!, close: 1 }, { date: cal[0]!, close: 1 }])).toThrow(RangeError);
    expect(() => new EqualWeightComposites([cal[1]!, cal[0]!])).toThrow(RangeError);
  });
});
