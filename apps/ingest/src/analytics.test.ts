import type { CorporateAction, DailyBar, IndexBar } from "@fd/core";
import { assembleBundle, CONSTITUENT_LISTS, encodeBundlePayload, EQUITY_LIST_URL, periodsFromFiling, readResultsFiling, type ToolCaller } from "@fd/data";
import { manufacturerFilings } from "@fd/data/fixtures/filings";
import {
  openDb, readBacktestRuns, readClassificationsAsOf, readCurrentSignals, readMarketRegime, readSectorStrength, readSignalLog, readStockScores, readUniverseBreadth, schema,
  upsertBundles, upsertCorporateActions, upsertDailyBars, upsertIndexBars, type DbHandle,
} from "@fd/db";
import type { StockScore } from "@fd/quant";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALL_STOCKS_COMPOSITE, RECOMPUTE_SESSIONS, runAnalytics, SCORE_BARS, SECTOR_HISTORY_SESSIONS } from "./analytics.js";
import { publicIssues, summarizeAnalytics } from "./log-summary.js";
import { runBacktest } from "./backtest.js";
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
const stockBars = (symbol: string, closes: number[], volume = 10_000): DailyBar[] =>
  closes.map((c, i) => ({
    symbol, series: "EQ", date: ds[i]!, open: c, high: c * 1.01, low: c * 0.99, close: c, prevClose: null, last: null, volume, tradedValue: c * volume, vwap: null,
    deliveryQty: null, provenance: prov("NSE_BHAVCOPY_MCP"),
  }));

// Three NSE sectors of 40 stocks each: IT rising fastest, banks slower, metals falling.
const SECTORS = [
  { sector: "Information Technology", prefix: "IT", drift: 0.003 },
  { sector: "Financial Services", prefix: "FIN", drift: 0.001 },
  { sector: "Metals & Mining", prefix: "MET", drift: -0.0015 },
];
const symbols = SECTORS.flatMap((s) => Array.from({ length: 40 }, (_, k) => ({ symbol: `${s.prefix}${k}`, ...s })));
/** The first 60 stocks (IT and half the banks) trade about ₹2 crore or more a day; the rest about ₹10 lakh, below the liquidity filter. */
const LIQUID = 60;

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

// The classification is downloaded after the last stored session (bars end 2026-07-24), as on a weekend: the
// analytics must still find it.
describe("classification job", () => {
  it("stores the classification; a file in a new format fails the run and keeps the old one", async () => {
    const deps = { db: h.db, bhavcopy: noCalls, live: noCalls, fetchText: fakeFiles(), now: () => new Date("2026-08-02T12:00:00Z") };
    const ok = await ingestClassification(deps);
    expect(ok).toMatchObject({ status: "SUCCEEDED", stocks: 120, added: 120 });
    const rows = await readClassificationsAsOf(h.db, "2026-08-02");
    expect(rows.find((r) => r.symbol === "IT0")).toMatchObject({ sector: "Information Technology", marketCapCategory: "LARGE" });
    expect(rows.find((r) => r.symbol === "MET39")).toMatchObject({ marketCapCategory: "MID" });

    const broken = { ...deps, fetchText: async () => "Symbol;Sector\nX;Y", now: () => new Date("2026-08-03T12:00:00Z") };
    await expect(ingestClassification(broken)).rejects.toThrow(/unexpected header/);
    const runs = await h.db.select().from(schema.ingestionRuns);
    expect(runs.filter((r) => r.kind === "classification").map((r) => r.status).sort()).toEqual(["FAILED", "SUCCEEDED"]);
    expect((await readClassificationsAsOf(h.db, "2026-08-03")).length).toBe(120);
  });
});

