import type { DataQualityIssue } from "@fd/core";
import { describe, expect, it } from "vitest";
import { readZip, writeZip, ZipFormatError } from "../zip.js";
import {
  bhavcopyArchiveFile, BhavcopyArchiveFormatError, fetchBhavcopyArchive, isEquityShareIsin, parseBhavcopyArchive, parseSymbolChanges, symbolResolver,
  unzipBhavcopyArchive,
} from "./bhavcopy-archive.js";
import { HttpStatusError } from "./classification.js";

// Rows as published (cm06JAN2022bhav.csv and BhavCopy_NSE_CM_0_0_0_20240708_F_0000.csv, read 2026-12-08), with a few
// rows of other instruments: the gilt is from 3 Jan 2022 and the gold bond from 7 Dec 2026, re-dated; the ETF and
// SME rows are made up in the same shape.
const OLD_HEADER = "SYMBOL,SERIES,OPEN,HIGH,LOW,CLOSE,LAST,PREVCLOSE,TOTTRDQTY,TOTTRDVAL,TIMESTAMP,TOTALTRADES,ISIN,";
const OLD_ROWS = [
  "1018GS2026,GS,95.05,95.05,95.05,95.05,95.05,100,10,950.5,06-JAN-2022,1,IN0020010081,",
  "HDFC,EQ,2646.35,2654.75,2603.5,2620.4,2619,2673.65,4616700,12105100750.35,06-JAN-2022,98787,INE001A01036,",
  "IMFA,EQ,881.7,903,867.95,884.5,880,876.3,285023,251821726.4,06-JAN-2022,8876,INE919H01018,",
  "LIQUIDETF,EQ,1000,1000,999.99,1000,1000,1000,1234,1234000,06-JAN-2022,10,INF732E01037,",
  "MINDTREE,EQ,4620,4636.75,4571.3,4611.6,4609,4688.25,652846,3003395822,06-JAN-2022,58181,INE018I01017,",
  "SMEDEMO,SM,61,61,61,61,61,59,3000,183000,06-JAN-2022,2,INE0AB101014,",
  "TATAMTRDVR,EQ,250,255,248,253.5,253.4,249.9,1500000,379500000,06-JAN-2022,9000,IN9155A01020,",
];
const OLD = [OLD_HEADER, ...OLD_ROWS].join("\n") + "\n";

const NEW_HEADER =
  "TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,FininstrmActlXpryDt,StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,TtlTrfVal,TtlNbOfTxsExctd,SsnId,NewBrdLotQty,Rmks,Rsvd1,Rsvd2,Rsvd3,Rsvd4";
const NEW_ROWS = [
  "2024-07-08,2024-07-08,CM,NSE,STK,19078,IN0020200104,SGBJUN28,GB,,,,,2.5%GOLDBONDS2028SR-III,12555.01,12900.00,12535.01,12841.04,12839.39,12529.30,,12841.04,,,256,3278484.51,58,F1,1,,,,,",
  "2024-07-08,2024-07-08,CM,NSE,STK,20092,INE488B01017,TASTYBITE,EQ,,,,,TASTY BITE EATABLES LTD,10400.10,10534.50,10191.00,10273.20,10299.95,10374.25,,10272.10,,,2793,28877900.75,1046,F1,1,,,,,",
  "2024-07-08,2024-07-08,CM,NSE,STK,11491,INE372A01015,APARINDS,EQ,,,,,APAR INDUSTRIES LTD.,8954.00,8962.85,8708.00,8796.95,8823.00,8861.55,,8796.65,,,84851,748115997.10,21157,F1,1,,,,,",
  "2024-07-08,2024-07-08,CM,NSE,STK,21406,INE349W01017,AVADHSUGAR,BE,,,,,AVADH SUG & ENERGY LTD,647.45,653.85,636.10,638.75,638.00,646.45,,638.75,,,82601,53228906.25,5897,F1,1,,,,,",
];
const NEW = [NEW_HEADER, ...NEW_ROWS].join("\n") + "\n";

