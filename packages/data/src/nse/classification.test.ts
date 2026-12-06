import type { DataQualityIssue } from "@fd/core";
import { describe, expect, it } from "vitest";
import {
  buildClassification, ClassificationDownloadError, ClassificationFormatError, CONSTITUENT_LISTS, EQUITY_LIST_MIRRORS, EQUITY_LIST_URL, fetchClassification,
  HttpStatusError, parseConstituentList, parseCsv, parseEquityList, parseNseListingDate, type Constituent,
} from "./classification.js";

// Header and rows as downloaded from GitHub's runners on 2026-12-06 (the first rows of each file).
const HEADER = "Company Name,Industry,Symbol,Series,ISIN Code";
const ROWS = {
  ADANIENT: "Adani Enterprises Ltd.,Metals & Mining,ADANIENT,EQ,INE423A01024",
  ADANIPORTS: "Adani Ports and Special Economic Zone Ltd.,Services,ADANIPORTS,EQ,INE742F01042",
  ABB: "ABB India Ltd.,Capital Goods,ABB,EQ,INE117A01022",
  ADANIENSOL: "Adani Energy Solutions Ltd.,Power,ADANIENSOL,EQ,INE931S01010",
  "360ONE": "360 ONE WAM Ltd.,Financial Services,360ONE,EQ,INE466L01038",
  AIAENG: "AIA Engineering Ltd.,Capital Goods,AIAENG,EQ,INE212H01026",
  ACC: "ACC Ltd.,Construction Materials,ACC,EQ,INE012A01025",
  ACMESOLAR: "ACME Solar Holdings Ltd.,Power,ACMESOLAR,EQ,INE622W01025",
  AXISCADES: "AXISCADES Technologies Ltd.,Capital Goods,AXISCADES,EQ,INE555B01013",
  AARTIPHARM: "Aarti Pharmalabs Ltd.,Healthcare,AARTIPHARM,EQ,INE0LRU01027",
};
type Sym = keyof typeof ROWS;
const csv = (...symbols: Sym[]) => [HEADER, ...symbols.map((s) => ROWS[s])].join("\r\n") + "\r\n";
const EQUITY_HEADER = "SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE";
const EQUITY_ROWS = [
  "20MICRONS,20 Microns Limited,EQ,06-OCT-2008,5,1,INE144J01027,5",
  "21STCENMGM,21st Century Management Services Limited,BE,03-MAY-1995,10,1,INE253B01015,10",
];

const prov = { source: "NSE_PUBLIC_FILES" as const, tool: "test", retrievedAt: "2026-12-06T16:29:05.000Z", exchangeTimestamp: null, ingestionRunId: null };

const parse = (key: string, text: string) => parseConstituentList(key, text);
function lists(over: Partial<Record<string, Sym[]>> = {}): Map<string, Constituent[]> {
  const base: Record<string, Sym[]> = {
    nifty50: ["ADANIENT", "ADANIPORTS"],
    nifty100: ["ADANIENT", "ADANIPORTS", "ABB", "ADANIENSOL"],
    midcap150: ["360ONE", "AIAENG"],
    smallcap250: ["ACC", "ACMESOLAR"],
    microcap250: ["AXISCADES", "AARTIPHARM"],
    totalmarket: ["ADANIENT", "ADANIPORTS", "ABB", "ADANIENSOL", "360ONE", "AIAENG", "ACC", "ACMESOLAR", "AXISCADES", "AARTIPHARM"],
    ...over,
  };
  return new Map(Object.entries(base).map(([k, v]) => [k, parse(k, csv(...v))]));
}

