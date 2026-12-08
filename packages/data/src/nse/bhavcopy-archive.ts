/**
 * NSE's daily bhavcopy archive: one zipped file per session listing every security traded on NSE's capital-market
 * segment that day. Unlike a list of today's stocks, it holds the stocks that traded then, including those since
 * delisted, merged away or renamed, so it gives backtests a point-in-time universe (Phase 6d: survivorship).
 *
 * Two formats, checked from GitHub's runners on 2026-12-08:
 * - Sessions up to 5 July 2024: content/historical/EQUITIES/YYYY/MON/cmDDMONYYYYbhav.csv.zip, header
 *   "SYMBOL,SERIES,OPEN,HIGH,LOW,CLOSE,LAST,PREVCLOSE,TOTTRDQTY,TOTTRDVAL,TIMESTAMP,TOTALTRADES,ISIN," with dates
 *   like 08-DEC-2021.
 * - From 8 July 2024 (UDiFF): content/cm/BhavCopy_NSE_CM_0_0_0_YYYYMMDD_F_0000.csv.zip, header "TradDt,BizDt,
 *   Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,…,OpnPric,HghPric,LwPric,ClsPric,LastPric,
 *   PrvsClsgPric,…,TtlTradgVol,TtlTrfVal,TtlNbOfTxsExctd,…" with dates like 2024-07-08. Each format answers 404
 *   for the other's sessions.
 * Both hold unadjusted prices in rupees, the traded value in rupees and the ISIN; columns are read by name.
 *
 * Kept: equity shares (ISIN of an Indian company, security type 01) in the regular and trade-for-trade series
 * (EQ, BE, BZ), the series the pipeline stores. Not kept: SME platform series (SM, ST), ETFs and mutual-fund units
 * (INF ISINs), bonds, government securities, REITs and InvITs. A file for a day without a session does not exist.
 *
 * NSE's list of symbol changes (content/equities/symbolchange.csv: company, old symbol, new symbol, effective
 * date) links a renamed stock's rows to its current symbol, so its history does not break at the rename.
 */
import type { DataQualityIssue, IsoDate } from "@fd/core";
import { readZip } from "../zip.js";
import { HttpStatusError, parseCsv, type FetchBytes } from "./classification.js";
import { parseArchiveDate } from "./index-archive.js";

export const BHAVCOPY_ARCHIVE_BASE = "https://nsearchives.nseindia.com";
/** The first session published in the UDiFF format (and the first without the older file). */
export const UDIFF_FIRST_SESSION: IsoDate = "2024-07-08";
export const BHAVCOPY_ARCHIVE_TOOL = "cm_bhavcopy_archive";
/** Series kept, as the pipeline stores them (EQ regular; BE and BZ trade for trade). */
export const ARCHIVE_EQUITY_SERIES: readonly string[] = ["EQ", "BE", "BZ"];
export const SYMBOL_CHANGE_URLS: readonly string[] = [
  "https://nsearchives.nseindia.com/content/equities/symbolchange.csv",
  "https://archives.nseindia.com/content/equities/symbolchange.csv",
];

export type BhavcopyFormat = "CM_BHAV" | "UDIFF";