describe("analytics job (real database, stored bars only)", () => {
  const paths = symbols.map((s, k) => path(N, s.drift, 1000 + k));
  // IT7 splits 1:5 on a session when its real price rises: stored prices drop to a fifth, as published.
  const it7 = paths[7]!;
  const splitAt = it7.findIndex((c, i) => i >= 260 && c > it7[i - 1]!);

  beforeAll(async () => {
    const bars: DailyBar[] = [];
    symbols.forEach((s, k) => bars.push(...stockBars(s.symbol, paths[k]!, k < LIQUID ? 200_000 : 10_000)));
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
    // The classification is dated after the latest session, so the first download was used, and that is recorded.
    const notes = await h.db.select().from(schema.dataQualityIssues).where(eq(schema.dataQualityIssues.code, "CLASSIFICATION_AFTER_SESSION"));
    expect(notes.map((n) => [n.severity, n.message])).toEqual([["INFO", `No classification on or before ${latest}; used the first download (2026-08-02)`]]);
    const days = await h.db.selectDistinct({ d: schema.sectorStrength.date }).from(schema.sectorStrength);
    expect(days).toHaveLength(SECTOR_HISTORY_SESSIONS);

    // Scores: every stock traded on the latest session, so all 120 are scored from their last SCORE_BARS bars.
    expect(res).toMatchObject({ scores: 120 });
    const stored = await readStockScores(h.db, latest);
    expect(stored).toHaveLength(120);
    const by = new Map(stored.map((r) => [r.symbol, r]));
    const detail = (symbol: string) => by.get(symbol)!.detail as StockScore;
    expect(detail("IT0").components.trend.rules.length).toBeGreaterThan(0);
    expect(by.get("IT0")).toMatchObject({ barDate: latest, sector: "Information Technology", marketCapCategory: "LARGE", swingStatus: "SCORED", positionalStatus: "SCORED" });
    // No fundamentals in the automated pipeline: the investment horizon says so instead of guessing.
    expect(stored.every((r) => r.investmentStatus === "INSUFFICIENT_DATA" && r.investment === null)).toBe(true);
    expect(detail("IT0").horizons.INVESTMENT.reasons.join(" ")).toMatch(/missing fundamental quality, valuation/);
    // Illiquid stocks keep their composite but are blocked.
    expect(by.get("MET0")).toMatchObject({ positionalStatus: "BLOCKED", failedFilters: ["LIQUIDITY"] });
    expect(by.get("MET0")!.positional).not.toBeNull();
    expect(res.result.scoreSummary!.status.POSITIONAL).toEqual({ SCORED: LIQUID, BLOCKED: 120 - LIQUID, INSUFFICIENT_DATA: 0 });
    expect(res.result.scoreSummary!.failedFilters).toEqual({ LIQUIDITY: 120 - LIQUID });
    // Rising IT stocks outscore falling metal stocks.
    const mean = (prefix: string) => {
      const xs = stored.filter((r) => r.symbol.startsWith(prefix)).map((r) => r.positional!);
      return xs.reduce((a, b) => a + b, 0) / xs.length;
    };
    expect(mean("IT")).toBeGreaterThan(mean("MET") + 20);
    // The split is adjusted: IT7's history is the same smooth series as its peers', with no 80% "fall".
    expect(detail("IT7").risk.metrics.maxDrawdown1yPct!).toBeLessThan(40);
    expect(detail("IT7").components.trend.score).toBeGreaterThan(50);
    expect(SCORE_BARS).toBeLessThan(N); // the window, not the whole history, is scored

    // Signals: one per stock and horizon. Illiquid stocks are avoided whatever their score; rising IT stocks are
    // never a reduce or sell; nothing has fundamentals, so no investment call is made (and none is logged).
    expect(res).toMatchObject({ signals: 360 });
    const sigs = await readCurrentSignals(h.db);
    expect(sigs).toHaveLength(360);
    const call = (symbol: string, horizon: string) => sigs.find((x) => x.symbol === symbol && x.horizon === horizon)!;
    expect(call("MET0", "POSITIONAL")).toMatchObject({ recommendation: "AVOID", stop: null, since: latest });
    for (let k = 0; k < 40; k++) expect(["STRONG_BUY", "BUY", "HOLD"]).toContain(call(`IT${k}`, "POSITIONAL").recommendation);
    expect(sigs.filter((x) => x.horizon === "INVESTMENT").every((x) => x.recommendation === "INSUFFICIENT_DATA")).toBe(true);
    const buys = sigs.filter((x) => x.recommendation === "BUY" || x.recommendation === "STRONG_BUY");
    for (const b of buys) {
      expect(b.stop!).toBeLessThan(b.entryLow!);
      expect(b.target1!).toBeGreaterThan(b.entry!);
      expect(b.rewardRisk1!).toBeGreaterThanOrEqual(1.5);
    }
    // A hold stores the holder's stop and the levels above, but no entry.
    const holds = sigs.filter((x) => x.recommendation === "HOLD");
    expect(holds.length).toBeGreaterThan(0);
    for (const x of holds) expect(x).toMatchObject({ entryType: "HOLDING", entry: null, entryLow: null, entryHigh: null, stop: expect.any(Number) });
    // First calls are logged, except "insufficient data".
    const logged = await readSignalLog(h.db, { date: latest });
    expect(logged).toHaveLength(sigs.filter((x) => x.recommendation !== "INSUFFICIENT_DATA").length);
    expect(res).toMatchObject({ signalChanges: logged.length });
    expect(logged.find((l) => l.symbol === "MET0" && l.horizon === "SWING")!.change).toMatch(/^First call: Avoid/);

    // The public Actions log: the same counts, but no company.
    const company = /\b(IT|MET)\d+\b/;
    expect(JSON.stringify(summarizeAnalytics(res.result, false))).toMatch(company);
    const shown = summarizeAnalytics(res.result, true);
    expect(JSON.stringify(shown)).not.toMatch(company);
    expect(shown).toMatchObject({ latest, signals: { changes: logged.length } });
    expect(publicIssues([{ entity: "FUNDAMENTAL", code: "X", example: "IT7: 5 crore" }, { entity: "INDEX_BAR", code: "Y", example: "India VIX: no bars" }], true))
      .toEqual([{ entity: "FUNDAMENTAL", code: "X" }, { entity: "INDEX_BAR", code: "Y", example: "India VIX: no bars" }]);
  });

  it("later runs recompute only the recent sessions, and agree with the first run", async () => {
    const before = await readMarketRegime(h.db, "1900-01-01", "2999-12-31");
    const scoresAfterFirstRun = await readStockScores(h.db, ds.at(-1)!);
    const signalsLoggedBefore = (await readSignalLog(h.db, { date: ds.at(-1)! })).length;
    const res = await runAnalytics({ db: h.db, bhavcopy: noCalls, live: noCalls });
    expect(res).toMatchObject({ status: "SUCCEEDED", sessions: RECOMPUTE_SESSIONS, breadthRows: RECOMPUTE_SESSIONS });
    const after = await readMarketRegime(h.db, "1900-01-01", "2999-12-31");
    const strip = (rows: typeof before) => rows.map(({ computedAt: _c, runId: _r, ...r }) => r);
    expect(strip(after)).toEqual(strip(before));
    // Scores use the same window of bars on every run, so they agree too. (The sector composites behind the
    // relative-to-sector rule start from a different session when less history is read, so their returns can
    // differ in the last floating-point digits.)
    const latest = res.result.latest!;
    expect(res).toMatchObject({ scores: 120 });
    // The same data gives the same calls: nothing new in the log, and each call keeps the session it began.
    expect(res).toMatchObject({ signals: 360, signalChanges: 0 });
    expect((await readSignalLog(h.db, { date: latest })).length).toBe(signalsLoggedBefore);
    expect((await readCurrentSignals(h.db)).every((x) => x.since === latest)).toBe(true);
    const again = await readStockScores(h.db, latest);
    const labels = (rows: typeof again) => rows.map((r) => [r.symbol, r.barDate, r.swingStatus, r.positionalStatus, r.investmentStatus, r.riskLevel, r.failedFilters]);
    expect(labels(again)).toEqual(labels(scoresAfterFirstRun));
    again.forEach((r, i) => {
      const b = scoresAfterFirstRun[i]!;
      for (const k of ["swing", "positional", "investment", "technical", "momentum", "fundamental", "risk"] as const) {
        if (b[k] === null) expect(r[k], `${r.symbol} ${k}`).toBeNull();
        else expect(r[k]!, `${r.symbol} ${k}`).toBeCloseTo(b[k]!, 9);
      }
    });
  });

  it("a repeat with the same code and unchanged data is skipped; new data or new code computes again", async () => {
    const deps = { db: h.db, bhavcopy: noCalls, live: noCalls };
    const first = await runAnalytics(deps, { skipUnchangedFor: "commit-a" });
    expect(first).toMatchObject({ status: "SUCCEEDED", scores: 120 });
    expect(first.skipped).toBeUndefined();

    const logs: string[] = [];
    const repeat = await runAnalytics({ ...deps, log: (m: string) => logs.push(m) }, { skipUnchangedFor: "commit-a" });
    expect(repeat).toMatchObject({ status: "SUCCEEDED", skipped: 1 });
    expect(repeat.result.latest).toBeNull();
    expect(logs.join("\n")).toMatch(/unchanged .* skipped/);
    // A skipped run is recorded with the same inputs, so the next repeat is skipped too.
    expect(await runAnalytics(deps, { skipUnchangedFor: "commit-a" })).toMatchObject({ skipped: 1 });

    // New code computes; so does a stored bar written again, even with the same values.
    expect((await runAnalytics(deps, { skipUnchangedFor: "commit-b" })).skipped).toBeUndefined();
    expect(await runAnalytics(deps, { skipUnchangedFor: "commit-b" })).toMatchObject({ skipped: 1 });
    const again = stockBars("IT0", [100]).map((b) => ({ ...b, provenance: { ...b.provenance, retrievedAt: "2026-03-21T12:00:00.000Z" } }));
    const [stored] = await h.db.select().from(schema.dailyBars).where(eq(schema.dailyBars.symbol, "IT0")).orderBy(schema.dailyBars.date).limit(1);
    await upsertDailyBars(h.db, again.map((b) => ({ ...b, open: stored!.open, high: stored!.high, low: stored!.low, close: stored!.close, volume: stored!.volume, tradedValue: stored!.tradedValue })));
    expect((await runAnalytics(deps, { skipUnchangedFor: "commit-b" })).skipped).toBeUndefined();
    // Without a code version (a manual run) and with --full, nothing is skipped.
    expect((await runAnalytics(deps)).skipped).toBeUndefined();
    expect((await runAnalytics(deps, { full: true, skipUnchangedFor: "commit-b" })).skipped).toBeUndefined();
  }, 120_000);

  it("scores the investment horizon from company filings, and a critical red flag blocks every horizon", async () => {
    const latest = ds.at(-1)!;
    const assembledAt = `${latest}T14:00:00.000Z`;
    const X = "https://nsearchives.nseindia.in/corporate/xbrl/";
    // Results to March 2026 (public by mid-May), read and assembled as the filings job does. IT1's promoters have
    // pledged 40% of their shares.
    const bundle = (symbol: string, pledgedPct: number) => {
      const periods = manufacturerFilings({ symbol, firstFy: 2020, lastQuarterEnd: "2026-03-31", shares: 430_000_000 }).flatMap((f) =>
        periodsFromFiling(
          { symbol, format: f.integrated ? "INTEGRATED" : "RESULTS", basis: "CONSOLIDATED", filedAt: `${f.filedOn}T10:00:00.000Z`, xbrl: X + f.name, audited: f.audited },
          readResultsFiling(f.xml, X + f.name),
        ));
      const a = assembleBundle({
        symbol, companyName: `${symbol} Ltd.`, sector: "Information Technology", industry: null, periods, actions: [], now: new Date(assembledAt),
        shareholding: [{ periodEnd: "2026-03-31", filedAt: "2026-04-20T10:00:00.000Z", promoterPct: 55, publicPct: 45, fiiPct: 20, diiPct: 15, governmentPct: 0, shareholders: null, totalShares: 430_000_000 }],
        pledges: [{ asOf: "2026-06-30", promoterPledgedPct: pledgedPct, promoterPct: 55, allPledgedPct: (pledgedPct * 55) / 100, totalShares: 430_000_000, retrievedAt: assembledAt }],
      });
      return { symbol, assembledAt, fingerprint: "test", basis: a.basis, layout: a.layout, latestPeriod: a.latestPeriod, payload: encodeBundlePayload(a.bundle, []) };
    };
    await upsertBundles(h.db, [bundle("IT0", 0), bundle("IT1", 40)], null);

    // New fundamentals are new input: a repeat with the same code computes again.
    const res = await runAnalytics({ db: h.db, bhavcopy: noCalls, live: noCalls }, { skipUnchangedFor: "commit-b" });
    expect(res.skipped).toBeUndefined();
    expect(res.result.fundamentals).toEqual({ ok: 2, insufficient: 0, unreadable: 0 });
    const by = new Map((await readStockScores(h.db, latest)).map((r) => [r.symbol, r]));
    const detail = (symbol: string) => by.get(symbol)!.detail as StockScore;
    // IT0: quality and valuation from its filings. The investment horizon is scored; the positional one weighs them too.
    expect(by.get("IT0")).toMatchObject({ swingStatus: "SCORED", positionalStatus: "SCORED", investmentStatus: "SCORED", failedFilters: [] });
    expect(by.get("IT0")!.investment).not.toBeNull();
    expect(by.get("IT0")!.fundamental).not.toBeNull();
    expect(detail("IT0").components.fundamentalQuality.score!).toBeGreaterThan(50);
    expect(detail("IT0").components.valuation.score).not.toBeNull();
    expect(detail("IT0").horizons.POSITIONAL.weights.fundamentalQuality!).toBeGreaterThan(0);
    expect(detail("IT0").horizons.SWING.weights.fundamentalQuality).toBeUndefined();
    // IT1: the pledge is a critical red flag, so every horizon is blocked however strong the chart.
    expect(by.get("IT1")).toMatchObject({ swingStatus: "BLOCKED", positionalStatus: "BLOCKED", investmentStatus: "BLOCKED", failedFilters: ["CRITICAL_RED_FLAG"] });
    // IT2's filings have not been read: no investment call, as before.
    expect(by.get("IT2")).toMatchObject({ investmentStatus: "INSUFFICIENT_DATA", investment: null });
    const sigs = await readCurrentSignals(h.db);
    const call = (symbol: string, horizon: string) => sigs.find((x) => x.symbol === symbol && x.horizon === horizon)!;
    expect(call("IT0", "INVESTMENT").recommendation).not.toBe("INSUFFICIENT_DATA");
    for (const hz of ["SWING", "POSITIONAL", "INVESTMENT"]) expect(call("IT1", hz).recommendation).toBe("AVOID");
  }, 120_000);
});

