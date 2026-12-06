import type { DailyBar, LiveQuote } from "@fd/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyClassification, listSymbolsWithBars, readClassificationsAsOf, readClassificationsNearest, readEquityBars, readMarketRegime, readScalingActions, readSectorStrength,
  readStockScores, readUniverseBreadth, upsertMarketRegime, upsertSectorStrength, upsertStockScores, upsertUniverseBreadth, type ClassificationInput,
} from "./analytics.js";
import { openDb, type DbHandle } from "./client.js";
import { upsertCorporateActions, upsertDailyBars, upsertInstrumentsFromQuotes } from "./repo.js";
import { instruments } from "./schema.js";

let h: DbHandle;
beforeAll(async () => {
  h = await openDb({ url: process.env.TEST_DATABASE_URL || null, dataDir: "memory" });
}, 60_000);
afterAll(async () => h?.close());

const prov = (at: string) => ({ source: "NSE_PUBLIC_FILES" as const, tool: "test", retrievedAt: at, exchangeTimestamp: null, ingestionRunId: null });
const stock = (symbol: string, over: Partial<ClassificationInput> = {}): ClassificationInput => ({
  symbol, name: `${symbol} Ltd`, isin: null, series: "EQ", listingDate: "2010-01-04", faceValue: 10, sector: "Capital Goods",
  marketCapCategory: "MID", indices: ["Nifty Midcap 150", "Nifty 500", "Nifty Total Market"], ...over,
});

