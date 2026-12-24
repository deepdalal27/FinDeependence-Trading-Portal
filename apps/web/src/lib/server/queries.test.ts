import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { finishRun, openDb, schema, startRun, storeNews, upsertMacroPoints, type DbHandle } from "@fd/db";
import { getBacktestCurve, getBacktestRun, getBacktestRuns, getBacktestVerdicts, getBacktestYearEnds, getFundamentalsSource, getIndexTable, getMacro, getMacroNews, getNewsFor, getNewsStatus, getStockNews } from "./queries";
import type { Db } from "./types";

/** `n` weekdays from `start` (holidays do not matter here). */
function weekdays(start: string, n: number): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); out.length < n; t += 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

const S = weekdays("2025-09-01", 300);
const prov = { source: "test", tool: "test", retrievedAt: "2026-12-08T00:00:00Z" };

/** Nifty 50 rises 10 a session to its peak at session 100, falls 30 a session to 139, then jumps back to its trend. */
const nifty = (i: number) => 20000 + 10 * i - (i >= 100 && i < 140 ? 40 * (i - 100) : 0);
/** The portfolio rises ₹1,000 a session, falls ₹2,000 a session from 200 to 250, then rises again. */
const value = (i: number) => (i <= 200 ? 1e6 + 1000 * i : i <= 250 ? 1.2e6 - 2000 * (i - 200) : 1.1e6 + 1000 * (i - 250));

const overall = (expectancyPct: number) => ({
  trades: 500, wins: 200, winRate: 0.4, winRateLow: 0.36, winRateHigh: 0.44, averageWinPct: 6, averageLossPct: -4,
  expectancyPct, expectancyLowPct: expectancyPct - 0.3, expectancyHighPct: expectancyPct + 0.3, expectancyR: 0.05, profitFactor: 1.02, averageSessions: 9,
});

const summary = (expectancyPct: number) => ({
  horizon: "SWING",
  from: S[0],
  to: S.at(-1),
  overall: overall(expectancyPct),
  excessVsBenchmark: { trades: 500, meanPct: -0.1, lowPct: -0.3, highPct: 0.1 },
  byFold: [],
  portfolio: {
    curve: S.map((date, i) => ({ date, value: value(i) })),
    stats: { cagrPct: 9.1, maxDrawdownPct: 8.33, maxDrawdownStart: S[200], maxDrawdownEnd: S[250] },
    taken: 120,
    skipped: { maxPositions: 300, cash: 0, size: 0 },
    settings: { capital: 1e6, riskPerTradePct: 1, maxPositionPct: 10, maxPositions: 10 },
  },
  benchmark: { cagrPct: 11.2, maxDrawdownPct: 5.57, maxDrawdownStart: S[100], maxDrawdownEnd: S[139] },
});

let h: DbHandle;
/**
 * The app's handle type. The web package is type-checked as CommonJS and @fd/db as ESM, so TypeScript sees drizzle's
 * classes twice; at run time they are the same objects.
 */
let db: Db;
let archiveId = 0;
let storedId = 0;

beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
  db = h.db as unknown as Db;
  await h.db.insert(schema.indexBars).values(S.map((date, i) => ({ indexName: "Nifty 50", date, close: nifty(i), ...prov })));
  await h.db.insert(schema.indexBars).values(S.slice(-30).map((date, i) => ({ indexName: "Nifty Bank", date, close: 50000 + i, ...prov })));
  const base = { horizon: "SWING", fromDate: S[0]!, toDate: S.at(-1)! };
  const [archive] = await h.db
    .insert(schema.backtestRuns)
    .values({ ...base, code: "abc1234", params: { universe: "archive", every: 1, rules: { fillWindow: 3, timeStopSessions: 15 } }, summary: summary(-0.28), createdAt: "2026-12-08T08:00:00Z" })
    .returning({ id: schema.backtestRuns.id });
  archiveId = archive!.id;
  // A later run on the survivorship-biased universe: newer, but the archive run stays the horizon's verdict.
  const [stored] = await h.db
    .insert(schema.backtestRuns)
    .values({ ...base, code: "def5678", params: { universe: "stored", every: 1 }, summary: summary(0.5), createdAt: "2026-12-08T09:00:00Z" })
    .returning({ id: schema.backtestRuns.id });
  storedId = stored!.id;
}, 60_000);

