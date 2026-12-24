import { describe, expect, it } from "vitest";
import type { PriceBar } from "../engine.js";
import type { FundamentalReport } from "../fundamentals/report.js";
import type { RegimeReport } from "../regime/market.js";
import type { SectorStrength } from "../regime/sectors.js";
import { adverseEventsFilter, DEFAULT_SCORING_CONFIG, fundamentalScores, scoreStocks, stockFeatures, type FundamentalScores, type StockFeatures } from "./score.js";

function dates(n: number): string[] {
  const out: string[] = [];
  const d = new Date("2025-01-01T00:00:00Z");
  while (out.length < n) {
    if (d.getUTCDay() % 6 !== 0) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const N = 300;
const ds = dates(N);
/** Bars on a random walk with drift; up days trade more volume than down days when `upVolume` > 1. */
function walk(seed: number, drift: number, vol = 0.012, opts: { upVolume?: number; value?: number } = {}): PriceBar[] {
  const r = mulberry32(seed);
  const out: PriceBar[] = [];
  let c = 100;
  for (let i = 0; i < N; i++) {
    const prev = c;
    c = i === 0 ? 100 : prev * (1 + drift + vol * (r() * 2 - 1));
    const open = i === 0 ? c : prev * (1 + vol * 0.3 * (r() * 2 - 1));
    const high = Math.max(open, c) * (1 + vol * 0.5 * r());
    const low = Math.min(open, c) * (1 - vol * 0.5 * r());
    const volume = Math.round(100_000 * (c >= prev ? (opts.upVolume ?? 1) : 1) * (0.8 + 0.4 * r()));
    out.push({ date: ds[i]!, open, high, low, close: c, volume, tradedValue: (opts.value ?? 1) * c * volume });
  }
  return out;
}
const bench = walk(1, 0.0005, 0.008).map((b) => ({ date: b.date, close: b.close }));
const asOf = ds.at(-1)!;
const feats = (symbol: string, bars: PriceBar[], series = "EQ") => stockFeatures({ symbol, bars, series, benchmark: bench });

describe("stock features", () => {
  const up = feats("UP", walk(11, 0.004, 0.01, { upVolume: 1.6 }));
  const down = feats("DOWN", walk(12, -0.004, 0.01));

  it("a steady advance on rising volume scores high on trend, momentum and volume; a decline scores low", () => {
    expect(up.components.trend.score!).toBeGreaterThanOrEqual(80);
    expect(up.components.momentum.score!).toBeGreaterThanOrEqual(60);
    expect(up.components.volume.score!).toBeGreaterThanOrEqual(60);
    expect(down.components.trend.score!).toBeLessThanOrEqual(25);
    expect(down.components.momentum.score!).toBeLessThan(up.components.momentum.score!);
    // every rule says what it measured
    for (const r of up.components.trend.rules) expect(r.detail.length).toBeGreaterThan(0);
  });

  it("delivery data is listed as not assessed, never as zero", () => {
    const d = up.components.volume.rules.find((r) => r.key === "delivery")!;
    expect(d).toMatchObject({ points: null, value: null });
    expect(d.detail).toMatch(/not assessed/);
  });

  it("returns against the benchmark and risk measures", () => {
    const i = N - 1;
    expect(up.returns.r3m).toBeCloseTo((up.close! / walk(11, 0.004, 0.01, { upVolume: 1.6 })[i - 63]!.close - 1) * 100, 9);
    expect(up.returns.rel3m).toBeCloseTo(up.returns.r3m! - (bench[i]!.close / bench[i - 63]!.close - 1) * 100, 9);
    expect(up.risk.hv20Pct!).toBeGreaterThan(5);
    expect(up.risk.hv20Pct!).toBeLessThan(40);
    expect(up.risk.medianTradedValueCr!).toBeGreaterThan(0);
    expect(up.risk.beta).not.toBeNull();
  });

  it("too short a history gives null components, not guesses", () => {
    const f = feats("NEW", walk(13, 0.002).slice(0, 15));
    expect(f.components.trend.score).toBeNull();
    expect(f.components.trend.note).toMatch(/rules computable/);
    expect(f.returns.r3m).toBeNull();
    expect(f.risk.maxDrawdown1yPct).toBeNull();
  });
});

describe("composite score", () => {
  const regime = { label: "BULLISH", score: 80 } as RegimeReport;
  const sector = (name: string, score: number, r3m: number): SectorStrength => ({
    name, date: asOf, close: 100, returns: { "1W": null, "1M": null, "3M": r3m, "6M": null, "1Y": null }, relative: { "1W": null, "1M": null, "3M": null, "6M": null, "1Y": null },
    rsTrend: 101, rsMomentum: 100.5, quadrant: "LEADING", trend: { aboveSma50: true, aboveSma200: true, sma50AboveSma200: true }, score, rank: 1, excluded: null,
  });
  const sectors = new Map([["Information Technology", sector("Information Technology", 90, 4)]]);
  const ctx = { asOf, regime, sectors, sectorOf: (s: string) => (s.startsWith("IT") ? "Information Technology" : null), capCategoryOf: () => "LARGE" };

  it("weights are spread over the components available; investment needs fundamentals", () => {
    const f = feats("IT1", walk(21, 0.003, 0.01, { upVolume: 1.4, value: 50 }));
    const [s] = scoreStocks([f], ctx);
    const c = s!.components;
    const pos = s!.horizons.POSITIONAL;
    expect(pos.status).toBe("SCORED");
    expect(pos.coverage).toBeCloseTo(0.75, 9);
    const w = DEFAULT_SCORING_CONFIG.profiles.POSITIONAL.weights;
    const used = (["trend", "momentum", "volume", "priceAction", "relativeStrength", "regime"] as const);
    const expected = used.reduce((a, k) => a + c[k].score! * w[k], 0) / used.reduce((a, k) => a + w[k], 0);
    expect(pos.composite!).toBeCloseTo(expected, 9);
    expect(pos.reasons.join(" ")).toMatch(/fundamental quality, valuation not available/);
    expect(s!.horizons.SWING).toMatchObject({ status: "SCORED", coverage: 1 });
    expect(s!.horizons.INVESTMENT).toMatchObject({ status: "INSUFFICIENT_DATA", composite: null });
    expect(s!.horizons.INVESTMENT.reasons.join(" ")).toMatch(/missing fundamental quality, valuation/);
    expect(c.regime.rules.map((r) => r.points)).toEqual([0.8, 0.9]);
    expect(c.relativeStrength.rules.find((r) => r.key === "relSector3m")!.value).toBeCloseTo(f.returns.r3m! - 4, 9); // sector's 3M return is 4%
    expect(s!.summary.fundamental).toBeNull();
    expect(s!.capCategory).toBe("LARGE");
  });

  it("momentum percentile ranks 6-month returns across the stocks scored on the latest session", () => {
    const fs = [feats("A", walk(31, 0.001)), feats("B", walk(32, 0.003)), feats("C", walk(33, -0.002))];
    const order = [...fs].sort((x, y) => x.returns.r6m! - y.returns.r6m!).map((f) => f.symbol);
    const scored = new Map(scoreStocks(fs, ctx).map((s) => [s.symbol, s.components.relativeStrength.rules.find((r) => r.key === "momentumPercentile")!.value]));
    expect(order.map((sym) => scored.get(sym))).toEqual([0, 50, 100]);
  });

  it("hard filters: a high score never overrides them", () => {
    const strong = walk(41, 0.004, 0.01, { upVolume: 1.6 });
    const illiquid = scoreStocks([feats("THIN", strong.map((b) => ({ ...b, tradedValue: 1e5 })))], ctx)[0]!;
    expect(illiquid.filters.find((f) => f.code === "LIQUIDITY")!.status).toBe("FAIL");
    expect(illiquid.horizons.SWING.status).toBe("BLOCKED");
    expect(illiquid.horizons.SWING.composite!).toBeGreaterThan(50); // shown, but blocked
    expect(illiquid.horizons.SWING.reasons).toContain("blocked by LIQUIDITY");

    const t4t = scoreStocks([feats("T4T", walk(42, 0.004, 0.01, { value: 50 }), "BE")], ctx)[0]!;
    expect(t4t.filters.find((f) => f.code === "TRADE_FOR_TRADE")!.status).toBe("FAIL");

    const wild = scoreStocks([feats("WILD", walk(43, 0, 0.12, { value: 50 }))], ctx)[0]!;
    expect(wild.filters.find((f) => f.code === "EXTREME_VOLATILITY")!.status).toBe("FAIL");
    expect(wild.risk.level).toMatch(/HIGH|EXTREME/);

    const stale = scoreStocks([feats("OLD", walk(44, 0.004, 0.01, { value: 50 }).slice(0, -1))], ctx)[0]!;
    expect(stale.filters[0]).toMatchObject({ code: "STALE_DATA", status: "FAIL" });
    expect(stale.horizons.SWING).toMatchObject({ status: "INSUFFICIENT_DATA", composite: null });

    const calm = scoreStocks([feats("CALM", walk(45, 0.0005, 0.004, { value: 500 }))], ctx)[0]!;
    expect(calm.filters.filter((f) => f.status === "FAIL")).toEqual([]);
    expect(calm.filters.find((f) => f.code === "ADVERSE_EVENTS")!.status).toBe("NOT_ASSESSED");
    expect(calm.risk.level).toBe("LOW");
  });

  it("adverse news: two outlets on the same event block, one is a caution, silence is not proof", () => {
    const adverse = (tag: string, ...domains: string[]) => domains.map((d) => ({ tag, domain: d, outlet: d.toUpperCase(), title: "t", publishedAt: "2026-12-01T00:00:00Z" }));
    const news = (own?: { headlines: number; adverse: ReturnType<typeof adverse> }) => ({
      since: "2026-11-24", days: 10, covered: new Set(["AAA"]), bySymbol: new Map(own ? [["AAA", own]] : []),
    });
    expect(adverseEventsFilter("AAA", null).status).toBe("NOT_ASSESSED");
    expect(adverseEventsFilter("BBB", news()).status).toBe("NOT_ASSESSED"); // a name not known is not a clean record
    expect(adverseEventsFilter("AAA", news())).toMatchObject({ status: "PASS", detail: expect.stringContaining("no headline named the company") as string });
    const one = adverseEventsFilter("AAA", news({ headlines: 3, adverse: adverse("RAID", "a.in", "a.in") }));
    expect(one.status).toBe("PASS"); // the same site twice is one report
    expect(one.caution).toContain("A.IN");
    expect(adverseEventsFilter("AAA", news({ headlines: 2, adverse: [...adverse("RAID", "a.in"), ...adverse("DEFAULT", "b.in")] })).status).toBe("PASS");
    const two = adverseEventsFilter("AAA", news({ headlines: 2, adverse: adverse("DEFAULT", "a.in", "b.in") }));
    expect(two).toMatchObject({ status: "FAIL", detail: expect.stringContaining("A.IN, B.IN") as string });
    const blocked = scoreStocks([feats("AAA", walk(45, 0.0005, 0.004, { value: 500 }))], { ...ctx, news: news({ headlines: 2, adverse: adverse("DEFAULT", "a.in", "b.in") }) })[0]!;
    expect(blocked.horizons.SWING.status).toBe("BLOCKED");
  });

  it("fundamentals, when supplied, complete the investment horizon; a critical red flag blocks it", () => {
    const quality = { key: "fundamentalQuality" as const, score: 75, rules: [], note: null };
    const valuation = { key: "valuation" as const, score: 50, rules: [], note: null };
    const ok: FundamentalScores = { quality, valuation, criticalFlags: [], asOf: "2026-11-14" };
    const f = feats("IT2", walk(51, 0.002, 0.01, { value: 50 }));
    const s = scoreStocks([f], { ...ctx, fundamentals: new Map([["IT2", ok]]) })[0]!;
    expect(s.horizons.INVESTMENT.status).toBe("SCORED");
    expect(s.horizons.POSITIONAL.coverage).toBe(1);
    expect(s.summary.fundamental).toBeCloseTo((75 * 15 + 50 * 10) / 25, 9);
    const bad = scoreStocks([f], { ...ctx, fundamentals: new Map([["IT2", { ...ok, criticalFlags: ["Promoter pledge 40%"] }]]) })[0]!;
    expect(bad.filters.find((x) => x.code === "CRITICAL_RED_FLAG")).toMatchObject({ status: "FAIL", detail: "Promoter pledge 40%" });
    expect(bad.horizons.INVESTMENT.status).toBe("BLOCKED");
  });
});

describe("fundamental components from a Phase 3c report", () => {
  const metric = (key: string, value: number | null) => ({ key, section: "returns", label: key, value, unit: "pct", period: "FY26", basis: "calculated", formula: "", reason: value == null ? "not reported" : null, note: null });
  const report = (metrics: Record<string, number | null>, flags: Array<{ severity: "INFO" | "WARNING" | "CRITICAL"; title: string }> = [], status: "OK" | "INSUFFICIENT_DATA" = "OK") =>
    ({
      symbol: "X", status, insufficient: status === "OK" ? [] : ["no annual statements"], asOf: "2026-11-14",
      metrics: Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, metric(k, v)])),
      redFlags: flags.map((f) => ({ code: "C", severity: f.severity, title: f.title, facts: [], interpretation: "" })),
    }) as unknown as FundamentalReport;

  it("scores each metric against stated bands and lists critical flags", () => {
    const fs = fundamentalScores(report({ roePct: 18, rocePct: 12, revenueCagr3y: 4, patCagr3y: 11, debtToEquity: 1.5, interestCoverage: 6, cfoToPat3yPct: 85, peOwnHistoryPercentile: 20, peg: -1, fcfYieldPct: 3, earningsYieldPct: 2 },
      [{ severity: "WARNING", title: "Receivables up" }]));
    expect(Object.fromEntries(fs.quality.rules.map((r) => [r.key, r.points]))).toEqual({
      roePct: 1, rocePct: 0.5, revenueCagr3y: 0, patCagr3y: 1, debtToEquity: 0, interestCoverage: 1, cfoToPat3yPct: 1, redFlags: 0.5,
    });
    expect(fs.quality.score).toBeCloseTo((100 * 5) / 8, 9);
    expect(Object.fromEntries(fs.valuation.rules.map((r) => [r.key, r.points]))).toEqual({ peOwnHistoryPercentile: 1, peg: null, fcfYieldPct: 0.5, earningsYieldPct: 0 });
    expect(fs.valuation.score).toBeCloseTo(50, 9);
    expect(fs.criticalFlags).toEqual([]);
    const crit = fundamentalScores(report({ roePct: 18 }, [{ severity: "CRITICAL", title: "Auditor resigned" }]));
    expect(crit.criticalFlags).toEqual(["Auditor resigned"]);
    expect(crit.quality.score).toBeNull(); // 2 of 8 rules computable
  });

  it("an INSUFFICIENT_DATA report gives no fundamental scores", () => {
    const fs = fundamentalScores(report({}, [], "INSUFFICIENT_DATA"));
    expect(fs.quality).toMatchObject({ score: null });
    expect(fs.quality.note).toMatch(/no annual statements/);
  });
});

it("features are plain data (they are stored and passed between steps)", () => {
  const f: StockFeatures = feats("JSON", walk(61, 0.001));
  expect(JSON.parse(JSON.stringify(f))).toEqual(f);
});