describe("bhavcopy archive files", () => {
  it("names the file of each session in the format NSE used then", () => {
    expect(bhavcopyArchiveFile("2024-07-05")).toEqual({
      format: "CM_BHAV", name: "cm05JUL2024bhav.csv.zip", url: "https://nsearchives.nseindia.com/content/historical/EQUITIES/2024/JUL/cm05JUL2024bhav.csv.zip",
    });
    expect(bhavcopyArchiveFile("2021-12-08").url).toBe("https://nsearchives.nseindia.com/content/historical/EQUITIES/2021/DEC/cm08DEC2021bhav.csv.zip");
    expect(bhavcopyArchiveFile("2024-07-08")).toEqual({
      format: "UDIFF", name: "BhavCopy_NSE_CM_0_0_0_20240708_F_0000.csv.zip", url: "https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_20240708_F_0000.csv.zip",
    });
  });

  it("keeps equity shares only, by ISIN", () => {
    expect(isEquityShareIsin("INE144J01027")).toBe(true); // 20 Microns
    expect(isEquityShareIsin("IN9155A01020")).toBe(true); // Tata Motors DVR
    expect(isEquityShareIsin("INF732E01037")).toBe(false); // fund units
    expect(isEquityShareIsin("IN0020200104")).toBe(false); // gold bond
    expect(isEquityShareIsin("INE338I07099")).toBe(false); // debenture (type 07)
    expect(isEquityShareIsin("INE144J0102")).toBe(false);
  });

  it("reads the pre-July-2024 format: equity rows in EQ, BE and BZ, everything else counted and left", () => {
    const issues: DataQualityIssue[] = [];
    const r = parseBhavcopyArchive("cm06JAN2022bhav.csv", OLD, { date: "2022-01-06" }, issues);
    expect(issues).toEqual([]);
    expect(r.format).toBe("CM_BHAV");
    expect(r.bars.map((b) => b.symbol)).toEqual(["HDFC", "IMFA", "MINDTREE", "TATAMTRDVR"]);
    expect(r.otherRows).toBe(3); // the gilt, the ETF and the SME stock
    expect(r.bars[0]).toEqual({
      symbol: "HDFC", series: "EQ", isin: "INE001A01036", date: "2022-01-06", open: 2646.35, high: 2654.75, low: 2603.5, close: 2620.4, last: 2619,
      prevClose: 2673.65, volume: 4616700, tradedValue: 12105100750.35, trades: 98787,
    });
  });

  it("reads the UDiFF format by column name", () => {
    const r = parseBhavcopyArchive("BhavCopy_NSE_CM_0_0_0_20240708_F_0000.csv", NEW, { date: "2024-07-08" });
    expect(r.format).toBe("UDIFF");
    expect(r.otherRows).toBe(1);
    expect(r.bars.map((b) => [b.symbol, b.series])).toEqual([["TASTYBITE", "EQ"], ["APARINDS", "EQ"], ["AVADHSUGAR", "BE"]]);
    expect(r.bars[1]).toMatchObject({ isin: "INE372A01015", open: 8954, high: 8962.85, low: 8708, close: 8796.95, last: 8823, prevClose: 8861.55, volume: 84851, tradedValue: 748115997.1, trades: 21157 });
  });

  it("reports and skips rows it cannot trust, and leaves sessions without a trade out", () => {
    const rows = [
      OLD_HEADER,
      "WRONGDAY,EQ,10,11,9,10.5,10.5,10,100,1000,05-JAN-2022,1,INE111A01011,",
      "BADNUM,EQ,10,1x,9,10.5,10.5,10,100,1000,06-JAN-2022,1,INE111B01011,",
      "BADBAR,EQ,10,9.5,9,10.5,10.5,10,100,1000,06-JAN-2022,1,INE111C01011,",
      "NOTRADE,BE,10,10,10,10,10,10,0,0,06-JAN-2022,0,INE111D01011,",
      "TWICE,EQ,10,11,9,10.5,10.5,10,100,1000,06-JAN-2022,1,INE111E01011,",
      "TWICE,EQ,10,11,9,10.6,10.5,10,100,1000,06-JAN-2022,1,INE111E01011,",
    ];
    const issues: DataQualityIssue[] = [];
    const r = parseBhavcopyArchive("cm06JAN2022bhav.csv", rows.join("\n"), { date: "2022-01-06" }, issues);
    expect(r.bars.map((b) => [b.symbol, b.close])).toEqual([["TWICE", 10.5]]);
    expect(r.untraded).toBe(1);
    expect(issues.map((i) => [i.key, i.code])).toEqual([
      ["WRONGDAY", "ARCHIVE_DATE_MISMATCH"], ["BADNUM", "ARCHIVE_BAD_NUMBER"], ["BADBAR", "ARCHIVE_INCONSISTENT_BAR"], ["TWICE", "ARCHIVE_DUPLICATE_ROW"],
    ]);
  });

  it("refuses an error page or another file in the archive's place", () => {
    expect(() => parseBhavcopyArchive("x.csv", "<!DOCTYPE html><html>404</html>", { date: "2022-01-06" })).toThrow(BhavcopyArchiveFormatError);
    expect(() => parseBhavcopyArchive("x.csv", "A,B,C\n1,2,3\n", { date: "2022-01-06" })).toThrow(/unexpected header/);
  });

  it("unzips the CSV and checks the archive's integrity", () => {
    const zip = writeZip([{ name: "cm06JAN2022bhav.csv", data: OLD }]);
    expect(unzipBhavcopyArchive("cm06JAN2022bhav.csv.zip", zip)).toBe(OLD);
    expect(readZip(writeZip([{ name: "a.txt", data: "stored as is", store: true }]))[0]!.data.toString()).toBe("stored as is");
    // a truncated download, a damaged one, and an HTML page saved under the zip's name
    expect(() => readZip(zip.subarray(0, zip.length - 30))).toThrow(ZipFormatError);
    const damaged = Buffer.from(zip);
    const at = 30 + "cm06JAN2022bhav.csv".length + 20; // a byte of the compressed data
    damaged[at] = damaged[at]! ^ 0xff;
    expect(() => readZip(damaged)).toThrow(ZipFormatError);
    expect(() => unzipBhavcopyArchive("x.zip", Buffer.from("<html>not found</html>"))).toThrow(BhavcopyArchiveFormatError);
    expect(() => unzipBhavcopyArchive("x.zip", writeZip([{ name: "readme.txt", data: "no csv" }]))).toThrow(/no CSV inside/);
  });

  it("downloads a session's file, and has none for a day without a session", async () => {
    const bytes = writeZip([{ name: "cm06JAN2022bhav.csv", data: OLD }]);
    const asked: string[] = [];
    const fetchBytes = async (url: string) => {
      asked.push(url);
      if (url.includes("cm06JAN2022")) return bytes;
      throw new HttpStatusError(url, 404);
    };
    expect((await fetchBhavcopyArchive(fetchBytes, "2022-01-06"))?.name).toBe("cm06JAN2022bhav.csv.zip");
    expect(await fetchBhavcopyArchive(fetchBytes, "2022-01-26")).toBeNull();
    await expect(fetchBhavcopyArchive(async (u) => Promise.reject(new HttpStatusError(u, 503)), "2022-01-06")).rejects.toThrow(/503/);
    expect(asked).toHaveLength(2);
  });
});