describe("classification history", () => {
  it("adds rows only for changes, marks stocks that disappear, and answers as of a date", async () => {
    const quote = (symbol: string): LiveQuote => ({
      symbol, series: "EQ", last: 1, open: null, high: null, low: null, prevClose: null, change: null, pctChange: null, volume: null, valueCr: null,
      high52w: null, low52w: null, pctChange30d: null, provenance: { source: "NSE_LIVE_MCP", tool: "t", retrievedAt: "2026-12-01T10:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null },
    });
    await upsertInstrumentsFromQuotes(h.db, ["AAA", "BBB", "CCC"].map(quote));
    const many = Array.from({ length: 20 }, (_, i) => stock(`S${String(i).padStart(2, "0")}`));

    let s = await applyClassification(h.db, "2026-12-01", [stock("AAA"), stock("BBB"), stock("CCC"), ...many], prov("2026-12-01T12:00:00.000Z"));
    expect(s).toEqual({ added: 23, changed: 0, unchanged: 0, delisted: 0, delistingSkipped: false });

    // A week later AAA moved up to large caps, CCC is gone from the files.
    s = await applyClassification(h.db, "2026-12-08", [stock("AAA", { marketCapCategory: "LARGE", indices: ["Nifty 100", "Nifty 500"] }), stock("BBB"), ...many], prov("2026-12-08T12:00:00.000Z"));
    expect(s).toEqual({ added: 0, changed: 1, unchanged: 21, delisted: 1, delistingSkipped: false });

    const before = new Map((await readClassificationsAsOf(h.db, "2026-12-05")).map((r) => [r.symbol, r]));
    expect(before.get("AAA")).toMatchObject({ marketCapCategory: "MID", validFrom: "2026-12-01", listed: true });
    expect(before.get("CCC")!.listed).toBe(true);
    const after = new Map((await readClassificationsAsOf(h.db, "2026-12-08")).map((r) => [r.symbol, r]));
    expect(after.get("AAA")).toMatchObject({ marketCapCategory: "LARGE", validFrom: "2026-12-08" });
    expect(after.get("CCC")).toMatchObject({ listed: false, marketCapCategory: "UNKNOWN", name: "CCC Ltd", indices: [] });
    expect(await readClassificationsAsOf(h.db, "2026-11-30")).toEqual([]); // nothing known before the first download
    // For analysing a session just before the first download (a Friday, downloaded on Sunday), the first one is used.
    const nearest = await readClassificationsNearest(h.db, "2026-11-27");
    expect(nearest.asOf).toBe("2026-12-01");
    expect(nearest.rows.find((r) => r.symbol === "AAA")).toMatchObject({ marketCapCategory: "MID", validFrom: "2026-12-01" });
    expect((await readClassificationsNearest(h.db, "2026-12-08")).asOf).toBe("2026-12-08");

    // Current values are copied onto instruments.
    const inst = new Map((await h.db.select().from(instruments)).map((r) => [r.symbol, r]));
    expect(inst.get("AAA")).toMatchObject({ marketCapCategory: "LARGE", sector: "Capital Goods", name: "AAA Ltd" });
    expect(inst.get("CCC")!.marketCapCategory).toBe("UNKNOWN");

    // Re-running the same day replaces that day's rows instead of adding more.
    s = await applyClassification(h.db, "2026-12-08", [stock("AAA", { marketCapCategory: "LARGE", indices: ["Nifty 100"] }), stock("BBB"), ...many], prov("2026-12-08T13:00:00.000Z"));
    expect(s.changed).toBe(1);
    expect((await readClassificationsAsOf(h.db, "2026-12-08")).find((r) => r.symbol === "AAA")!.indices).toEqual(["Nifty 100"]);
  });

  it("a download with far fewer stocks than are listed does not delist the rest", async () => {
    const s = await applyClassification(h.db, "2026-12-09", [stock("AAA")], prov("2026-12-09T12:00:00.000Z"));
    expect(s.delistingSkipped).toBe(true);
    expect(s.delisted).toBe(0);
    expect((await readClassificationsAsOf(h.db, "2026-12-09")).filter((r) => r.listed).length).toBeGreaterThan(20);
  });
});

describe("bars for analytics", () => {
  const p = { source: "NSE_BHAVCOPY_MCP" as const, tool: "get_stock_history", retrievedAt: "2026-12-06T11:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null };
  const bar = (symbol: string, series: string, date: string, close: number): DailyBar => ({
    symbol, series, date, open: close, high: close, low: close, close, prevClose: null, last: null, volume: 10, tradedValue: null, vwap: null, deliveryQty: null, provenance: p,
  });

  it("one continuous history across EQ and trade-for-trade series; debt and SME series left out", async () => {
    await upsertDailyBars(h.db, [
      bar("MOVER", "EQ", "2026-12-01", 10), bar("MOVER", "BE", "2026-12-02", 11), bar("MOVER", "BE", "2026-12-03", 12), bar("MOVER", "EQ", "2026-12-03", 12.5),
      bar("MOVER", "N1", "2026-12-02", 1000), bar("SMEONE", "SM", "2026-12-02", 50),
    ]);
    const m = await readEquityBars(h.db, ["MOVER", "SMEONE"], "2026-12-01", "2026-12-31");
    expect(m.get("MOVER")!.map((b) => [b.date, b.series, b.close])).toEqual([["2026-12-01", "EQ", 10], ["2026-12-02", "BE", 11], ["2026-12-03", "EQ", 12.5]]);
    expect(m.has("SMEONE")).toBe(false);
    expect(await listSymbolsWithBars(h.db, "2026-12-01", "2026-12-31")).toEqual(["MOVER"]);
  });

  it("split and bonus factors by symbol; dividends and factor-1 actions left out", async () => {
    await upsertCorporateActions(h.db, [
      { symbol: "MOVER", exDate: "2026-12-02", actionType: "SPLIT", purpose: "Split 10 to 2", adjustmentFactor: 0.2, provenance: p },
      { symbol: "MOVER", exDate: "2026-11-02", actionType: "DIVIDEND", purpose: "Dividend", adjustmentFactor: 1, provenance: p },
      { symbol: "OTHER", exDate: "2026-07-20", actionType: "DEMERGER", purpose: "Demerger", adjustmentFactor: 1, provenance: p },
    ]);
    const m = await readScalingActions(h.db);
    expect([...m.keys()]).toEqual(["MOVER"]);
    expect(m.get("MOVER")).toEqual([{ exDate: "2026-12-02", adjustmentFactor: 0.2, actionType: "SPLIT" }]);
  });
});

describe("derived analytics", () => {
  it("breadth, regime and sector rows upsert by their keys", async () => {
    const point = { date: "2026-12-04", traded: 1800, advances: 900, declines: 850, unchanged: 50, with50: 1700, above50: 800, with200: 1600, above200: 700, with252: 1500, newHighs: 40, newLows: 30 };
    await upsertUniverseBreadth(h.db, [point], null);
    await upsertUniverseBreadth(h.db, [{ ...point, traded: 1810 }], null);
    expect(await readUniverseBreadth(h.db, "2026-12-01", "2026-12-31")).toEqual([{ ...point, traded: 1810 }]);

    const regime = { date: "2026-12-04", benchmark: "Nifty 50", label: "BULLISH", score: 72.5, trendScore: 83.3, breadthScore: 56.6, volatilityState: "NORMAL", leadership: "MIXED", sessionsInRegime: 12, since: "2026-11-18", report: { notes: [] } };
    await upsertMarketRegime(h.db, [regime], null);
    await upsertMarketRegime(h.db, [{ ...regime, label: "SIDEWAYS" }], null);
    const [r] = await readMarketRegime(h.db, "2026-12-04", "2026-12-04");
    expect(r).toMatchObject({ label: "SIDEWAYS", score: 72.5, report: { notes: [] } });

    const row = { date: "2026-12-04", scheme: "SECTOR_INDEX" as const, name: "Nifty IT", rank: 1, score: 95, quadrant: "LEADING", rsTrend: 103.2, rsMomentum: 100.8, relative3m: 6.1, members: null, above50Pct: null, above200Pct: null, detail: { x: 1 } };
    await upsertSectorStrength(h.db, [row, { ...row, scheme: "SECTOR_EQUAL_WEIGHT", name: "Information Technology", members: 30, above50Pct: 70, above200Pct: 60 }], null);
    await upsertSectorStrength(h.db, [{ ...row, rank: 2 }], null);
    const rows = await readSectorStrength(h.db, "2026-12-04");
    expect(rows.map((x) => [x.scheme, x.name, x.rank])).toEqual([["SECTOR_EQUAL_WEIGHT", "Information Technology", 1], ["SECTOR_INDEX", "Nifty IT", 2]]);
    expect((await readSectorStrength(h.db, "2026-12-04", "SECTOR_INDEX")).length).toBe(1);
  });

  it("scores keep one row per stock: the next session replaces it, a stock not rescored keeps its last row", async () => {
    const score = {
      symbol: "TCS", date: "2026-12-03", barDate: "2026-12-03", close: 3100, sector: "Information Technology", marketCapCategory: "LARGE",
      swing: 61.2, swingStatus: "SCORED", positional: 58.4, positionalStatus: "SCORED", investment: null, investmentStatus: "INSUFFICIENT_DATA",
      technical: 60, momentum: 55, fundamental: null, risk: 20, riskLevel: "LOW", failedFilters: [] as string[], detail: { horizons: {} },
    };
    await upsertStockScores(h.db, [score, { ...score, symbol: "INFY" }], null);
    await upsertStockScores(h.db, [{ ...score, date: "2026-12-04", barDate: "2026-12-04", positional: 40.1, positionalStatus: "BLOCKED", failedFilters: ["LIQUIDITY"] }], null);
    expect(await readStockScores(h.db, "2026-12-04")).toEqual([
      { ...score, date: "2026-12-04", barDate: "2026-12-04", positional: 40.1, positionalStatus: "BLOCKED", failedFilters: ["LIQUIDITY"] },
    ]);
    expect((await readStockScores(h.db, "2026-12-03")).map((r) => r.symbol)).toEqual(["INFY"]);
  });
});
