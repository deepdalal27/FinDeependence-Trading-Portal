import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DailyBar, DataQualityIssue, IndexBar } from "@fd/core";
import { bhavcopyArchiveFile, CONSTITUENT_LISTS, EQUITY_LIST_URL, HttpStatusError, SYMBOL_CHANGE_URLS, writeZip, type ToolCaller } from "@fd/data";
import { openDb, readCorporateActions, readWatermarks, startRun, upsertDailyBars, upsertIndexBars, type DbHandle } from "@fd/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureCorporateActions, loadArchiveUniverse } from "./archive-universe.js";
import { runBacktest } from "./backtest.js";
import { ingestClassification } from "./jobs.js";

/** Business days from 2025-06-02: every session is after July 2024, so the archive files are in the UDiFF format. */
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
const walk = (n: number, drift: number, seed: number, vol = 0.01) => {
  const r = mulberry32(seed);
  const out = [100];
  for (let i = 1; i < n; i++) out.push(out[i - 1]! * (1 + drift + vol * (r() * 2 - 1)));
  return out;
};

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
/** 2025-10-20 → 20-OCT-2025, as NSE's lists write dates. */
const nseDate = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return `${d}-${MONTHS[Number(m) - 1]}-${y}`;
};

const N = 300;
const ds = dates(N);
const prov = { source: "NSE_BHAVCOPY_MCP" as const, tool: "test", retrievedAt: "2026-03-20T12:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null };
const indexBars = (name: string, closes: number[]): IndexBar[] =>
  closes.map((c, i) => ({ indexName: name, date: ds[i]!, open: c, high: c * 1.004, low: c * 0.996, close: c, volume: null, turnoverCr: null, pe: null, pb: null, divYield: null, provenance: prov }));

// Listed today: 40 IT stocks rising, 40 metal stocks falling. Not listed today: DEAD (a rising IT stock whose
// trading stops 30 sessions before the end) and OLDCO, renamed NEWCO a third of the way through. SPLITCO splits 1:5.
const LISTED = [
  ...Array.from({ length: 40 }, (_, k) => ({ symbol: `IT${k}`, sector: "Information Technology", drift: 0.003 })),
  ...Array.from({ length: 40 }, (_, k) => ({ symbol: `MET${k}`, sector: "Metals & Mining", drift: -0.0015 })),
  { symbol: "NEWCO", sector: "Information Technology", drift: 0.003 },
  { symbol: "SPLITCO", sector: "Information Technology", drift: 0.003 },
];
const DEAD_LAST = N - 31; // DEAD's last session
const RENAMED_AT = 100; // NEWCO's first session under the new symbol
const MISSING = 205; // a session whose file the server does not have
const SPLIT_AT = 180;
const isinOf = (symbol: string) => `INE${(symbol === "OLDCO" ? "NEWCO" : symbol).padEnd(4, "X").slice(0, 4)}01${String(symbol.length).padStart(2, "0")}1`;
const paths = new Map<string, number[]>([...LISTED, { symbol: "DEAD", drift: 0.003 }].map((s, k) => [s.symbol, walk(N, s.drift, 500 + k)]));

const HEADER =
  "TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,FininstrmActlXpryDt,StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,TtlTrfVal,TtlNbOfTxsExctd,SsnId,NewBrdLotQty,Rmks,Rsvd1,Rsvd2,Rsvd3,Rsvd4";
const row = (date: string, symbol: string, isin: string, series: string, c: number, volume: number) =>
  [date, date, "CM", "NSE", "STK", "1", isin, symbol, series, "", "", "", "", `${symbol} LTD`, c, c * 1.01, c * 0.99, c, c, c, "", c, "", "", volume, c * volume, 100, "F1", 1, "", "", "", "", ""].join(",");

/** The archive file of session i: every stock trading that day, plus an ETF and an SME row that are not kept. */
function archiveCsv(i: number): string {
  const d = ds[i]!;
  const rows = [HEADER, row(d, "SOMEETF", "INF000X01011", "EQ", 50, 1000), row(d, "SMEONE", "INE0SM101011", "SM", 40, 1000)];
  for (const [symbol, p] of paths) {
    if (symbol === "DEAD" && i > DEAD_LAST) continue;
    const published = symbol === "NEWCO" && i < RENAMED_AT ? "OLDCO" : symbol;
    const c = symbol === "SPLITCO" && i >= SPLIT_AT ? p[i]! / 5 : p[i]!; // as published: unadjusted
    const volume = symbol === "SPLITCO" && i >= SPLIT_AT ? 1_000_000 : 200_000;
    rows.push(row(d, published, isinOf(published), symbol.startsWith("MET") && i > 250 ? "BE" : "EQ", c, volume));
  }
  return rows.join("\n");
}

function fakeArchive() {
  const asked: string[] = [];
  const files = new Map(ds.map((d, i) => [bhavcopyArchiveFile(d).url, i]));
  const fetchBytes = async (url: string) => {
    asked.push(url);
    const i = files.get(url);
    if (i == null || i === MISSING) throw new HttpStatusError(url, 404);
    return writeZip([{ name: bhavcopyArchiveFile(ds[i]!).name.replace(/\.zip$/, ""), data: archiveCsv(i) }]);
  };
  const changes = ["NAME OF THE COMPANY,OLD SYMBOL,NEW SYMBOL,EFFECTIVE DATE", `New Co Limited,OLDCO,NEWCO,${nseDate(ds[RENAMED_AT]!)}`].join("\n");
  const header = "Company Name,Industry,Symbol,Series,ISIN Code";
  const listRow = (s: (typeof LISTED)[number]) => `${s.symbol} Ltd.,${s.sector},${s.symbol},EQ,${isinOf(s.symbol)}`;
  const fetchText = async (url: string) => {
    if (url === SYMBOL_CHANGE_URLS[0]) return changes;
    if (url === EQUITY_LIST_URL) {
      return ["SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE", ...LISTED.map((s) => `${s.symbol},${s.symbol} Limited,EQ,01-JAN-2010,10,1,${isinOf(s.symbol)},10`)].join("\n");
    }
    const src = CONSTITUENT_LISTS.find((x) => x.url === url);
    if (!src) throw new HttpStatusError(url, 404);
    const members = src.key === "nifty100" || src.key === "totalmarket" ? LISTED : src.key === "nifty50" ? LISTED.slice(0, 50) : [];
    return [header, ...members.map(listRow)].join("\n");
  };
  return { fetchBytes, fetchText, asked };
}

/** The bhavcopy MCP, answering corporate-action lookups only: SPLITCO's split, nothing for the others. */
function fakeMcp(calls: string[]): ToolCaller {
  return {
    serverId: "fake-bhavcopy",
    callTool: async (name, args) => {
      if (name !== "get_corporate_actions") return { text: "not served", isError: true };
      const symbol = String(args.symbol);
      calls.push(symbol);
      const actions = symbol === "SPLITCO" ? [{ exDate: ds[SPLIT_AT], actionType: "SPLIT", purpose: "Face Value Split From Rs 10 To Rs 2", adjustmentFactor: 0.2 }] : [];
      return { text: JSON.stringify({ symbol, from: args.fromDate, to: args.toDate, count: actions.length, actions }), isError: false };
    },
  };
}

let h: DbHandle;
let cacheDir: string;
beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
  cacheDir = await mkdtemp(join(tmpdir(), "fd-archive-test-"));
  await upsertIndexBars(h.db, [
    ...indexBars("Nifty 50", walk(N, 0.001, 1, 0.006)),
    ...indexBars("India VIX", walk(N, 0, 2, 0.03).map((x) => x / 7)),
    ...indexBars("Nifty 100", walk(N, 0.001, 3, 0.006)),
    ...indexBars("Nifty Midcap 150", walk(N, 0.0015, 4, 0.008)),
    ...indexBars("Nifty Smallcap 250", walk(N, 0.002, 5, 0.01)),
    ...indexBars("Nifty Bank", walk(N, 0.001, 7, 0.008)),
  ]);
  const { fetchText } = fakeArchive();
  await ingestClassification({ db: h.db, bhavcopy: fakeMcp([]), live: fakeMcp([]), fetchText, now: () => new Date(`${ds[N - 1]}T12:00:00Z`) });
  // Two stocks also stored from the MCP, as the daily load stores them: one close differs, and one session is missing.
  const stored = (symbol: string): DailyBar[] =>
    paths.get(symbol)!.map((c, i) => ({
      symbol, series: "EQ", date: ds[i]!, open: c, high: c * 1.01, low: c * 0.99, close: i === 42 && symbol === "IT1" ? c + 1 : c, prevClose: null, last: null,
      volume: 200_000, tradedValue: c * 200_000, vwap: null, deliveryQty: null, provenance: prov,
    }));
  await upsertDailyBars(h.db, [...stored("IT1"), ...stored("MET3").filter((b) => b.date !== ds[60])]);
}, 60_000);
afterAll(async () => {
  await h?.close();
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
});

