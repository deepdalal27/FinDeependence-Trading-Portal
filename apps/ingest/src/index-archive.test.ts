import type { DailyBar, IndexBar } from "@fd/core";
import { HttpStatusError, type ToolCaller } from "@fd/data";
import { getWatermark, openDb, readIndexBars, schema, upsertDailyBars, upsertIndexBars, type DbHandle } from "@fd/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ARCHIVE_WATERMARK, ingestIndexArchive } from "./index-archive.js";

const noCalls: ToolCaller = { serverId: "none", callTool: async () => ({ text: "", isError: true }) };
let h: DbHandle;
beforeAll(async () => {
  h = await openDb({ url: null, dataDir: "memory" });
}, 60_000);
afterAll(async () => h?.close());

const prov = (source: "NSE_BHAVCOPY_MCP" | "NSE_PUBLIC_FILES") => ({ source, tool: "test", retrievedAt: "2026-12-06T12:00:00.000Z", exchangeTimestamp: null, ingestionRunId: null });
const HEADER = "Index Name,Index Date,Open Index Value,High Index Value,Low Index Value,Closing Index Value,Points Change,Change(%),Volume,Turnover (Rs. Cr.),P/E,P/B,Div Yield";
const dmy = (d: string) => d.split("-").reverse().join("-");
/** A deterministic close per date. */
const closeOn = (d: string) => 24000 + Number(d.slice(8, 10)) * 10 + Number(d.slice(5, 7));

// The MCP's history starts 2024-12-06 (weekdays to 2024-12-20).
const MCP_DATES = ["2024-12-06", "2024-12-09", "2024-12-10", "2024-12-11", "2024-12-12", "2024-12-13", "2024-12-16", "2024-12-17", "2024-12-18", "2024-12-19", "2024-12-20"];
const HOLIDAY = "2024-11-28"; // no file, no stocks: a holiday
const NO_FILE_SESSION = "2024-12-02"; // no file, though stocks traded
const SATURDAY_SESSION = "2024-11-30"; // a special weekend session: stocks traded, and there is a file
const BROKEN = "2024-11-14"; // an error page in place of the file
const MISMATCH = "2024-12-10"; // the file's close differs from the MCP's by 1%
const MONTH_FIRST = "2024-11-26"; // the file writes its dates month first (as NSE's did in April 2023)
const published = new Set<string>(); // files that appear later

const asked: string[] = [];
async function fetchText(url: string): Promise<string> {
  const m = /ind_close_all_(\d{2})(\d{2})(\d{4})\.csv$/.exec(url)!;
  const date = `${m[3]}-${m[2]}-${m[1]}`;
  asked.push(date);
  if (url.includes("archives.nseindia.com") && !url.includes("nsearchives")) throw new HttpStatusError(url, 404); // the mirror never has it
  if (date === HOLIDAY || (date === NO_FILE_SESSION && !published.has(date))) throw new HttpStatusError(url, 404);
  if (date === BROKEN) return "<html><body>Access Denied</body></html>";
  const nifty = date === MISMATCH ? closeOn(date) * 1.01 : closeOn(date);
  const shown = date === MONTH_FIRST ? `${date.slice(5, 7)}-${date.slice(8, 10)}-${date.slice(0, 4)}` : dmy(date);
  return [
    HEADER,
    `Nifty 50,${shown},${nifty - 50},${nifty + 40},${nifty - 80},${nifty},10,.04,123456,1234.5,21.5,3.4,1.2`,
    `Some Untracked Index,${shown},1,2,0.5,1.5,0,0,-,-,-,-,-`,
    `NIFTY IT,${shown},35000,35500,34800,35200,100,.29,999,99.9,30.1,8.2,2.1`,
    `India VIX,${shown},14.1,14.9,13.8,14.2,-0.2,-1.39,-,-,-,-,-`,
  ].join("\r\n");
}

const stock = (symbol: string, date: string): DailyBar => ({
  symbol, series: "EQ", date, open: 100, high: 101, low: 99, close: 100, prevClose: null, last: null, volume: 1000, tradedValue: 100_000, vwap: null,
  deliveryQty: null, provenance: prov("NSE_BHAVCOPY_MCP"),
});