describe("symbol changes", () => {
  // rows of NSE's symbolchange.csv as published (read 2026-12-08), and one symbol taken up again, made up
  const CSV = [
    "NAME OF THE COMPANY,OLD SYMBOL,NEW SYMBOL,EFFECTIVE DATE",
    "LTIMindtree Limited,LTI,LTIM,05-DEC-2022",
    "LTM Limited,LTIM,LTM,27-FEB-2026",
    "ANDHRA PAPER LIMITED,IPAPPM,ANDPAPER,22-JAN-2020",
    "ANDHRA PAPER LIMITED,APPAPER,IPAPPM,21-JAN-2014",
    "ANDHRA PAPER LIMITED,ANDPAPER,ANDHRAPAP,05-MAR-2020",
    "Adani Energy Solutions Limited,ADANITRANS,ADANIENSOL,24-AUG-2023",
    '"Second Company, Ltd",REUSED,LATER,01-JAN-2025',
    "First Company Ltd,REUSED,EARLIER,01-JAN-2020",
    "Broken row,,X,01-JAN-2020",
  ].join("\n");

  it("reads the list and reports rows it cannot read", () => {
    const issues: DataQualityIssue[] = [];
    const changes = parseSymbolChanges("symbolchange.csv", CSV, issues);
    expect(changes).toHaveLength(8);
    expect(changes[0]).toEqual({ company: "LTIMindtree Limited", oldSymbol: "LTI", newSymbol: "LTIM", effective: "2022-12-05" });
    expect(changes[6]!.company).toBe("Second Company, Ltd");
    expect(issues.map((i) => i.code)).toEqual(["SYMBOL_CHANGE_UNREADABLE"]);
    expect(() => parseSymbolChanges("x.csv", "SYMBOL,NAME\n")).toThrow(/unexpected header/);
  });

  it("gives each row the symbol its company trades under today, through every later change", () => {
    const resolve = symbolResolver(parseSymbolChanges("symbolchange.csv", CSV));
    expect(resolve("LTI", "2022-01-06")).toBe("LTM");
    expect(resolve("LTIM", "2023-07-12")).toBe("LTM");
    expect(resolve("LTM", "2026-12-07")).toBe("LTM");
    expect(resolve("ADANITRANS", "2023-08-23")).toBe("ADANIENSOL");
    expect(resolve("APPAPER", "2013-06-03")).toBe("ANDHRAPAP");
    expect(resolve("ANDPAPER", "2020-02-14")).toBe("ANDHRAPAP");
    // a row under an old symbol after its change belongs to whoever uses the symbol then
    expect(resolve("REUSED", "2019-05-02")).toBe("EARLIER");
    expect(resolve("REUSED", "2022-05-02")).toBe("LATER");
    expect(resolve("REUSED", "2025-05-02")).toBe("REUSED");
    expect(resolve("HDFC", "2023-07-12")).toBe("HDFC");
  });
});