describe("backtest job (stored bars only)", () => {
  const deps = () => ({ db: h.db, bhavcopy: noCalls, live: noCalls });
  const from = ds[N - 60]!;
  const to = ds[N - 20]!;

  it("plays each new buy forward over the sessions after its signal, and stores a summary", async () => {
    const res = await runBacktest(deps(), { horizon: "SWING", from, to, every: 2, code: "commit-x" });
    expect(res.status).toBe("SUCCEEDED");
    const s = res.summary!;
    require_(s.sessions === 21, `sessions ${s.sessions}`);
    expect(s.stocksPerSession).toBe(120);
    expect(s.newBuys).toBeGreaterThan(0);
    expect(s.newBuys).toBe(res.trades.length + s.skippedLive);
    for (const t of res.trades) {
      expect(t.signalDate >= from && t.signalDate <= to).toBe(true);
      expect(["BUY", "STRONG_BUY"]).toContain(t.recommendation);
      if (t.result.status !== "NO_ENTRY") {
        expect(t.result.entryDate > t.signalDate).toBe(true); // orders start the session after the signal
        expect(t.benchmarkReturnPct).not.toBeNull();
      }
    }
    expect(s.entered).toBe(res.trades.filter((t) => t.result.status !== "NO_ENTRY").length);
    expect(s.overall.trades + s.open).toBe(s.entered);
    expect(s.byFold.length).toBeGreaterThan(0);
    expect(s.biases.join(" ")).toMatch(/Survivorship/);
    // The portfolio over the same sessions, next to Nifty 50 held throughout.
    expect(s.portfolio.taken).toBeGreaterThan(0);
    expect(s.portfolio.taken + s.portfolio.skipped.maxPositions + s.portfolio.skipped.cash + s.portfolio.skipped.size).toBe(s.entered);
    expect(s.portfolio.curve[0]!.date).toBe(from);
    expect(s.portfolio.stats).not.toBeNull();
    expect(s.benchmark!.start).toBe(from);
    const [run] = await readBacktestRuns(h.db, 1);
    expect(run).toMatchObject({ horizon: "SWING", fromDate: from, toDate: to, code: "commit-x" });
    expect((run!.summary as typeof s).entered).toBe(s.entered);
  }, 120_000);

  it("no look-ahead: the signals up to a session do not change when later bars change", async () => {
    const signalsOf = (r: Awaited<ReturnType<typeof runBacktest>>) =>
      r.trades.map((t) => [t.symbol, t.signalDate, t.recommendation, t.confidence, t.composite].join("|"));
    const before = await runBacktest(deps(), { horizon: "SWING", from, to, every: 2 });
    // Rewrite every stock's bars after the last signal session as a crash.
    const later = ds.slice(N - 19);
    const [orig] = [await h.db.select().from(schema.dailyBars).where(eq(schema.dailyBars.date, later[0]!))];
    const crash = orig!.map((b) => ({
      symbol: b.symbol, series: b.series, date: b.date, open: b.open * 0.5, high: b.open * 0.5, low: b.open * 0.4, close: b.open * 0.45, prevClose: null, last: null,
      volume: b.volume, tradedValue: b.tradedValue, vwap: null, deliveryQty: null, provenance: prov("NSE_BHAVCOPY_MCP"),
    }));
    await upsertDailyBars(h.db, crash);
    try {
      const after = await runBacktest(deps(), { horizon: "SWING", from, to, every: 2 });
      expect(signalsOf(after)).toEqual(signalsOf(before));
      // ...while the trades open on that session see the crash.
      const hit = after.trades.filter((t) => t.result.status !== "NO_ENTRY" && t.result.exits.some((x) => x.date === later[0]));
      expect(hit.every((t) => t.result.status !== "NO_ENTRY" && t.result.exits.at(-1)!.reason.endsWith("STOP"))).toBe(true);
    } finally {
      await upsertDailyBars(h.db, orig!.map((b) => ({
        symbol: b.symbol, series: b.series, date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, prevClose: b.prevClose, last: b.last,
        volume: b.volume, tradedValue: b.tradedValue, vwap: b.vwap, deliveryQty: b.deliveryQty, provenance: prov("NSE_BHAVCOPY_MCP"),
      })));
    }
  }, 180_000);
});

