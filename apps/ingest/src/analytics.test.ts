import type { CorporateAction, DailyBar, IndexBar } from "@fd/core";
import { CONSTITUENT_LISTS, EQUITY_LIST_URL, type ToolCaller } from "@fd/data";
import {
  openDb, readClassificationsAsOf, readMarketRegime, readSectorStrength, readUniverseBreadth, schema, upsertCorporateActions, upsertDailyBars,
  upsertIndexBars, type DbHandle,
} from "@fd/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALL_STOCKS_COMPOSITE, RECOMPUTE_SESSIONS, runAnalytics, SECTOR_HISTORY_SESSIONS } from "./analytics.js";
import { ingestClassification } from "./jobs.js";

const noCalls: ToolCaller = { serverId: "none", callTool: async () => ({ text: "", isError: true }) };
let h: DbHandle;
beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
}, 60_000);
afterAll(async () => h?.close());

/** Business days from 2025-06-02. */
function dates(n: number): string[] {
  const out: string[] = [];
  const d = new Date("2025-06-02T00:00:00Z");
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
const path = (n: number, drift: number, seed: number, vol = 0.01) => {
  const r = mulberry32(seed);
  const out = [100];
  for (let i = 1; i < n; i++) out.push(out[i - 1]! * (1 + drift + vol * (r() * 2 - 1)));
  return out;
};

const N = 300;
const ds = dates(N);
const prov = (source: "NSE_BHAVCOPY_MCP" | "NSE_PUBLIC_FILES") => ({ source, tool: "test", retrievedAt: "2026-03-20T12:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null });
const indexBars = (name: string, closes: number[]): IndexBar[] =>
  closes.map((c, i) => ({ indexName: name, date: ds[i]!, open: c, high: c * 1.004, low: c * 0.996, close: c, volume: null, turnoverCr: null, pe: null, pb: null, divYield: null, provenance: prov("NSE_BHAVCOPY_MCP") }));
const stockBars = (symbol: string, closes: number[], series = "EQ"): DailyBar[] =>
  closes.map((c, i) => ({
    symbol, series, date: ds[i]!, open: c, high: c * 1.01, low: c * 0.99, close: c, prevClose: null, last: null, volume: 10_000, tradedValue: c * 10_000, vwap: null,
    deliveryQty: null, provenance: prov("NSE_BHAVCOPY_MCP"),
  }));

// Three NSE sectors of 40 stocks each: IT rising fastest, banks slower, metals falling.
const SECTORS = [
  { sector: "Information Technology", prefix: "IT", drift: 0.003 },
  { sector: "Financial Services", prefix: "FIN", drift: 0.001 },
  { sector: "Metals & Mining", prefix: "MET", drift: -0.0015 },
];
const symbols = SECTORS.flatMap((s) => Array.from({ length: 40 }, (_, k) => ({ symbol: `${s.prefix}${k}`, ...s })));

function fakeFiles(): (url: string) => Promise<string> {
  const header = "Company Name,Industry,Symbol,Series,ISIN Code";
  const row = (s: (typeof symbols)[number], i: number) => `${s.symbol} Ltd.,${s.sector},${s.symbol},EQ,INE${String(i).padStart(9, "0")}`;
  const lists: Record<string, string[]> = {
    nifty50: symbols.slice(0, 50).map(row),
    nifty100: symbols.slice(0, 100).map(row),
    midcap150: symbols.slice(100).map((s, i) => row(s, i + 100)),
    smallcap250: [],
    microcap250: [],
    totalmarket: symbols.map(row),
  };
  const equity = ["SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE", ...symbols.map((s, i) => `${s.symbol},${s.symbol} Limited,EQ,01-JAN-2010,10,1,INE${String(i).padStart(9, "0")},10`)];
  return async (url) => {
    if (url === EQUITY_LIST_URL) return equity.join("\n");
    const src = CONSTITUENT_LISTS.find((x) => x.url === url)!;
    return [header, ...lists[src.key]!].join("\n");
  };
}

describe("classification job", () => {
  it("stores the classification; a file in a new format fails the run and keeps the old one", async () => {
    const deps = { db: h.db, bhavcopy: noCalls, live: noCalls, fetchText: fakeFiles(), now: () => new Date("2026-03-20T12:00:00Z") };
    const ok = await ingestClassification(deps);
    expect(ok).toMatchObject({ status: "SUCCEEDED", stocks: 120, added: 120 });
    const rows = await readClassificationsAsOf(h.db, "2026-03-20");
    expect(rows.find((r) => r.symbol === "IT0")).toMatchObject({ sector: "Information Technology", marketCapCategory: "LARGE" });
    expect(rows.find((r) => r.symbol === "MET39")).toMatchObject({ marketCapCategory: "MID" });

    const broken = { ...deps, fetchText: async () => "Symbol;Sector\nX;Y", now: () => new Date("2026-03-21T12:00:00Z") };
    await expect(ingestClassification(broken)).rejects.toThrow(/unexpected header/);
    const runs = await h.db.select().from(schema.ingestionRuns);
    expect(runs.filter((r) => r.kind === "classification").map((r) => r.status).sort()).toEqual(["FAILED", "SUCCEEDED"]);
    expect((await readClassificationsAsOf(h.db, "2026-03-21")).length).toBe(120);
  });
});

describe("analytics job (real database, stored bars only)", () => {
  const paths = symbols.map((s, k) => path(N, s.drift, 1000 + k));
  // IT7 splits 1:5 on a session when its real price rises: stored prices drop to a fifth, as published.
  const it7 = paths[7]!;
  const splitAt = it7.findIndex((c, i) => i >= 260 && c > it7[i - 1]!);

  beforeAll(async () => {
    const bars: DailyBar[] = [];
    symbols.forEach((s, k) => bars.push(...stockBars(s.symbol, paths[k]!)));
    const split = ds[splitAt]!;
    for (const b of bars) {
      if (b.symbol === "IT7" && b.date >= split) Object.assign(b, { open: b.open / 5, high: b.high / 5, low: b.low / 5, close: b.close / 5, volume: b.volume * 5 });
    }
    await upsertDailyBars(h.db, bars);
    const action: CorporateAction = { symbol: "IT7", exDate: split, actionType: "SPLIT", purpose: "Split from Rs 10 to Rs 2", adjustmentFactor: 0.2, provenance: prov("NSE_BHAVCOPY_MCP") };
    await upsertCorporateActions(h.db, [action]);
    await upsertIndexBars(h.db, [
      ...indexBars("Nifty 50", path(N, 0.001, 1, 0.006)),
      ...indexBars("India VIX", path(N, 0, 2, 0.03).map((x) => x / 7)),
      ...indexBars("Nifty 100", path(N, 0.001, 3, 0.006)),
      ...indexBars("Nifty Midcap 150", path(N, 0.0015, 4, 0.008)),
      ...indexBars("Nifty Smallcap 250", path(N, 0.002, 5, 0.01)),
      ...indexBars("Nifty IT", path(N, 0.003, 6, 0.008)),
      ...indexBars("Nifty Bank", path(N, 0.001, 7, 0.008)),
      ...indexBars("Nifty Metal", path(N, -0.0015, 8, 0.01)),
      ...indexBars("Nifty PSE", path(N, 0.0005, 9, 0.01)),
    ]);
  }, 60_000);

  it("first run computes every session; the split is adjusted, not counted as a crash", async () => {
    const res = await runAnalytics({ db: h.db, bhavcopy: noCalls, live: noCalls });
    expect(res).toMatchObject({ status: "SUCCEEDED", sessions: N, symbols: 120, breadthRows: N, regimeRows: N });
    const breadth = await readUniverseBreadth(h.db, "1900-01-01", "2999-12-31");
    expect(breadth).toHaveLength(N);
    // Unadjusted, IT7 would count as a decline and a 52-week low on the split day; adjusted, it rose.
    const i = splitAt;
    const lowest = (p: number[]) => Math.min(...p.slice(i - 251, i));
    expect(breadth[i]).toMatchObject({
      traded: 120,
      advances: paths.filter((p) => p[i]! > p[i - 1]!).length,
      declines: paths.filter((p) => p[i]! < p[i - 1]!).length,
      newLows: paths.filter((p) => p[i]! < lowest(p)).length,
      with252: 120,
    });

    const latest = res.result.latest!;
    expect(latest).toBe(ds.at(-1));
    const regime = res.result.regime!;
    expect(regime.breadth.score).not.toBeNull(); // 120 stocks: enough for breadth
    expect(["BULLISH", "SIDEWAYS", "BEARISH"]).toContain(regime.label);
    expect((await readMarketRegime(h.db, latest, latest))[0]).toMatchObject({ date: latest, label: regime.label, benchmark: "Nifty 50" });

    const sectors = await readSectorStrength(h.db, latest);
    const idx = sectors.filter((s) => s.scheme === "SECTOR_INDEX");
    // Fewer than 5 sectors here, so no window is scored and none is ranked (production has about two dozen).
    expect(idx.map((s) => [s.name, s.rank])).toEqual([["Nifty Bank", null], ["Nifty IT", null], ["Nifty Metal", null]]);
    expect(idx.find((s) => s.name === "Nifty IT")!.relative3m!).toBeGreaterThan(idx.find((s) => s.name === "Nifty Metal")!.relative3m!);
    expect(sectors.filter((s) => s.scheme === "THEMATIC_INDEX").map((s) => s.name)).toEqual(["Nifty PSE"]);
    const ew = sectors.filter((s) => s.scheme === "SECTOR_EQUAL_WEIGHT");
    expect(ew.map((s) => s.name)).toEqual(["Financial Services", "Information Technology", "Metals & Mining"]); // unranked: fewer than 5 sectors
    expect(ew.find((s) => s.name === "Information Technology")).toMatchObject({ members: 40 });
    expect(ew.find((s) => s.name === "Information Technology")!.relative3m!).toBeGreaterThan(ew.find((s) => s.name === "Metals & Mining")!.relative3m!);
    expect(ew.find((s) => s.name === "Metals & Mining")!.above200Pct!).toBeLessThan(ew.find((s) => s.name === "Information Technology")!.above200Pct!);
    expect(res.result.sectorComposites!.benchmark).toBe(ALL_STOCKS_COMPOSITE);
    const days = await h.db.selectDistinct({ d: schema.sectorStrength.date }).from(schema.sectorStrength);
    expect(days).toHaveLength(SECTOR_HISTORY_SESSIONS);
  });

  it("later runs recompute only the recent sessions, and agree with the first run", async () => {
    const before = await readMarketRegime(h.db, "1900-01-01", "2999-12-31");
    const res = await runAnalytics({ db: h.db, bhavcopy: noCalls, live: noCalls });
    expect(res).toMatchObject({ status: "SUCCEEDED", sessions: RECOMPUTE_SESSIONS, breadthRows: RECOMPUTE_SESSIONS });
    const after = await readMarketRegime(h.db, "1900-01-01", "2999-12-31");
    const strip = (rows: typeof before) => rows.map(({ computedAt: _c, runId: _r, ...r }) => r);
    expect(strip(after)).toEqual(strip(before));
  });
});
