/**
 * Development data for building and testing the web app without the real database: 120 made-up stocks in eight
 * sectors, their index series and 320 sessions of bars, run through the real jobs (classification, analytics,
 * forward record, a short backtest), so every table the app reads is filled the way production fills it.
 *
 * Every company is named "Dev data …" and every row's provenance tool is "dev-seed": none of it is market data.
 * Refuses any database that is not on this machine, so it can never write into the production database.
 *
 *   DATABASE_URL=postgres://fd@localhost:5433/fd_dev?host=/tmp pnpm --filter @fd/ingest exec tsx scripts/seed-dev.ts
 */
import type { CorporateAction, DailyBar, IndexBar } from "@fd/core";
import { CONSTITUENT_LISTS, EQUITY_LIST_URL, type ToolCaller } from "@fd/data";
import { sql } from "drizzle-orm";
import { finishRun, openDb, schema, startRun, storeNews, upsertCorporateActions, upsertDailyBars, upsertIndexBars, upsertMacroPoints } from "@fd/db";
import { runAlerts } from "../src/alerts.js";
import { runAnalytics } from "../src/analytics.js";
import { runBacktest } from "../src/backtest.js";
import { runForward } from "../src/forward.js";
import { ingestClassification } from "../src/jobs.js";

const url = process.env.DATABASE_URL ?? "";
const host = (() => {
  try {
    const u = new URL(url);
    return u.searchParams.get("host") ?? u.hostname;
  } catch {
    return "";
  }
})();
if (!/^(localhost|127\.0\.0\.1|::1|\/tmp|\/var\/run\/postgresql)$/.test(host)) {
  console.error(`seed-dev: DATABASE_URL must point to a database on this machine (host was "${host || "missing"}"). Nothing written.`);
  process.exit(1);
}