describe("index history from NSE's daily index files", () => {
  const names = ["Nifty 50", "Nifty IT", "India VIX", "Nifty Bank"];
  const deps = () => ({ db: h.db, bhavcopy: noCalls, live: noCalls, fetchText, now: () => new Date("2026-12-07T03:00:00Z") });
  const base = { indexNames: names, minIntervalMs: 0, sleep: async () => undefined, sessionMinStocks: 2 };
  const issuesOf = async (runId: string) => h.db.select().from(schema.dataQualityIssues).where(eq(schema.dataQualityIssues.runId, runId));

  beforeAll(async () => {
    const mcp: IndexBar[] = MCP_DATES.map((d) => ({
      indexName: "Nifty 50", date: d, open: null, high: null, low: null, close: closeOn(d), volume: null, turnoverCr: null, pe: null, pb: null, divYield: null,
      provenance: prov("NSE_BHAVCOPY_MCP"),
    }));
    await upsertIndexBars(h.db, mcp);
    await upsertDailyBars(h.db, ["AAA", "BBB", "CCC"].flatMap((s) => [stock(s, NO_FILE_SESSION), stock(s, SATURDAY_SESSION)]));
  });

  it("walks back from the MCP's start (with overlap), keeps stored bars, and compares the two sources", async () => {
    asked.length = 0;
    const res = await ingestIndexArchive(deps(), { ...base, from: "2024-11-25" });
    expect(res.status).toBe("SUCCEEDED");
    // 2024-12-16 (ten days after the MCP's start) back to 2024-11-25: 16 weekdays and the Saturday session
    expect(res).toMatchObject({ dates: 17, files: 15, missing: 2, compared: 7, mismatched: 1 });
    expect(asked[0]).toBe("2024-12-16");
    expect(asked).toContain(SATURDAY_SESSION);
    expect(asked).not.toContain("2024-12-01"); // a Sunday without stocks
    // Nifty 50 before the MCP's start (8 files), Nifty IT and India VIX on every file
    expect(res.bars).toBe(8 + 15 + 15);
    const nifty = await readIndexBars(h.db, "Nifty 50", "2024-11-01", "2024-12-31");
    expect(nifty.find((b) => b.date === MISMATCH)!).toMatchObject({ close: closeOn(MISMATCH), provenance: { source: "NSE_BHAVCOPY_MCP" } });
    expect(nifty.find((b) => b.date === "2024-12-05")!).toMatchObject({ close: closeOn("2024-12-05"), open: closeOn("2024-12-05") - 50, volume: 123456, pe: 21.5, provenance: { source: "NSE_PUBLIC_FILES", tool: "ind_close_all" } });
    // names are matched without case: the file's "NIFTY IT" is stored as the tracked "Nifty IT"
    expect((await readIndexBars(h.db, "Nifty IT", "2024-11-01", "2024-12-31")).length).toBe(15);
    expect((await readIndexBars(h.db, "India VIX", "2024-11-25", "2024-11-25"))[0]).toMatchObject({ close: 14.2, volume: null, turnoverCr: null, pe: null });
    expect(await getWatermark(h.db, ...ARCHIVE_WATERMARK)).toMatchObject({ earliestDate: "2024-11-25", latestDate: "2024-12-16" });

    const codes = (await issuesOf(res.runId)).map((i) => `${i.code}:${i.key}:${i.date ?? ""}`).sort();
    expect(codes).toEqual([
      `ARCHIVE_DATE_ORDER:ind_close_all:${MONTH_FIRST}`,
      `ARCHIVE_FILE_MISSING:ind_close_all:${NO_FILE_SESSION}`,
      `ARCHIVE_MISMATCH:Nifty 50:${MISMATCH}`,
      "ARCHIVE_NO_ROWS:Nifty Bank:",
      "VOLUME_NOT_PUBLISHED:India VIX:",
    ]);
  });

  it("resumes below the dates already visited, after trying again the session that had no file", async () => {
    asked.length = 0;
    const res = await ingestIndexArchive(deps(), { ...base, from: "2024-11-18" });
    expect(res).toMatchObject({ status: "SUCCEEDED", dates: 6, holes: 1, files: 5, missing: 1, compared: 0 });
    // the session without a file first (both addresses), then the new dates
    expect(asked).toEqual([NO_FILE_SESSION, NO_FILE_SESSION, "2024-11-22", "2024-11-21", "2024-11-20", "2024-11-19", "2024-11-18"]);
    expect(await getWatermark(h.db, ...ARCHIVE_WATERMARK)).toMatchObject({ earliestDate: "2024-11-18", latestDate: "2024-12-16" });
    const again = await ingestIndexArchive(deps(), { ...base, from: "2024-11-18" });
    expect(again).toMatchObject({ status: "SUCCEEDED", dates: 1, holes: 1, files: 0, missing: 1 });
  });

  it("stops at a file that is not the expected CSV, and resumes from it next time", async () => {
    const res = await ingestIndexArchive(deps(), { ...base, from: "2024-11-11" });
    expect(res).toMatchObject({ status: "PARTIAL", stopReason: "SOURCE_UNAVAILABLE", files: 1, remaining: 4 });
    expect((await issuesOf(res.runId)).map((i) => i.code)).toContain("ARCHIVE_FORMAT");
    expect(await getWatermark(h.db, ...ARCHIVE_WATERMARK)).toMatchObject({ earliestDate: "2024-11-15" });
  });

  it("loads a session's file once it appears, and then has nothing left to try again", async () => {
    published.add(NO_FILE_SESSION);
    asked.length = 0;
    const res = await ingestIndexArchive(deps(), { ...base, from: "2024-11-15" });
    expect(res).toMatchObject({ status: "SUCCEEDED", dates: 1, holes: 1, files: 1, bars: 3 });
    expect(asked).toEqual([NO_FILE_SESSION]);
    expect((await readIndexBars(h.db, "Nifty 50", NO_FILE_SESSION, NO_FILE_SESSION))[0]).toMatchObject({ close: closeOn(NO_FILE_SESSION) });
    expect(await ingestIndexArchive(deps(), { ...base, from: "2024-11-15" })).toMatchObject({ dates: 0, holes: 0 });
  });
});