afterAll(async () => {
  await h?.close();
});

describe("backtest queries", () => {
  it("lists every run newest first with its headline numbers", async () => {
    const runs = await getBacktestRuns(db);
    expect(runs.map((r) => r.id)).toEqual([storedId, archiveId]);
    expect(runs[1]).toMatchObject({
      horizon: "SWING", universe: "archive", code: "abc1234", trades: 500, expectancyPct: -0.28, cagrPct: 9.1, benchmarkCagrPct: 11.2, excessPct: -0.1,
      fromDate: S[0], toDate: S.at(-1), createdAt: "2026-12-08T08:00:00Z",
    });
  });

  it("takes each horizon's verdict from the point-in-time run when there is one", async () => {
    const v = await getBacktestVerdicts(db);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ id: archiveId, expectancyPct: -0.28 });
  });

  it("reads one run without its equity curve", async () => {
    const run = await getBacktestRun(db, archiveId);
    expect(run?.summary.portfolio.stats?.maxDrawdownEnd).toBe(S[250]);
    expect((run?.summary.portfolio as unknown as Record<string, unknown>).curve).toBeUndefined();
    expect(run?.rules).toEqual({ fillWindow: 3, timeStopSessions: 15 });
    expect(await getBacktestRun(db, 999_999)).toBeNull();
  });

  it("thins the curve, joins Nifty 50 and keeps both drawdown troughs", async () => {
    const pts = await getBacktestCurve(db, archiveId, 50);
    expect(pts.length).toBeGreaterThanOrEqual(50);
    expect(pts.length).toBeLessThanOrEqual(53);
    expect(pts[0]).toMatchObject({ date: S[0], value: 1e6, nifty: 20000, drawdownPct: 0, niftyDrawdownPct: 0 });
    expect(pts.at(-1)?.date).toBe(S.at(-1));
    const at = (d: string) => pts.find((p) => p.date === d)!;
    expect(at(S[250]!).drawdownPct).toBeCloseTo((1.1e6 / 1.2e6 - 1) * 100, 6);
    expect(at(S[139]!).niftyDrawdownPct).toBeCloseTo((nifty(139) / nifty(100) - 1) * 100, 6);
    expect(Math.min(...pts.map((p) => p.drawdownPct))).toBeCloseTo((1.1e6 / 1.2e6 - 1) * 100, 6);
    expect(pts.every((p) => p.drawdownPct <= 0 && (p.niftyDrawdownPct ?? 0) <= 0)).toBe(true);
    expect(pts.map((p) => p.date)).toEqual([...pts.map((p) => p.date)].sort());
  });

  it("gives the first session and each year's last", async () => {
    const ends = await getBacktestYearEnds(db, archiveId);
    const last2025 = S.filter((d) => d.startsWith("2025")).at(-1)!;
    expect(ends.map((e) => e.year)).toEqual(["start", "2025", "2026"]);
    expect(ends[0]).toMatchObject({ date: S[0], value: 1e6, nifty: 20000 });
    expect(ends[1]).toMatchObject({ date: last2025, value: value(S.indexOf(last2025)), nifty: nifty(S.indexOf(last2025)) });
    expect(ends[2]).toMatchObject({ date: S.at(-1), value: value(299) });
  });
});

describe("index table", () => {
  it("returns the last close and the closes 1, 21, 63 and 250 sessions before", async () => {
    const rows = await getIndexTable(db);
    const n = rows.find((r) => r.name === "Nifty 50")!;
    expect(n).toMatchObject({ date: S[299], last: nifty(299), d1: nifty(298), m1: nifty(278), m3: nifty(236), y1: nifty(49) });
    const bank = rows.find((r) => r.name === "Nifty Bank")!;
    expect(bank).toMatchObject({ last: 50029, d1: 50028, m1: 50008, m3: null, y1: null });
  });
});