const N = 320;
/** Weekdays ending on the last weekday before today, so the pages show recent dates (holidays are ignored). */
function sessions(n: number): string[] {
  const out: string[] = [];
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - 1);
  while (out.length < n) {
    if (d.getUTCDay() % 6 !== 0) out.unshift(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out;
}
const ds = sessions(N);

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const round2 = (x: number) => Math.round(x * 100) / 100;

/** A price path with a change of trend every 60 sessions or so. */
function walk(seed: number, start: number, drift: number, vol: number): number[] {
  const r = rng(seed);
  const out = [start];
  let d = drift;
  for (let i = 1; i < N; i++) {
    if (i % 60 === 0) d = drift + (r() - 0.5) * 0.004;
    out.push(Math.max(1, out[i - 1]! * (1 + d + vol * (r() * 2 - 1) * 1.7)));
  }
  return out;
}

const provenance = { source: "NSE_BHAVCOPY_MCP" as const, tool: "dev-seed", retrievedAt: new Date().toISOString(), exchangeTimestamp: null, ingestionRunId: null };

const SECTORS = [
  { sector: "Information Technology", code: "IT", index: "Nifty IT", drift: 0.0016 },
  { sector: "Financial Services", code: "FIN", index: "Nifty Bank", drift: 0.0008 },
  { sector: "Healthcare", code: "HLT", index: "Nifty Pharma", drift: 0.0012 },
  { sector: "Automobile and Auto Components", code: "AUTO", index: "Nifty Auto", drift: 0.0004 },
  { sector: "Fast Moving Consumer Goods", code: "FMCG", index: "Nifty FMCG", drift: 0.0001 },
  { sector: "Metals & Mining", code: "MET", index: "Nifty Metal", drift: -0.0010 },
  { sector: "Oil Gas & Consumable Fuels", code: "OIL", index: "Nifty Oil & Gas", drift: -0.0003 },
  { sector: "Realty", code: "RLTY", index: "Nifty Realty", drift: 0.0020 },
];
const stocks = SECTORS.flatMap((s, j) =>
  Array.from({ length: 15 }, (_, k) => ({ symbol: `DEV${s.code}${String(k).padStart(2, "0")}`, name: `Dev data ${s.code} ${k + 1}`, seed: 100 * j + k, ...s })),
);

const bars: DailyBar[] = [];
const r = rng(7);
stocks.forEach((s, i) => {
  const start = 80 + r() * 2500;
  const path = walk(1000 + s.seed, start, s.drift + (r() - 0.5) * 0.0012, 0.008 + r() * 0.012);
  const baseVolume = i % 5 === 4 ? 2_000 + r() * 3_000 : 60_000 + r() * 900_000; // every fifth stock trades thinly
  path.forEach((c, t) => {
    const prev = t ? path[t - 1]! : c;
    const open = prev * (1 + (r() - 0.5) * 0.01);
    const high = Math.max(open, c) * (1 + r() * 0.012);
    const low = Math.min(open, c) * (1 - r() * 0.012);
    const spike = t === N - 1 && i % 9 === 0 ? 3 + r() * 2 : 1; // unusual volume on the last session for a few
    const volume = Math.round(baseVolume * (0.5 + r()) * spike);
    bars.push({
      symbol: s.symbol, series: "EQ", date: ds[t]!, open: round2(open), high: round2(high), low: round2(low), close: round2(c), prevClose: round2(prev), last: round2(c),
      volume, tradedValue: round2(volume * c), vwap: null, deliveryQty: null, provenance,
    });
  });
});
// DEVIT03 splits 1:2 sixty sessions before the end: stored prices halve, as published; the app must show it adjusted.
const splitDate = ds[N - 60]!;
for (const b of bars) {
  if (b.symbol === "DEVIT03" && b.date >= splitDate) Object.assign(b, { open: round2(b.open / 2), high: round2(b.high / 2), low: round2(b.low / 2), close: round2(b.close / 2), prevClose: b.prevClose == null ? null : round2(b.prevClose / 2), last: round2(b.close / 2), volume: b.volume * 2 });
}
const split: CorporateAction = { symbol: "DEVIT03", exDate: splitDate, actionType: "SPLIT", purpose: "Split from Rs 10 to Rs 5 (development data)", adjustmentFactor: 0.5, provenance };

const indexSeries = (name: string, seed: number, start: number, drift: number, vol: number): IndexBar[] =>
  walk(seed, start, drift, vol).map((c, t) => ({
    indexName: name, date: ds[t]!, open: round2(c * 0.998), high: round2(c * 1.006), low: round2(c * 0.993), close: round2(c), volume: null, turnoverCr: null, pe: null, pb: null, divYield: null, provenance,
  }));
const indices: IndexBar[] = [
  ...indexSeries("Nifty 50", 1, 22_000, 0.0006, 0.006),
  ...indexSeries("Nifty Next 50", 2, 61_000, 0.0007, 0.007),
  ...indexSeries("Nifty 100", 3, 23_000, 0.0006, 0.006),
  ...indexSeries("Nifty 500", 4, 20_500, 0.0006, 0.0065),
  ...indexSeries("Nifty Midcap 150", 5, 18_000, 0.0008, 0.008),
  ...indexSeries("Nifty Smallcap 250", 6, 15_000, 0.0009, 0.009),
  ...indexSeries("Nifty Financial Services", 7, 23_500, 0.0006, 0.007),
  ...indexSeries("India VIX", 8, 14, 0, 0.03),
  ...indexSeries("Nifty PSE", 9, 9_000, 0.0005, 0.009),
  ...indexSeries("Nifty India Defence", 10, 7_000, 0.0012, 0.012),
  ...SECTORS.flatMap((s, j) => indexSeries(s.index, 20 + j, 10_000 + 3_000 * j, s.drift * 0.8, 0.008)),
];

function fakeFiles(): (u: string) => Promise<string> {
  const header = "Company Name,Industry,Symbol,Series,ISIN Code";
  const row = (s: (typeof stocks)[number], i: number) => `${s.name},${s.sector},${s.symbol},EQ,INE${String(i).padStart(9, "0")}`;
  const lists: Record<string, string[]> = {
    nifty50: stocks.slice(0, 30).map(row),
    nifty100: stocks.slice(0, 50).map(row),
    midcap150: stocks.slice(50, 80).map((s, i) => row(s, i + 50)),
    smallcap250: stocks.slice(80, 105).map((s, i) => row(s, i + 80)),
    microcap250: stocks.slice(105, 115).map((s, i) => row(s, i + 105)),
    totalmarket: stocks.slice(0, 115).map(row),
  };
  const equity = [
    "SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE",
    ...stocks.map((s, i) => `${s.symbol},${s.name} Limited,EQ,01-JAN-2015,10,1,INE${String(i).padStart(9, "0")},10`),
  ];
  return async (u) => {
    if (u === EQUITY_LIST_URL) return equity.join("\n");
    const src = CONSTITUENT_LISTS.find((x) => x.url === u || x.mirrors?.includes(u));
    if (!src) throw new Error(`seed-dev: no fake file for ${u}`);
    return [header, ...(lists[src.key] ?? [])].join("\n");
  };
}

const noCalls: ToolCaller = { serverId: "none", callTool: async () => ({ text: "", isError: true }) };
const h = await openDb({ url });
const log = (m: string) => console.log(`[seed-dev] ${m}`);
try {
  const deps = { db: h.db, bhavcopy: noCalls, live: noCalls, log, fetchText: fakeFiles(), now: () => new Date(`${ds.at(-1)}T15:00:00Z`) };
  await upsertCorporateActions(h.db, [split]);
  await ingestClassification(deps);
  // Two analytics runs, the second after the last session arrives, so the signal log has real changes on it.
  const last = ds.at(-1)!;
  await upsertIndexBars(h.db, indices.filter((b) => b.date < last));
  await upsertDailyBars(h.db, bars.filter((b) => b.date < last));
  await runAnalytics({ ...deps, now: () => new Date(`${ds.at(-2)}T15:00:00Z`) });
  await upsertIndexBars(h.db, indices.filter((b) => b.date === last));
  await upsertDailyBars(h.db, bars.filter((b) => b.date === last));
  await seedOpenData();
  const a = await runAnalytics(deps);
  log(`analytics: ${a.status}, latest ${a.result.latest}, regime ${a.result.regime?.label}`);
  const f = await runForward(deps);
  log(`forward: ${f.status}`);
  const b = await runBacktest(deps, { horizon: "SWING", from: ds[N - 140]!, to: last, every: 3, code: "dev-seed", universe: "stored" });
  log(`backtest: ${b.status}, ${b.summary?.overall.trades ?? 0} trades`);
  await seedUserData();
  // Alerts on the seeded holdings and watchlists, all unread (a second run would add none: they are keyed by session).
  await h.db.execute(sql`truncate alert_events, alert_state restart identity`);
  const al = await runAlerts(deps);
  log(`alerts: ${al.status}, ${al.newAlerts} new on ${al.session}`);
} finally {
  await h.close();
}

/**
 * Made-up macro readings and headlines ("Dev data …", from made-up outlets on example.com). DEVIT03 has ordinary news
 * and a dividend; one outlet reports a raid at DEVFIN00 (a caution) and two report a default at DEVMET00 (a block).
 */
async function seedOpenData() {
  const at = Date.parse(`${ds.at(-1)}T14:00:00Z`);
  const iso = (hoursBefore: number) => new Date(at - hoursBefore * 3_600_000).toISOString();
  const row = (symbol: string, exDate: string, purpose: string): CorporateAction => ({ symbol, exDate, actionType: "DIVIDEND", purpose, adjustmentFactor: 1, provenance });
  await upsertCorporateActions(h.db, [row("DEVIT00", ds[N - 200]!, "Dividend - Rs 4 Per Share"), row("DEVIT00", ds[N - 15]!, "Interim Dividend - Rs 6.50 Per Share"), row("DEVIT03", ds[N - 15]!, "Dividend - Rs 2 Per Share")]);
  await h.db.execute(sql`truncate macro_points, news_mentions, news_items restart identity cascade`);
  const macroRun = await startRun(h.db, "macro", {}, iso(0));
  const daily = (series: string, source: string, seed: number, start: number, vol: number) =>
    walk(seed, start, 0, vol).map((v, t) => ({ series, date: ds[t]!, value: round2(v), source, tool: "dev-seed" }));
  const months = [...new Set(ds.map((d) => `${d.slice(0, 7)}-01`))];
  const points = [
    ...daily("USDINR", "ECB", 501, 80, 0.002),
    ...daily("BRENT_USD", "EIA", 502, 75, 0.012),
    ...daily("US_10Y", "US_TREASURY", 503, 4, 0.006),
    ...daily("US_2Y", "US_TREASURY", 504, 4, 0.006),
    ...ds.map((date, t) => ({ series: "INDIA_REPO_RATE", date, value: t < 150 ? 6 : 5.5, source: "BIS", tool: "dev-seed" })),
    ...months.map((date, i) => ({ series: "INDIA_CPI_YOY", date, value: round2(4 + Math.sin(i)), source: "BIS", tool: "dev-seed" })),
  ];
  const macroRows = await upsertMacroPoints(h.db, points, iso(0), macroRun);
  await finishRun(h.db, macroRun, "SUCCEEDED", { written: macroRows });

  const newsRun = await startRun(h.db, "news", {}, iso(0));
  const item = (n: number, outlet: string, hoursBefore: number, title: string, symbol: string | null, adverse: string | null = null) => ({
    url: `https://news${outlet.at(-1)!.toLowerCase()}.example.com/${n}`, domain: `news${outlet.at(-1)!.toLowerCase()}.example.com`, outlet, title,
    publishedAt: iso(hoursBefore), macro: symbol == null, mentions: symbol ? [{ symbol, adverse }] : [],
  });
  const items = [
    item(1, "Dev outlet A", 2, "Dev data: the rupee ends little changed (made-up headline)", null),
    item(2, "Dev outlet B", 5, "Dev data: inflation eases for a second month (made-up headline)", null),
    item(3, "Dev outlet A", 9, "Dev data: crude oil slips as supply grows (made-up headline)", null),
    item(4, "Dev outlet A", 4, "Dev data IT 4 wins a large order (made-up headline)", "DEVIT03"),
    item(5, "Dev outlet B", 30, "Dev data IT 4 to open a new office (made-up headline)", "DEVIT03"),
    item(6, "Dev outlet A", 20, "Tax search at Dev data FIN 1 (made-up headline)", "DEVFIN00", "RAID"),
    item(7, "Dev outlet A", 22, "Dev data MET 1 defaults on a loan (made-up headline)", "DEVMET00", "DEFAULT"),
    item(8, "Dev outlet B", 21, "Lenders say Dev data MET 1 missed a payment (made-up headline)", "DEVMET00", "DEFAULT"),
    ...stocks.filter((_, i) => i % 4 === 0).map((s, i) => item(100 + i, "Dev outlet B", 6 + i, `${s.name} reports its quarter (made-up headline)`, s.symbol)),
  ];
  const stored = await storeNews(h.db, items, { source: "GDELT", tool: "dev-seed", retrievedAt: iso(0), runId: newsRun });
  await finishRun(h.db, newsRun, "SUCCEEDED", { stored, throughMs: at });
  log(`open data: ${macroRows} macro readings, ${stored} headlines`);
}

/**
 * The user's own data (Phase 8): trades at the stored closes, one of them bought before DEVIT03's split, a stop set
 * before the split, a stop on DEVHLT02 that the last close is below (an alert), two watchlists with alert levels, and
 * saved risk settings. Replaces what an earlier run seeded.
 */
async function seedUserData() {
  const close = (symbol: string, t: number) => bars.find((x) => x.symbol === symbol && x.date === ds[t])!.close;
  const trade = (symbol: string, side: "BUY" | "SELL", t: number, quantity: number, charges = 20, note: string | null = null) => ({
    symbol, side, tradeDate: ds[t]!, quantity, price: close(symbol, t), charges, note,
  });
  await h.db.execute(sql`truncate portfolio_trades, holding_plans, watchlist_items, watchlists, user_settings restart identity`);
  await h.db.insert(schema.portfolioTrades).values([
    trade("DEVIT03", "BUY", N - 100, 20, 25, "Bought before the 1:2 split (development data)"),
    trade("DEVIT03", "BUY", N - 30, 10),
    trade("DEVFIN01", "BUY", N - 80, 50),
    trade("DEVFIN01", "SELL", N - 20, 20),
    trade("DEVHLT02", "BUY", N - 50, 15),
    trade("DEVMET04", "BUY", N - 120, 40),
    trade("DEVMET04", "SELL", N - 70, 40),
  ]);
  // Set before the split, in that day's prices: the app shows it halved.
  await h.db.insert(schema.holdingPlans).values([
    { symbol: "DEVIT03", stop: round2(close("DEVIT03", N - 90) * 0.85), target: null, basisDate: ds[N - 90]! },
    { symbol: "DEVHLT02", stop: round2(close("DEVHLT02", N - 1) * 1.02), target: round2(close("DEVHLT02", N - 1) * 1.25), basisDate: ds[N - 1]! },
  ]);
  const lists = await h.db.insert(schema.watchlists).values([{ name: "Dev breakouts" }, { name: "Dev banks" }]).returning({ id: schema.watchlists.id });
  const last = N - 1;
  await h.db.insert(schema.watchlistItems).values([
    { watchlistId: lists[0]!.id, symbol: "DEVIT00", alertAbove: round2(close("DEVIT00", last) * 1.05), alertBelow: round2(close("DEVIT00", last) * 0.9), basisDate: ds[last]! },
    { watchlistId: lists[0]!.id, symbol: "DEVRLTY03" },
    { watchlistId: lists[0]!.id, symbol: "DEVIT03", alertAbove: round2(close("DEVIT03", N - 90) * 0.9), basisDate: ds[N - 90]! },
    ...["DEVFIN00", "DEVFIN01", "DEVFIN02"].map((symbol) => ({ watchlistId: lists[1]!.id, symbol })),
  ]);
  await h.db.insert(schema.userSettings).values({ key: "risk", value: { capital: 500_000, maxPositionPct: 15 } });
  log("user data: 7 trades, 2 plans, 2 watchlists, risk settings");
}