describe("analytics when older index history arrives", () => {
  let g: DbHandle;
  beforeAll(async () => {
    g = await openDb({ url: null, dataDir: "memory" });
  }, 60_000);
  afterAll(async () => g?.close());

  it("rewrites stored regime rows that a longer history changes, and takes up no computed session again", async () => {
    const nifty = indexBars("Nifty 50", path(N, 0.001, 1, 0.006));
    const deps = { db: g.db, bhavcopy: noCalls, live: noCalls };
    await upsertIndexBars(g.db, nifty.slice(150)); // the newer 150 sessions: too few for the regime's warm-up
    await runAnalytics(deps);
    const short = await readMarketRegime(g.db, ds[0]!, ds[N - 1]!);
    expect(short).toHaveLength(150);
    expect(short.every((r) => r.label === "INSUFFICIENT_DATA")).toBe(true);

    await upsertIndexBars(g.db, nifty.slice(0, 150)); // older history arrives (as from NSE's archive files)
    const second = await runAnalytics(deps);
    const after = await readMarketRegime(g.db, ds[0]!, ds[N - 1]!);
    expect(after).toHaveLength(N);
    const relabelled = after.filter((r) => r.date >= ds[150]! && r.label !== "INSUFFICIENT_DATA");
    expect(relabelled.length).toBeGreaterThan(50);
    expect(second.regimeRows).toBeGreaterThanOrEqual(150 + relabelled.length);

    // The same rows as a full recomputation; then a run with nothing new rewrites only the recent sessions.
    await runAnalytics(deps, { full: true });
    const full = await readMarketRegime(g.db, ds[0]!, ds[N - 1]!);
    const key = (rows: typeof after) => rows.map((r) => [r.date, r.label, r.sessionsInRegime, r.since].join("|"));
    expect(key(full)).toEqual(key(after));
    const third = await runAnalytics(deps);
    expect(third).toMatchObject({ sessions: RECOMPUTE_SESSIONS, regimeRows: RECOMPUTE_SESSIONS });
  }, 120_000);
});

function require_(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}
