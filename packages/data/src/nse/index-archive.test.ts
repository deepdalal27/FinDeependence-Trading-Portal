import type { DataQualityIssue } from "@fd/core";
import { describe, expect, it } from "vitest";
import { HttpStatusError } from "./classification.js";
import { fetchIndexCloseFile, indexCloseFileName, indexCloseUrls, IndexArchiveFormatError, parseArchiveDate, parseIndexCloseFile } from "./index-archive.js";

// Data rows copied from NSE's file for 17-04-2026 (ind_close_all_17042026.csv); the header is the documented
// column list. The live test reads the real file.
const HEADER = "Index Name,Index Date,Open Index Value,High Index Value,Low Index Value,Closing Index Value,Points Change,Change(%),Volume,Turnover (Rs. Cr.),P/E,P/B,Div Yield";
const ROWS = [
  "Nifty 50,17-04-2026,24165.9,24371.9,24096.05,24353.55,156.8,.65,498625189,35373.29,21.38,3.33,1.28",
  "Nifty Next 50,17-04-2026,69397.75,70410,69117.05,70273.8,973.2,1.4,344016262,16144.1,19.9,3.75,1.41",
  "Nifty Midcap 50,17-04-2026,16840.15,17035.3,16769.35,17014.6,209.8,1.25,727225410,17262.24,36.49,4.63,.63",
  "NIFTY Midcap 100,17-04-2026,59275.25,59961.65,59057.5,59898.2,751.45,1.27,1403847500,30611.52,37.03,4.73,.69",
  "Nifty Bank,17-04-2026,56072.4,56628.7,55841.65,56565.7,479.3,.85,290559933,9847.76,15.05,1.93,1.04",
  "India VIX,17-04-2026,18.085,18.47,16.5925,17.21,-0.88,-4.87,-,-,-,-,-",
];
const FILE = [HEADER, ...ROWS].join("\r\n") + "\r\n";
const opts = { date: "2026-04-17", retrievedAt: "2026-12-06T22:00:00.000Z", ingestionRunId: "run-1" };