describe("CSV parsing", () => {
  it("handles quotes, doubled quotes, CRLF, a byte-order mark and blank lines", () => {
    expect(parseCsv('\uFEFFa,b\r\n"x, y","say ""hi"""\n\n1,\n')).toEqual([["a", "b"], ["x, y", 'say "hi"'], ["1", ""]]);
  });

  it("reads a constituent list and rejects a changed format", () => {
    const rows = parse("ind_nifty50list.csv", csv("ADANIENT", "ADANIPORTS"));
    expect(rows[0]).toEqual({ name: "Adani Enterprises Ltd.", sector: "Metals & Mining", symbol: "ADANIENT", series: "EQ", isin: "INE423A01024" });
    expect(() => parse("x.csv", "Company,Sector,Symbol\nA,B,C")).toThrow(ClassificationFormatError);
    expect(() => parse("x.csv", `${HEADER}\nAdani,Metals,adanient,EQ,INE423A01024`)).toThrow(/Symbol/);
    expect(() => parse("x.csv", `${HEADER}\nAdani,Metals,ADANIENT,EQ`)).toThrow(/wrong number of fields/);
  });

  it("one bad row is skipped and reported; many bad rows mean the format changed", () => {
    // 40 good rows (fictional symbols, valid ISIN pattern) and one with a broken symbol.
    const good = Array.from({ length: 40 }, (_, i) => `Company ${i} Ltd.,Capital Goods,CO${i},EQ,INE${String(i).padStart(3, "0")}A01019`);
    const issues: DataQualityIssue[] = [];
    const rows = parseConstituentList("list.csv", [HEADER, ...good.slice(0, 20), "Broken Ltd.,Capital Goods,broken sym,EQ,INE999A01019", ...good.slice(20)].join("\n"), issues);
    expect(rows).toHaveLength(40);
    expect(issues).toEqual([expect.objectContaining({ code: "ROW_SKIPPED", severity: "WARNING", key: "list.csv row 22" })]);
    // Three bad rows in 43 is over the 5% limit.
    const three = [HEADER, ...good, "A,B,bad1,EQ,X", "A,B,bad2,EQ,X", "A,B,bad3,EQ,X"].join("\n");
    expect(() => parseConstituentList("list.csv", three)).toThrow(/3 of 43 rows unusable/);
  });

  it("a malformed ISIN keeps the stock without one; invisible characters and lower case are repaired", () => {
    const issues: DataQualityIssue[] = [];
    const rows = parseConstituentList(
      "list.csv",
      [HEADER, "Demerged Co Ltd.,Capital Goods,DUMMYCO,EQ,DUMMY0000001", "Abb India Ltd.,Capital Goods,ABB,EQ,ine117a01022\u200B"].join("\n"),
      issues,
    );
    expect(rows.map((r) => [r.symbol, r.isin])).toEqual([["DUMMYCO", null], ["ABB", "INE117A01022"]]);
    expect(issues.map((i) => [i.key, i.code, i.severity])).toEqual([["DUMMYCO", "INVALID_ISIN", "WARNING"], ["ABB", "ISIN_REPAIRED", "INFO"]]);
    expect(issues[0]!.message).toContain('"DUMMY0000001"');
  });

  it("reads NSE's equity list, whose header has stray spaces", () => {
    const eq = parseEquityList([EQUITY_HEADER, ...EQUITY_ROWS].join("\n"));
    expect(eq).toEqual([
      { symbol: "20MICRONS", name: "20 Microns Limited", series: "EQ", listingDate: "2008-10-06", faceValue: 5, isin: "INE144J01027" },
      { symbol: "21STCENMGM", name: "21st Century Management Services Limited", series: "BE", listingDate: "1995-05-03", faceValue: 10, isin: "INE253B01015" },
    ]);
  });

  it("listing dates: NSE's dd-MMM-yyyy, anything else is null", () => {
    expect(parseNseListingDate("06-OCT-2008")).toBe("2008-10-06");
    expect(parseNseListingDate("1-Jan-2020")).toBe("2020-01-01");
    expect(parseNseListingDate("31-FEB-2020")).toBeNull();
    expect(parseNseListingDate("")).toBeNull();
  });
});

