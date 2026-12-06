/**
 * Parsers for the StockScans company-level tools: getRatios (metrics × companies), getShareholding,
 * getPeers and the lender asset-quality table inside getFinancials. Numbers the source does not publish
 * ("—") stay null.
 */
import type {
  AssetQualityQuarter,
  CompanySnapshot,
  IsoDate,
  LenderAssetQuality,
  PeerComparison,
  PeerRow,
  Provenance,
  ShareholdingPattern,
  ShareholdingQuarter,
} from "@fd/core";
import { isIsoDate } from "@fd/core";
import { ProviderResponseError } from "../mcp/types.js";
import { parseMarkdownTables, parseNumberCell, type MarkdownTable } from "./markdown.js";
import { parsePeriodLabel, resolveCompanies } from "./statements.js";

/** The getRatios metrics the fundamental engine reads. Up to 40 may be asked for in one call. */
export const SNAPSHOT_METRICS = [
  "Sector",
  "Industry",
  "Equity Shares",
  "Equity Shares 1 Year Back",
  "Equity Shares 2 Years Back",
  "Market Capitalization",
  "Close Price",
  "Book Value",
  "Dividend",
  "Dividend Yield",
  "Pledged Percentage",
  "Last Result Date",
  "Next Result Date",
  "Price To Earnings",
  "Price To Earnings Median 3 Years",
  "Price To Earnings Median 5 Years",
  "Price To Earnings Median 10 Years",
  "Industry PE Median",
  "Price To Book Value",
  "EV To EBITDA",
  "ROCE",
  "ROE",
  "Debt To Equity",
] as const;

export type MetricValue = number | string | null;

/** Parses a getRatios table into metric values per ticker. Units in metric names ("(₹ Cr)") are dropped. */
export function parseRatiosMarkdown(text: string): Map<string, Record<string, MetricValue>> {
  const companies = resolveCompanies(text);
  const table = parseMarkdownTables(text).find((t) => /^metric$/i.test(t.columns[0] ?? ""));
  if (!table) throw new ProviderResponseError("getRatios", `no metrics table in: ${text.slice(0, 200)}`);
  const columnTickers = table.columns.slice(1).map((header) => {
    const key = /\((\d+)\)\s*$/.exec(header)?.[1];
    return companies.find((c) => c.sourceKey === key)?.ticker ?? header;
  });
  const out = new Map<string, Record<string, MetricValue>>(columnTickers.map((t) => [t, {}]));
  for (const row of table.rows) {
    const metric = (row[0] ?? "").replace(/\s*\((?:₹\s*Cr|%)\)\s*$/, "").trim();
    columnTickers.forEach((ticker, i) => {
      const cell = (row[i + 1] ?? "").trim();
      const n = parseNumberCell(cell);
      out.get(ticker)![metric] = n != null ? n : /^(—|–|-|)$/.test(cell) ? null : cell;
    });
  }
  return out;
}

const numOf = (v: MetricValue | undefined) => (typeof v === "number" ? v : null);
const strOf = (v: MetricValue | undefined) => (typeof v === "string" && v !== "" ? v : null);
const dateOf = (v: MetricValue | undefined) => {
  const s = strOf(v);
  return s && isIsoDate(s) ? s : null;
};

/** Builds the point-in-time company snapshot from getRatios values. */
export function snapshotFromRatios(
  symbol: string,
  companyName: string | null,
  m: Record<string, MetricValue>,
  provenance: Provenance,
): CompanySnapshot {
  return {
    symbol,
    companyName,
    sector: strOf(m["Sector"]),
    industry: strOf(m["Industry"]),
    sharesOutstanding: numOf(m["Equity Shares"]),
    sharesOneYearBack: numOf(m["Equity Shares 1 Year Back"]),
    sharesTwoYearsBack: numOf(m["Equity Shares 2 Years Back"]),
    marketCapCr: numOf(m["Market Capitalization"]),
    closePrice: numOf(m["Close Price"]),
    dividendCr: numOf(m["Dividend"]),
    pledgedPct: numOf(m["Pledged Percentage"]),
    lastResultDate: dateOf(m["Last Result Date"]),
    nextResultDate: dateOf(m["Next Result Date"]),
    peMedian3y: numOf(m["Price To Earnings Median 3 Years"]),
    peMedian5y: numOf(m["Price To Earnings Median 5 Years"]),
    peMedian10y: numOf(m["Price To Earnings Median 10 Years"]),
    industryPeMedian: numOf(m["Industry PE Median"]),
    metrics: { ...m },
    provenance,
  };
}