describe("fundamentals source", () => {
  it("names where a stock's scored results came from, without reading the bundle itself", async () => {
    await h.db.insert(schema.fundamentalBundles).values({
      symbol: "DEMOCAB", assembledAt: "2026-12-10T03:20:00Z", fingerprint: "f", basis: "CONSOLIDATED", layout: "INDUSTRIAL",
      latestPeriod: "2026-09-30", payload: "not read here", bytes: 13, source: "STOCKSCANS_MCP",
    });
    expect(await getFundamentalsSource(db, "DEMOCAB")).toEqual({ source: "STOCKSCANS_MCP", assembledAt: "2026-12-10T03:20:00Z", latestPeriod: "2026-09-30", basis: "CONSOLIDATED" });
    expect(await getFundamentalsSource(db, "NOSUCH")).toBeNull();
  });
});

describe("macro readings and news", () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

  it("gives each series' latest reading with the one a month before and since when it holds", async () => {
    const runId = await startRun(h.db, "macro", {});
    const p = (series: string, date: string, value: number) => ({ series, date, value, source: "BIS", tool: "test" });
    await upsertMacroPoints(h.db, [
      p("INDIA_REPO_RATE", "2026-08-01", 6), p("INDIA_REPO_RATE", "2026-10-01", 5.5), p("INDIA_REPO_RATE", "2026-11-01", 5.5), p("INDIA_REPO_RATE", "2026-12-01", 5.5),
      p("USDINR", "2026-12-01", 88),
    ], ago(1), runId);
    const rows = await getMacro(db);
    expect(rows.find((r) => r.series === "INDIA_REPO_RATE")).toMatchObject({ date: "2026-12-01", value: 5.5, before: 5.5, beforeDate: "2026-11-01", since: "2026-10-01" });
    expect(rows.find((r) => r.series === "USDINR")).toMatchObject({ value: 88, before: null, beforeDate: null });
  });

  it("lists headlines newest first, a story carried by several sites once, and only for the stock they name", async () => {
    expect(await getNewsStatus(db)).toBeNull();
    const runId = await startRun(h.db, "news", {});
    const n = (id: number, title: string, hours: number, symbols: string[], macro = false, adverse: string | null = null) => ({
      url: `https://example.com/${id}`, domain: "example.com", outlet: "Example", title, publishedAt: ago(hours), macro, mentions: symbols.map((symbol) => ({ symbol, adverse })),
    });
    const items = [
      n(1, "Demo Cables wins an order worth a lot from a utility", 5, ["DEMOCAB"]),
      n(2, "Demo Cables wins an order worth a lot from a utility!", 4, ["DEMOCAB"]),
      n(3, "Demo Cables defaults", 30, ["DEMOCAB"], false, "DEFAULT"),
      n(4, "Rupee ends flat", 2, [], true),
      n(5, "Other Ltd opens an office", 3, ["OTHER"]),
      n(6, "Demo Cables a long time ago", 24 * 100, ["DEMOCAB"]),
    ];
    const from = { source: "GDELT", tool: "test", retrievedAt: ago(0), runId };
    expect(await storeNews(h.db, items, from)).toBe(6);
    expect(await storeNews(h.db, items, from)).toBe(0);
    await finishRun(h.db, runId, "SUCCEEDED", { throughMs: Date.parse("2026-12-24T07:00:00Z") });

    expect((await getStockNews(db, "DEMOCAB")).map((x) => [x.title, x.adverse])).toEqual([["Demo Cables wins an order worth a lot from a utility!", null], ["Demo Cables defaults", "DEFAULT"]]);
    expect((await getMacroNews(db)).map((x) => x.title)).toEqual(["Rupee ends flat"]);
    expect((await getNewsFor(db, ["DEMOCAB", "OTHER", "NOSUCH"])).map((x) => x.symbol)).toEqual(["OTHER", "DEMOCAB"]);
    expect(await getNewsFor(db, [])).toEqual([]);
    expect(await getNewsStatus(db)).toBe("2026-12-24T07:00:00Z");
  });
});