describe("NSE daily index file (ind_close_all)", () => {
  it("names the file and its addresses by session", () => {
    expect(indexCloseFileName("2026-04-17")).toBe("ind_close_all_17042026.csv");
    expect(indexCloseUrls("2021-01-05")).toEqual([
      "https://nsearchives.nseindia.com/content/indices/ind_close_all_05012021.csv",
      "https://archives.nseindia.com/content/indices/ind_close_all_05012021.csv",
    ]);
  });

  it("reads dates as DD-MM-YYYY or DD-Mon-YYYY, and nothing else", () => {
    expect(parseArchiveDate("17-04-2026")).toBe("2026-04-17");
    expect(parseArchiveDate("5-Jan-2021")).toBe("2021-01-05");
    expect(parseArchiveDate("31-02-2026")).toBeNull();
    expect(parseArchiveDate("2026-04-17")).toBeNull();
  });

  it("reads every row: values, leading-dot numbers, and '-' as not published", () => {
    const issues: DataQualityIssue[] = [];
    const bars = parseIndexCloseFile("f.csv", FILE, opts, issues);
    expect(issues).toEqual([]);
    expect(bars).toHaveLength(6);
    expect(bars[0]).toEqual({
      indexName: "Nifty 50", date: "2026-04-17", open: 24165.9, high: 24371.9, low: 24096.05, close: 24353.55, volume: 498625189, turnoverCr: 35373.29,
      pe: 21.38, pb: 3.33, divYield: 1.28,
      provenance: { source: "NSE_PUBLIC_FILES", tool: "ind_close_all", retrievedAt: opts.retrievedAt, exchangeTimestamp: null, ingestionRunId: "run-1" },
    });
    expect(bars.find((b) => b.indexName === "Nifty Midcap 50")!.divYield).toBe(0.63);
    const vix = bars.find((b) => b.indexName === "India VIX")!;
    expect(vix).toMatchObject({ open: 18.085, close: 17.21, volume: null, turnoverCr: null, pe: null, pb: null, divYield: null });
  });

  it("keeps only the wanted indices, under the name to store", () => {
    const wanted = (n: string) => (n.toLowerCase() === "nifty midcap 100" ? "NIFTY Midcap 100" : n === "Nifty 50" ? n : null);
    const bars = parseIndexCloseFile("f.csv", FILE, { ...opts, wanted });
    expect(bars.map((b) => b.indexName)).toEqual(["Nifty 50", "NIFTY Midcap 100"]);
  });

  it("reports and skips rows for another date, unreadable numbers or no close; 0 volume is not published", () => {
    const issues: DataQualityIssue[] = [];
    const text = [
      HEADER,
      ROWS[0]!.replace("17-04-2026", "16-04-2026"),
      ROWS[1]!.replace("70273.8", "7O273.8"),
      ROWS[2]!.replace("17014.6", "17,014.6"),
      "Nifty 100,17-04-2026,-,-,-,-,-,-,-,-,-,-,-",
      "Nifty 200,17-04-2026,-,-,-,13862.85,120.6,.88,0,0,22.99,3.59,1.18",
    ].join("\n");
    const bars = parseIndexCloseFile("f.csv", text, opts, issues);
    expect(bars).toHaveLength(1);
    expect(bars[0]).toMatchObject({ indexName: "Nifty 200", open: null, high: null, low: null, close: 13862.85, volume: null, turnoverCr: null });
    expect(issues.map((i) => i.code)).toEqual(["ARCHIVE_DATE_MISMATCH", "ARCHIVE_BAD_NUMBER", "ARCHIVE_BAD_ROW", "ARCHIVE_NO_CLOSE"]);
  });

  it("reads a file dated month first by its own date (seen in April 2023), and still skips other dates", () => {
    const issues: DataQualityIssue[] = [];
    const april = { ...opts, date: "2023-04-06" };
    const text = [
      HEADER,
      ROWS[0]!.replace("17-04-2026", "04-06-2023"), // 6 April 2023, month first
      ROWS[4]!.replace("17-04-2026", "06-04-2023"), // day first: the usual way
      ROWS[1]!.replace("17-04-2026", "04-07-2023"), // 7 April read month first: another date
    ].join("\n");
    const bars = parseIndexCloseFile("ind_close_all_06042023.csv", text, april, issues);
    expect(bars.map((b) => [b.indexName, b.date])).toEqual([["Nifty 50", "2023-04-06"], ["Nifty Bank", "2023-04-06"]]);
    expect(issues.map((i) => [i.code, i.severity])).toEqual([["ARCHIVE_DATE_MISMATCH", "WARNING"], ["ARCHIVE_DATE_ORDER", "INFO"]]);
  });

  it("refuses an error page or a changed header instead of guessing", () => {
    expect(() => parseIndexCloseFile("f.csv", "<html><body>Access denied</body></html>", opts)).toThrow(IndexArchiveFormatError);
    expect(() => parseIndexCloseFile("f.csv", HEADER.replace("Closing Index Value", "Close") + "\n" + ROWS[0], opts)).toThrow(/unexpected header/);
    expect(() => parseIndexCloseFile("f.csv", "", opts)).toThrow(/empty/);
  });

  it("downloads from the first address that has the file; none answering but 404 means no session", async () => {
    const asked: string[] = [];
    const fetchText = async (url: string) => {
      asked.push(url);
      if (url.includes("nsearchives") && url.includes("17042026")) throw new HttpStatusError(url, 403);
      if (url.includes("17042026")) return FILE;
      throw new HttpStatusError(url, 404);
    };
    expect((await fetchIndexCloseFile(fetchText, "2026-04-17"))!.url).toBe("https://archives.nseindia.com/content/indices/ind_close_all_17042026.csv");
    expect(await fetchIndexCloseFile(fetchText, "2026-04-18")).toBeNull();
    expect(asked).toHaveLength(4);
    const failing = async (url: string): Promise<string> => {
      throw new Error(`connection reset by ${url}`);
    };
    await expect(fetchIndexCloseFile(failing, "2026-04-17")).rejects.toThrow(/connection reset/);
  });
});