/** Parses getShareholding: category holdings by quarter and the promoter pledge line. */
export function parseShareholdingMarkdown(text: string, provenance: Provenance, symbolHint?: string): ShareholdingPattern {
  const symbol = resolveCompanies(text)[0]?.ticker ?? symbolHint ?? "UNKNOWN";
  const table = parseMarkdownTables(text).find((t) => /^holder/i.test(t.columns[0] ?? ""));
  if (!table) throw new ProviderResponseError("getShareholding", `no holding table for ${symbol}`);
  const labels = table.columns.slice(1).filter((c) => !/^change$/i.test(c));
  const byRow = rowsByLabel(table);
  const pick = (re: RegExp, i: number) => {
    const row = [...byRow.entries()].find(([label]) => re.test(label))?.[1];
    return row ? parseNumberCell(row[i + 1]) : null;
  };
  const quarters: ShareholdingQuarter[] = labels.map((label, i) => ({
    label,
    periodEnd: parsePeriodLabel(label, "QUARTERLY")?.periodEnd ?? null,
    promoterPct: pick(/^promoter/i, i),
    fiiPct: pick(/^fii/i, i),
    diiPct: pick(/^dii/i, i),
    governmentPct: pick(/^gov/i, i),
    publicPct: pick(/^public/i, i),
    shareholders: pick(/shareholders/i, i),
  }));
  quarters.sort((a, b) => (a.periodEnd ?? "").localeCompare(b.periodEnd ?? ""));
  const pledge = /promoter pledge[^:]*:\s*([\d.]+)%\s*now\s*·\s*([\d.]+)%\s*a quarter ago\s*·\s*([\d.]+)%\s*a year ago/i.exec(text);
  return {
    symbol,
    quarters,
    pledge: {
      nowPct: pledge ? Number(pledge[1]) : null,
      quarterAgoPct: pledge ? Number(pledge[2]) : null,
      yearAgoPct: pledge ? Number(pledge[3]) : null,
    },
    provenance,
  };
}

function rowsByLabel(table: MarkdownTable): Map<string, string[]> {
  return new Map(table.rows.map((r) => [(r[0] ?? "").trim(), r]));
}

const PEER_COLUMNS: Array<[RegExp, keyof PeerRow]> = [
  [/^mcap/i, "marketCapCr"],
  [/^p\/e$/i, "pe"],
  [/^p\/b$/i, "pb"],
  [/^ev\/ebitda$/i, "evEbitda"],
  [/^rev gr ttm$/i, "revenueGrowthTtmPct"],
  [/^rev gr 3y$/i, "revenueCagr3yPct"],
  [/^pat gr 3y$/i, "patCagr3yPct"],
  [/^opm$/i, "opmPct"],
  [/^roce$/i, "rocePct"],
  [/^roe$/i, "roePct"],
  [/^d\/e$/i, "debtToEquity"],
  [/^ret 1y$/i, "return1yPct"],
];

/** Parses getPeers: the subject is the bold row; the source's own "Peer median" row is kept separately. */
export function parsePeersMarkdown(text: string, provenance: Provenance, symbolHint?: string): PeerComparison {
  const symbol = resolveCompanies(text)[0]?.ticker ?? symbolHint ?? "UNKNOWN";
  const table = parseMarkdownTables(text).find((t) => /^company$/i.test(t.columns[0] ?? ""));
  if (!table) throw new ProviderResponseError("getPeers", `no peer table for ${symbol}`);
  const industry = /##\s*Peers\s*—\s*(.+?)\s*\(by market cap\)/i.exec(text)?.[1] ?? null;
  const toRow = (cells: string[]): PeerRow => {
    const raw = (cells[0] ?? "").trim();
    const row: PeerRow = {
      name: raw.replace(/\*\*/g, "").trim(),
      sourceKey: /^\d+$/.test((cells[1] ?? "").trim()) ? cells[1]!.trim() : null,
      isSubject: /^\*\*.*\*\*$/.test(raw),
      marketCapCr: null, pe: null, pb: null, evEbitda: null, revenueGrowthTtmPct: null, revenueCagr3yPct: null,
      patCagr3yPct: null, opmPct: null, rocePct: null, roePct: null, debtToEquity: null, return1yPct: null,
    };
    table.columns.forEach((col, i) => {
      const target = PEER_COLUMNS.find(([re]) => re.test(col.trim()))?.[1];
      if (target) (row as unknown as Record<string, number | null>)[target] = parseNumberCell(cells[i]);
    });
    return row;
  };
  const rows: PeerRow[] = [];
  let median: PeerRow | null = null;
  for (const cells of table.rows) {
    if (/^peer median$/i.test((cells[0] ?? "").trim())) median = toRow(cells);
    else rows.push(toRow(cells));
  }
  return { symbol, industry, rows, median, provenance };
}

/** Parses the lender "Asset Quality & Capital" table from a getFinancials response; null when absent. */
export function parseLenderAssetQuality(text: string, provenance: Provenance, symbolHint?: string): LenderAssetQuality | null {
  const symbol = resolveCompanies(text)[0]?.ticker ?? symbolHint ?? "UNKNOWN";
  const table = parseMarkdownTables(text).find((t) => t.heading != null && /asset quality/i.test(t.heading));
  if (!table) return null;
  const col = (re: RegExp) => table.columns.findIndex((c) => re.test(c.trim()));
  const idx = { nim: col(/^nim/i), gnpa: col(/^gnpa/i), nnpa: col(/^nnpa/i), casa: col(/^casa/i), car: col(/^(car|crar)/i) };
  const val = (cells: string[], i: number) => (i >= 0 ? parseNumberCell(cells[i]) : null);
  const quarters: AssetQualityQuarter[] = table.rows.map((cells) => {
    const label = (cells[0] ?? "").trim();
    return {
      label,
      periodEnd: (parsePeriodLabel(label, "QUARTERLY")?.periodEnd ?? null) as IsoDate | null,
      nimPct: val(cells, idx.nim),
      gnpaPct: val(cells, idx.gnpa),
      nnpaPct: val(cells, idx.nnpa),
      casaPct: val(cells, idx.casa),
      carPct: val(cells, idx.car),
    };
  });
  quarters.sort((a, b) => (a.periodEnd ?? "").localeCompare(b.periodEnd ?? ""));
  return { symbol, basis: /standalone/i.test(table.heading ?? "") ? "STANDALONE" : "CONSOLIDATED", quarters, provenance };
}
