/**
 * Canonical, provider-independent domain schemas. Every provider adapter must normalise into these.
 * Rules:
 *  - A value the source did not publish is `null`, never 0.
 *  - Prices are stored UNADJUSTED as published; adjusted series are derived on read (see adjustments in @fd/data).
 *  - Every record carries provenance (source, tool, retrievedAt, exchange timestamp when published).
 */
import { z } from "zod";

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");
export const nullableNum = z.number().finite().nullable();

export const DataSource = z.enum([
  "NSE_BHAVCOPY_MCP", // NSE public MCP: end-of-day bhavcopy history
  "NSE_LIVE_MCP", // NSE public MCP: delayed live snapshot (1–3 min)
  "STOCKSCANS_MCP", // StockScans MCP (fundamentals, classifications)
  "NSE_PUBLIC_FILES", // CSV files NSE publishes for download: index constituent lists (NSE Indices) and the equity list
  "NSE_FILINGS", // company filings NSE publishes: results and integrated filings (XBRL), shareholding, pledges
  "UPSTOX_API", // Upstox's developer API (fundamentals), read with the account holder's own read-only token
  "DALALOS_API", // DalalOS's REST API (company financials from exchange filings), read with the owner's own API key
  "ECB", // European Central Bank reference rates (rupee and dollar per euro)
  "US_TREASURY", // US Treasury daily par yield curve
  "EIA", // US Energy Information Administration: Brent spot price
  "BIS", // Bank for International Settlements: policy rate and consumer prices, as national authorities report them
  "GDELT", // GDELT Project's article list: news headlines with their links
  "DERIVED", // computed in this application from the sources above
]);
export type DataSource = z.infer<typeof DataSource>;

export const Provenance = z.object({
  source: DataSource,
  tool: z.string(),
  retrievedAt: z.string().datetime(),
  /** Exchange-published timestamp of the data itself, ISO-8601 UTC, when the source gives one. */
  exchangeTimestamp: z.string().datetime().nullable(),
  ingestionRunId: z.string().nullable().default(null),
});
export type Provenance = z.infer<typeof Provenance>;

export const MarketCapCategory = z.enum(["LARGE", "MID", "SMALL", "MICRO", "UNKNOWN"]);
export type MarketCapCategory = z.infer<typeof MarketCapCategory>;

export const Instrument = z.object({
  symbol: z.string().min(1),
  exchange: z.enum(["NSE", "BSE"]),
  series: z.string().nullable(),
  name: z.string().nullable(),
  isin: z.string().nullable(),
  sector: z.string().nullable(),
  industry: z.string().nullable(),
  marketCapCr: nullableNum,
  marketCapCategory: MarketCapCategory,
  stockscansKey: z.string().nullable(),
  isActive: z.boolean(),
});
export type Instrument = z.infer<typeof Instrument>;

/** One end-of-day bar exactly as published by the exchange (unadjusted). */
export const DailyBar = z.object({
  symbol: z.string(),
  series: z.string(),
  date: isoDate,
  open: z.number().finite(),
  high: z.number().finite(),
  low: z.number().finite(),
  close: z.number().finite(),
  /** Exchange "previous close" field (may itself be unadjusted across corporate actions). */
  prevClose: nullableNum,
  /** Last traded price; differs from the official close. */
  last: nullableNum,
  volume: z.number().int().nonnegative(),
  /** Traded value in ₹. */
  tradedValue: nullableNum,
  /** Daily VWAP = tradedValue / volume, derived. */
  vwap: nullableNum,
  deliveryQty: z.number().int().nonnegative().nullable(),
  provenance: Provenance,
});
export type DailyBar = z.infer<typeof DailyBar>;

export const IndexBar = z.object({
  indexName: z.string(),
  date: isoDate,
  open: nullableNum,
  high: nullableNum,
  low: nullableNum,
  close: z.number().finite(),
  volume: nullableNum,
  turnoverCr: nullableNum,
  pe: nullableNum,
  pb: nullableNum,
  divYield: nullableNum,
  provenance: Provenance,
});
export type IndexBar = z.infer<typeof IndexBar>;

export const CorporateActionType = z.enum(["SPLIT", "BONUS", "DIVIDEND", "RIGHTS", "DEMERGER", "OTHER"]);
export const CorporateAction = z.object({
  symbol: z.string(),
  exDate: isoDate,
  actionType: CorporateActionType,
  purpose: z.string(),
  /** Multiply pre-ex-date prices by this to make them comparable with post-ex-date prices. 1 = no price effect. */
  adjustmentFactor: z.number().positive(),
  provenance: Provenance,
});
export type CorporateAction = z.infer<typeof CorporateAction>;

export const LiveQuote = z.object({
  symbol: z.string(),
  series: z.string().nullable(),
  last: z.number().finite(),
  open: nullableNum,
  high: nullableNum,
  low: nullableNum,
  prevClose: nullableNum,
  change: nullableNum,
  pctChange: nullableNum,
  volume: nullableNum,
  /** Traded value in ₹ crore. */
  valueCr: nullableNum,
  high52w: nullableNum,
  low52w: nullableNum,
  pctChange30d: nullableNum,
  provenance: Provenance,
});
export type LiveQuote = z.infer<typeof LiveQuote>;

export const LiveIndexValue = z.object({
  indexName: z.string(),
  group: z.string().nullable(),
  last: z.number().finite(),
  previousClose: nullableNum,
  change: nullableNum,
  pctChange: nullableNum,
  open: nullableNum,
  high: nullableNum,
  low: nullableNum,
  provenance: Provenance,
});
export type LiveIndexValue = z.infer<typeof LiveIndexValue>;

export const MarketBreadth = z.object({
  date: isoDate,
  totalStocks: z.number().int(),
  advances: z.number().int(),
  declines: z.number().int(),
  unchanged: z.number().int(),
  adRatio: nullableNum,
  totalVolume: nullableNum,
  provenance: Provenance,
});
export type MarketBreadth = z.infer<typeof MarketBreadth>;

export const QualitySeverity = z.enum(["INFO", "WARNING", "ERROR"]);
export const DataQualityIssue = z.object({
  entity: z.enum(["DAILY_BAR", "INDEX_BAR", "CORPORATE_ACTION", "LIVE_QUOTE", "FUNDAMENTAL", "INGESTION", "CLASSIFICATION", "ANALYTICS"]),
  key: z.string(),
  date: isoDate.nullable(),
  code: z.string(),
  severity: QualitySeverity,
  message: z.string(),
});
export type DataQualityIssue = z.infer<typeof DataQualityIssue>;