describe("point-in-time universe from NSE's archive", () => {
  it("reads every session's file, joins a renamed stock's history and keeps stocks that stopped trading", async () => {
    const { fetchBytes, fetchText } = fakeArchive();
    const issues: DataQualityIssue[] = [];
    const u = await loadArchiveUniverse({ sessions: ds, cacheDir: null, fetchBytes, fetchText, minIntervalMs: 0 }, issues);
    expect(u.stats).toMatchObject({ sessions: N, files: N - 1, missing: 1, stocks: LISTED.length + 1, renamedRows: RENAMED_AT, symbolChanges: 1 });
    expect(u.missingSessions).toEqual([ds[MISSING]]);
    expect(issues.map((i) => i.code)).toEqual(["ARCHIVE_FILE_MISSING"]);
    expect(u.stats.otherRows).toBe(2 * (N - 1)); // the ETF and the SME stock
    const newco = u.stocks.get("NEWCO")!;
    expect(newco.bars).toHaveLength(N - 1);
    expect(newco.formerSymbols).toEqual(["OLDCO"]);
    expect(u.stocks.has("OLDCO")).toBe(false);
    expect(u.stocks.get("DEAD")!.bars.at(-1)!.date).toBe(ds[DEAD_LAST]);
    expect(u.stocks.get("MET0")!.bars.at(-1)!.series).toBe("BE");
  });

  it("fetches the corporate actions a stock's history lacks once, and adjusts the split", async () => {
    const { fetchBytes, fetchText } = fakeArchive();
    const u = await loadArchiveUniverse({ sessions: ds, cacheDir: null, fetchBytes, fetchText, minIntervalMs: 0 }, []);
    const calls: string[] = [];
    const deps = { db: h.db, bhavcopy: fakeMcp(calls), live: fakeMcp([]) };
    const issues: DataQualityIssue[] = [];
    const first = await ensureCorporateActions(deps, await startRun(h.db, "test", {}), u, issues);
    expect(issues).toEqual([]);
    expect(first).toEqual({ covered: 0, fetched: LISTED.length + 1, actions: 1, failed: 0 });
    expect((await readCorporateActions(h.db, "SPLITCO")).map((a) => [a.exDate, a.adjustmentFactor])).toEqual([[ds[SPLIT_AT], 0.2]]);
    expect((await readWatermarks(h.db, "corporate_actions")).get("DEAD")).toEqual({ earliestDate: ds[0], latestDate: ds[DEAD_LAST] });
    const again = await ensureCorporateActions(deps, await startRun(h.db, "test", {}), u, issues);
    expect(again).toEqual({ covered: LISTED.length + 1, fetched: 0, actions: 0, failed: 0 });
    expect(calls).toHaveLength(LISTED.length + 1);
  });

  it("backtests over it: point-in-time breadth and regime, stocks that stopped trading, a check against the stored bars", async () => {
    const { fetchBytes, fetchText, asked } = fakeArchive();
    const deps = { db: h.db, bhavcopy: fakeMcp([]), live: fakeMcp([]) };
    const handedOver: number[] = [];
    const opts = {
      horizon: "SWING" as const, from: ds[N - 100]!, to: ds[N - 15]!, universe: "archive" as const, archiveCacheDir: cacheDir, archiveMinIntervalMs: 0, fetchBytes, fetchText,
      beforeStore: (_s: unknown, t: readonly unknown[]) => void handedOver.push(t.length),
    };
    const res = await runBacktest(deps, opts);
    expect(res.status).toBe("SUCCEEDED");
    expect(handedOver).toEqual([res.trades.length]); // the results reach the caller before they are stored
    const s = res.summary!;
    expect(s.universe).toMatchObject({ kind: "ARCHIVE", stocks: LISTED.length + 1, stoppedTrading: 1 });
    expect(s.universe.archive).toMatchObject({ files: N - 1, downloaded: N - 1, fromCache: 0, missing: 1, renamedStocks: 1, missingSessions: [ds[MISSING]] });
    expect(s.universe.archive!.corporateActions.failed).toBe(0);
    // the two stored stocks: every session compared, the changed close and the missing session found
    // (the session without a file is in both stocks' stored history: stored only)
    expect(s.universe.archive!.check).toMatchObject({ stocks: 2, mismatched: 1, archiveOnly: 1, storedOnly: 2 });
    expect(s.universe.archive!.check.sessions).toBe(2 * (N - 1) - 1);
    expect(s.biases.join(" ")).toMatch(/every equity share that traded/);
    expect(s.newBuys).toBeGreaterThan(0);
    expect(s.newBuys).toBe(res.trades.length + s.skippedLive);
    // the split is adjusted: no trade in SPLITCO stopped out on the split session
    expect(res.trades.filter((t) => t.symbol === "SPLITCO" && t.result.status !== "NO_ENTRY" && t.result.exits.some((x) => x.date === ds[SPLIT_AT] && x.reason === "STOP"))).toEqual([]);
    // a trade still open when DEAD stopped trading was sold at its last close
    for (const t of res.trades.filter((x) => x.symbol === "DEAD" && x.result.status !== "NO_ENTRY")) {
      if (t.result.status === "NO_ENTRY") continue;
      expect(t.result.status).toBe("CLOSED");
      const last = t.result.exits.at(-1)!;
      expect(last.date <= ds[DEAD_LAST]!).toBe(true);
      if (last.reason === "DELISTED") expect(last.date).toBe(ds[DEAD_LAST]);
    }
    expect(s.delisted.trades).toBe(res.trades.filter((t) => t.result.status !== "NO_ENTRY" && t.result.exits.some((x) => x.reason === "DELISTED")).length);

    // A second run reads every file from the cache: nothing is downloaded again but the missing session.
    const cached = (await readdir(cacheDir)).filter((f) => f.endsWith(".zip"));
    expect(cached).toHaveLength(N - 1);
    asked.length = 0;
    const again = await runBacktest(deps, opts);
    expect(again.summary!.universe.archive).toMatchObject({ downloaded: 0, fromCache: N - 1, missing: 1 });
    expect(asked).toEqual([bhavcopyArchiveFile(ds[MISSING]!).url]);
    const key = (r: typeof res) => r.trades.map((t) => [t.symbol, t.signalDate, t.recommendation, t.result.status].join("|"));
    expect(key(again)).toEqual(key(res));
  }, 180_000);
});