describe("classification", () => {
  const equities = parseEquityList([EQUITY_HEADER, "ABB,ABB India Limited,EQ,15-NOV-1995,2,1,INE117A01022,2", ...EQUITY_ROWS].join("\n"));

  it("size category from index membership, sector from the lists, name from the equity list", () => {
    const snap = buildClassification(lists(), equities, prov);
    expect(snap.asOf).toBe("2026-12-06");
    const by = new Map(snap.stocks.map((s) => [s.symbol, s]));
    expect(by.get("ABB")).toEqual({
      symbol: "ABB", name: "ABB India Limited", isin: "INE117A01022", series: "EQ", listingDate: "1995-11-15", faceValue: 2,
      sector: "Capital Goods", marketCapCategory: "LARGE", indices: ["Nifty 100", "Nifty Next 50", "Nifty 500", "Nifty Total Market"],
    });
    expect(by.get("ADANIENT")!.indices).toEqual(["Nifty 50", "Nifty 100", "Nifty 500", "Nifty Total Market"]);
    expect(by.get("AIAENG")).toMatchObject({ marketCapCategory: "MID", indices: ["Nifty Midcap 150", "Nifty 500", "Nifty Total Market"] });
    expect(by.get("ACC")).toMatchObject({ marketCapCategory: "SMALL", sector: "Construction Materials" });
    expect(by.get("AARTIPHARM")).toMatchObject({ marketCapCategory: "MICRO", indices: ["Nifty Microcap 250", "Nifty Total Market"], series: null });
    // Outside every list: no sector and no size category, not a guess.
    expect(by.get("20MICRONS")).toMatchObject({ sector: null, marketCapCategory: "UNKNOWN", indices: [], series: "EQ" });
    expect(by.get("21STCENMGM")!.series).toBe("BE");
    expect(snap.listSizes).toMatchObject({ "Nifty 50": 2, "Nifty Total Market": 10 });
    // Every list is shorter than its nominal size here, and constituents missing from the equity list are noted.
    expect(snap.issues.filter((i) => i.code === "LIST_SIZE_UNEXPECTED")).toHaveLength(CONSTITUENT_LISTS.length);
    expect(snap.issues.find((i) => i.key === "AARTIPHARM")).toMatchObject({ code: "NOT_IN_EQUITY_LIST", severity: "INFO" });
  });

  it("a stock in two size lists is reported and left UNKNOWN", () => {
    const snap = buildClassification(lists({ midcap150: ["360ONE", "AIAENG", "ABB"] }), equities, prov);
    expect(snap.stocks.find((s) => s.symbol === "ABB")!.marketCapCategory).toBe("UNKNOWN");
    expect(snap.issues.find((i) => i.code === "OVERLAPPING_SIZE_LISTS")).toMatchObject({ key: "ABB", severity: "ERROR" });
  });

  it("a size-list stock missing from the Total Market list, and a Nifty 50 stock outside Nifty 100, are reported", () => {
    const snap = buildClassification(lists({ totalmarket: ["ADANIENT", "ADANIPORTS", "ABB"], nifty100: ["ADANIENT", "ABB", "ADANIENSOL"] }), equities, prov);
    expect(snap.issues.filter((i) => i.code === "NOT_IN_TOTAL_MARKET").map((i) => i.key)).toContain("ACC");
    expect(snap.issues.find((i) => i.code === "NIFTY50_NOT_IN_NIFTY100")!.key).toBe("ADANIPORTS");
  });

  it("downloads every list and the equity file through the given fetcher", async () => {
    const asked: string[] = [];
    const l = lists();
    const fetchText = async (url: string) => {
      asked.push(url);
      const src = CONSTITUENT_LISTS.find((s) => s.url === url);
      if (src) return csv(...l.get(src.key)!.map((c) => c.symbol as Sym));
      return [EQUITY_HEADER, ...EQUITY_ROWS].join("\n");
    };
    const snap = await fetchClassification(fetchText, { now: () => new Date("2026-12-06T18:00:00Z"), ingestionRunId: "run-1" });
    expect(asked).toHaveLength(CONSTITUENT_LISTS.length + 1);
    expect(snap.asOf).toBe("2026-12-06"); // 23:30 IST
    expect(snap.provenance).toMatchObject({ source: "NSE_PUBLIC_FILES", ingestionRunId: "run-1" });
    expect(snap.provenance.tool).toBe("index constituent lists and EQUITY_L.csv from nsearchives.nseindia.com, www.niftyindices.com");
    expect(snap.sources["Nifty 50"]).toBe(CONSTITUENT_LISTS[0]!.url);
    expect(snap.stocks.length).toBe(12);
  });

  it("a refused address falls back to the mirror; when every address fails, each failure is reported", async () => {
    const l = lists();
    const serve = (url: string) => {
      const src = CONSTITUENT_LISTS.find((s) => s.url === url || s.mirrors.includes(url));
      if (src) return csv(...l.get(src.key)!.map((c) => c.symbol as Sym));
      return [EQUITY_HEADER, ...EQUITY_ROWS].join("\n");
    };
    const refuseIndices = async (url: string) => {
      if (url.includes("niftyindices.com")) throw new HttpStatusError(url, 403);
      return serve(url);
    };
    const snap = await fetchClassification(refuseIndices);
    expect(snap.sources["Nifty 50"]).toBe(CONSTITUENT_LISTS[0]!.mirrors[0]);
    expect(snap.sources["Equity list"]).toBe(EQUITY_LIST_URL);
    expect(snap.stocks.length).toBe(12);
    expect(snap.provenance.tool).toContain("nsearchives.nseindia.com");

    const refuseAll = async (url: string): Promise<string> => {
      throw new HttpStatusError(url, 403);
    };
    const err = await fetchClassification(refuseAll).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClassificationDownloadError);
    expect((err as ClassificationDownloadError).attempts.map((a) => a.url)).toEqual([CONSTITUENT_LISTS[0]!.url, ...CONSTITUENT_LISTS[0]!.mirrors]);
    expect((err as Error).message).toMatch(/HTTP 403/);

    // The equity list has its own mirror.
    const refuseEquity = async (url: string) => {
      if (url === EQUITY_LIST_URL) throw new HttpStatusError(url, 403);
      return serve(url);
    };
    expect((await fetchClassification(refuseEquity)).sources["Equity list"]).toBe(EQUITY_LIST_MIRRORS[0]);
  });

  it("a changed format at every address is a format error, not a download error", async () => {
    await expect(fetchClassification(async () => "Symbol;Sector\nX;Y")).rejects.toThrow(ClassificationFormatError);
  });

  it("problems found while parsing reach the snapshot's issues", async () => {
    const l = lists();
    const fetchText = async (url: string) => {
      const src = CONSTITUENT_LISTS.find((s) => s.url === url);
      if (src?.key === "microcap250") return `${csv("AXISCADES", "AARTIPHARM")}Placeholder Ltd.,Capital Goods,DUMMYCO,EQ,DUMMY0000001\r\n`;
      if (src) return csv(...l.get(src.key)!.map((c) => c.symbol as Sym));
      return [EQUITY_HEADER, ...EQUITY_ROWS].join("\n");
    };
    const snap = await fetchClassification(fetchText);
    expect(snap.issues.find((i) => i.code === "INVALID_ISIN")).toMatchObject({ key: "DUMMYCO", severity: "WARNING" });
    expect(snap.stocks.find((s) => s.symbol === "DUMMYCO")).toMatchObject({ isin: null, marketCapCategory: "MICRO" });
  });
});