/** Raised when a file is not the expected archive (a changed format, or an error page in its place). */
export class BhavcopyArchiveFormatError extends Error {
  constructor(file: string, detail: string) {
    super(`${file}: ${detail}`);
    this.name = "BhavcopyArchiveFormatError";
  }
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** The archive file for a session: its format, name and address. */
export function bhavcopyArchiveFile(date: IsoDate): { format: BhavcopyFormat; name: string; url: string } {
  const [y, m, d] = date.split("-") as [string, string, string];
  if (date >= UDIFF_FIRST_SESSION) {
    const name = `BhavCopy_NSE_CM_0_0_0_${y}${m}${d}_F_0000.csv.zip`;
    return { format: "UDIFF", name, url: `${BHAVCOPY_ARCHIVE_BASE}/content/cm/${name}` };
  }
  const mon = MONTHS[Number(m) - 1]!;
  const name = `cm${d}${mon}${y}bhav.csv.zip`;
  return { format: "CM_BHAV", name, url: `${BHAVCOPY_ARCHIVE_BASE}/content/historical/EQUITIES/${y}/${mon}/${name}` };
}

/** Equity shares of an Indian company: INE (or IN9, e.g. differential-voting shares), issuer code, type 01. */
export const isEquityShareIsin = (isin: string): boolean => /^IN[E9][0-9A-Z]{4}01[0-9A-Z]{2}[0-9]$/.test(isin);

/** One stock's session from the archive, as published (unadjusted). */
export interface ArchiveEquityBar {
  symbol: string;
  series: string;
  isin: string;
  date: IsoDate;
  open: number;
  high: number;
  low: number;
  close: number;
  last: number | null;
  prevClose: number | null;
  volume: number;
  /** Rupees. */
  tradedValue: number | null;
  trades: number | null;
}

export interface BhavcopyParseResult {
  format: BhavcopyFormat;
  bars: ArchiveEquityBar[];
  /** Rows of other series or instruments (SME, ETFs, bonds, …), not read. */
  otherRows: number;
  /** Equity rows without a trade that session (volume 0): not a price, so not kept. */
  untraded: number;
}

const COLUMNS: Record<BhavcopyFormat, Record<keyof Omit<ArchiveEquityBar, "date"> | "date", string>> = {
  CM_BHAV: {
    symbol: "SYMBOL", series: "SERIES", isin: "ISIN", date: "TIMESTAMP", open: "OPEN", high: "HIGH", low: "LOW", close: "CLOSE", last: "LAST",
    prevClose: "PREVCLOSE", volume: "TOTTRDQTY", tradedValue: "TOTTRDVAL", trades: "TOTALTRADES",
  },
  UDIFF: {
    symbol: "TckrSymb", series: "SctySrs", isin: "ISIN", date: "TradDt", open: "OpnPric", high: "HghPric", low: "LwPric", close: "ClsPric", last: "LastPric",
    prevClose: "PrvsClsgPric", volume: "TtlTradgVol", tradedValue: "TtlTrfVal", trades: "TtlNbOfTxsExctd",
  },
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Reads one session's file (the CSV inside the zip). Equity rows that cannot be read, or whose prices are not a
 * consistent bar, are reported as issues and skipped; a file that is not one of the two formats throws.
 */
export function parseBhavcopyArchive(file: string, text: string, opts: { date: IsoDate }, issues: DataQualityIssue[] = []): BhavcopyParseResult {
  const body = text.replace(/^\uFEFF/, "");
  if (/^\s*</.test(body)) throw new BhavcopyArchiveFormatError(file, "an HTML page, not the CSV file");
  const rows = parseCsv(body);
  if (!rows.length) throw new BhavcopyArchiveFormatError(file, "empty file");
  const header = rows[0]!.map((h) => h.trim());
  const format: BhavcopyFormat | null = header.includes("TckrSymb") && header.includes("SctySrs") ? "UDIFF" : header.includes("SYMBOL") && header.includes("TIMESTAMP") ? "CM_BHAV" : null;
  if (!format) throw new BhavcopyArchiveFormatError(file, `unexpected header: ${rows[0]!.join(",").slice(0, 200)}`);
  const cols = COLUMNS[format];
  const at: Record<string, number> = {};
  for (const [key, name] of Object.entries(cols)) {
    const i = header.indexOf(name);
    if (i < 0) throw new BhavcopyArchiveFormatError(file, `no column ${name} in the ${format} header`);
    at[key] = i;
  }
  const note = (key: string, code: string, message: string, severity: DataQualityIssue["severity"] = "WARNING") =>
    issues.push({ entity: "DAILY_BAR", key, date: opts.date, code, severity, message: `${file}: ${message}` });

  const out: ArchiveEquityBar[] = [];
  const seen = new Set<string>();
  let otherRows = 0;
  let untraded = 0;
  for (const cells of rows.slice(1)) {
    const cell = (k: string) => (cells[at[k]!] ?? "").trim();
    // the kept series as shared strings: millions of bars are held in memory at once
    const series = ARCHIVE_EQUITY_SERIES.find((s) => s === cell("series"));
    const isin = cell("isin");
    if (!series || !isEquityShareIsin(isin)) {
      otherRows++;
      continue;
    }
    const symbol = cell("symbol").toUpperCase();
    if (!symbol) {
      note(isin, "ARCHIVE_BAD_ROW", "row without a symbol: skipped");
      continue;
    }
    const rawDate = cell("date");
    const date = format === "UDIFF" ? (ISO.test(rawDate) ? rawDate : null) : parseArchiveDate(rawDate);
    if (date !== opts.date) {
      note(symbol, "ARCHIVE_DATE_MISMATCH", `row dated ${JSON.stringify(rawDate)}, expected ${opts.date}: skipped`);
      continue;
    }
    const num = (k: string): number | null | undefined => {
      const raw = cell(k);
      if (raw === "" || raw === "-") return null;
      const n = Number(raw.replace(/,/g, ""));
      return Number.isFinite(n) ? n : undefined;
    };
    const v = { open: num("open"), high: num("high"), low: num("low"), close: num("close"), last: num("last"), prevClose: num("prevClose"), volume: num("volume"), tradedValue: num("tradedValue"), trades: num("trades") };
    const bad = Object.entries(v).find(([, x]) => x === undefined);
    if (bad) {
      note(symbol, "ARCHIVE_BAD_NUMBER", `unreadable ${bad[0]} ${JSON.stringify(cell(bad[0]))}: skipped`);
      continue;
    }
    const { open, high, low, close, volume } = v as Record<string, number | null>;
    if (volume === 0) {
      untraded++;
      continue;
    }
    if (open == null || high == null || low == null || close == null || volume == null || volume < 0) {
      note(symbol, "ARCHIVE_INCOMPLETE_BAR", "a price or the volume is missing: skipped");
      continue;
    }
    if (!(low > 0) || high < Math.max(open, close, low) || low > Math.min(open, close)) {
      note(symbol, "ARCHIVE_INCONSISTENT_BAR", `open ${open}, high ${high}, low ${low}, close ${close} do not form a bar: skipped`);
      continue;
    }
    const key = `${symbol}|${series}`;
    if (seen.has(key)) {
      note(symbol, "ARCHIVE_DUPLICATE_ROW", `second ${series} row for ${symbol}: skipped`);
      continue;
    }
    seen.add(key);
    out.push({
      symbol, series, isin, date: opts.date, open, high, low, close, last: v.last ?? null, prevClose: v.prevClose ?? null, volume,
      tradedValue: v.tradedValue ?? null, trades: v.trades ?? null,
    });
  }
  return { format, bars: out, otherRows, untraded };
}

/** The CSV inside a downloaded archive file. */
export function unzipBhavcopyArchive(file: string, bytes: Uint8Array): string {
  let entries;
  try {
    entries = readZip(bytes);
  } catch (err) {
    throw new BhavcopyArchiveFormatError(file, err instanceof Error ? err.message : String(err));
  }
  const csv = entries.find((e) => e.name.toLowerCase().endsWith(".csv"));
  if (!csv) throw new BhavcopyArchiveFormatError(file, `no CSV inside (${entries.map((e) => e.name).join(", ") || "empty archive"})`);
  return csv.data.toString("utf8");
}

/** Downloads one session's file: its bytes, or null when the server has none for that day (404). */
export async function fetchBhavcopyArchive(fetchBytes: FetchBytes, date: IsoDate): Promise<{ url: string; name: string; bytes: Uint8Array } | null> {
  const f = bhavcopyArchiveFile(date);
  try {
    return { url: f.url, name: f.name, bytes: await fetchBytes(f.url) };
  } catch (err) {
    if (err instanceof HttpStatusError && err.status === 404) return null;
    throw err;
  }
}

// ---------- symbol changes ----------

export interface SymbolChange {
  company: string;
  oldSymbol: string;
  newSymbol: string;
  /** The first session under the new symbol. */
  effective: IsoDate;
}

const CHANGE_HEADER = ["NAME OF THE COMPANY", "OLD SYMBOL", "NEW SYMBOL", "EFFECTIVE DATE"];

/** Reads NSE's symbolchange.csv. Rows that cannot be read are reported and skipped; a wrong header throws. */
export function parseSymbolChanges(file: string, text: string, issues: DataQualityIssue[] = []): SymbolChange[] {
  const body = text.replace(/^\uFEFF/, "");
  if (/^\s*</.test(body)) throw new BhavcopyArchiveFormatError(file, "an HTML page, not the CSV file");
  const rows = parseCsv(body);
  const header = (rows[0] ?? []).map((h) => h.trim().toUpperCase());
  if (CHANGE_HEADER.some((h, i) => header[i] !== h)) throw new BhavcopyArchiveFormatError(file, `unexpected header: ${(rows[0] ?? []).join(",").slice(0, 200)}`);
  const out: SymbolChange[] = [];
  for (const cells of rows.slice(1)) {
    const [company, oldSymbol, newSymbol, rawDate] = cells.map((c) => c.trim());
    const effective = parseArchiveDate(rawDate ?? "");
    if (!oldSymbol || !newSymbol || !effective || oldSymbol.toUpperCase() === newSymbol.toUpperCase()) {
      issues.push({ entity: "CLASSIFICATION", key: oldSymbol || "?", date: null, code: "SYMBOL_CHANGE_UNREADABLE", severity: "WARNING", message: `${file}: unreadable row ${JSON.stringify(cells.join(","))}: skipped` });
      continue;
    }
    out.push({ company: company ?? "", oldSymbol: oldSymbol.toUpperCase(), newSymbol: newSymbol.toUpperCase(), effective });
  }
  return out;
}

/**
 * The symbol a row is known by today: a row under an old symbol, dated before the change, belongs to the new
 * symbol, through every later change. A symbol given up and later taken by another company keeps its later rows.
 */
export function symbolResolver(changes: readonly SymbolChange[]): (symbol: string, date: IsoDate) => string {
  const bySymbol = new Map<string, SymbolChange[]>();
  for (const c of changes) {
    const list = bySymbol.get(c.oldSymbol) ?? [];
    list.push(c);
    bySymbol.set(c.oldSymbol, list);
  }
  for (const list of bySymbol.values()) list.sort((a, b) => (a.effective < b.effective ? -1 : a.effective > b.effective ? 1 : 0));
  return (symbol, date) => {
    let s = symbol;
    const visited = new Set<string>();
    for (let hop = 0; hop < 20 && !visited.has(s); hop++) {
      visited.add(s);
      // the first change of this symbol after the row's date is the one its company went through next
      const next = bySymbol.get(s)?.find((c) => c.effective > date);
      if (!next) break;
      s = next.newSymbol;
    }
    return s;
  };
}
