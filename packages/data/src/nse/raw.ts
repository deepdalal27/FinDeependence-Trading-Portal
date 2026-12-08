/** Raw response shapes of the NSE public MCP servers, as observed on 2026-12-06. Validated, not trusted. */
import { z } from "zod";

const num = z.number();
const optNum = z.number().nullable().optional();

export const RawStockBar = z.object({
  symbol: z.string(),
  series: z.string(),
  ltp: optNum,
  open: num,
  high: num,
  low: num,
  close: num,
  prevClose: optNum,
  volume: num,
  totalTradedValue: optNum,
  ch52WeekHigh: optNum,
  ch52WeekLow: optNum,
  mktType: z.string().optional(),
  deliveryQty: optNum,
  date: z.string(),
});

export const RawStockHistory = z.object({
  symbol: z.string(),
  from_date: z.string().optional(),
  to_date: z.string().optional(),
  trading_days: z.number().optional(),
  source: z.string().optional(),
  data: z.array(RawStockBar).default([]),
  chunk_months: z.number().optional(),
  next_end_date: z.string().nullable().optional(),
});

export const RawIndexBar = z.object({
  indexName: z.string(),
  open: optNum,
  high: optNum,
  low: optNum,
  close: num,
  pointsChange: optNum,
  pctChange: optNum,
  volume: optNum,
  turnoverCr: optNum,
  pe: optNum,
  pb: optNum,
  divYield: optNum,
  date: z.string(),
});

export const RawIndexHistory = z.object({
  index: z.string().optional(),
  from_date: z.string().optional(),
  to_date: z.string().optional(),
  data: z.array(RawIndexBar).default([]),
  next_end_date: z.string().nullable().optional(),
});

export const RawIndexSnapshot = z.object({
  date: z.string(),
  requested_date: z.string().optional(),
  total_indices: z.number().optional(),
  count: z.number().optional(),
  indices: z.array(RawIndexBar.partial({ date: true })).default([]),
});

export const RawCorporateActions = z.object({
  symbol: z.string(),
  from: z.string().optional(),
  to: z.string().optional(),
  count: z.number().optional(),
  warning: z.string().optional(),
  actions: z
    .array(
      z.object({
        exDate: z.string(),
        actionType: z.string(),
        purpose: z.string(),
        adjustmentFactor: z.number(),
      }),
    )
    .default([]),
});

export const RawBreadth = z.object({
  date: z.string(),
  total_stocks: z.number(),
  advances: z.number(),
  declines: z.number(),
  unchanged: z.number(),
  ad_ratio: optNum,
  total_volume: optNum,
});

export const RawCacheStatus = z.object({
  total_records: z.number(),
  total_symbols: z.number(),
  total_dates: z.number(),
  cache_from: z.string(),
  cache_to: z.string(),
  retention_years: z.number().optional(),
});

// ---- live (cm-market) server ----

export const RawLiveStock = z.object({
  type: z.string().optional(),
  symbol: z.string(),
  series: z.string().nullable().optional(),
  openPrice: optNum,
  highPrice: optNum,
  lowPrice: optNum,
  preClosePrice: optNum,
  /** Null for some listed rows (seen 8 Dec 2026, 05:37 IST): no traded price to report. */
  lastTradedPrice: optNum,
  indicativeClosePrice: optNum,
  change: optNum,
  perChange: optNum,
  volume: optNum,
  value: optNum,
  fiftyTwoWeekHigh: optNum,
  fiftyTwoWeekLow: optNum,
  perChange30d: optNum,
  latestTimestamp: z.string().nullable().optional(),
});

export const RawLiveStockQuote = z.object({ updatedAt: z.string(), stock: RawLiveStock });
export const RawLiveEquityList = z.object({
  segment: z.string().optional(),
  updatedAt: z.string(),
  returned: z.number().optional(),
  stocks: z.array(RawLiveStock).default([]),
});

export const RawLiveIndex = z.object({
  indexName: z.string(),
  last: num,
  previousClose: optNum,
  change: optNum,
  percChange: optNum,
  open: optNum,
  high: optNum,
  low: optNum,
  timeVal: z.string().optional(),
});
export const RawLiveIndices = z.object({
  nseTimestamp: z.string().optional(),
  updatedAt: z.string(),
  warning: z.string().optional(),
  indices: z.record(z.string(), z.array(RawLiveIndex)),
});

export const RawAllStocksStatus = z.object({
  available: z.boolean(),
  lastCrawled: z.string().nullable().optional(),
  crawlIntervalMinutes: z.number().optional(),
  segmentCounts: z.record(z.string(), z.number()).optional(),
});
