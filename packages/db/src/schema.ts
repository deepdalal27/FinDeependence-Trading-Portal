/**
 * Persistent storage. Market data is stored UNADJUSTED exactly as published, with provenance columns
 * on every row. Adjusted series are derived on read from corporate_actions.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const provenance = {
  source: text("source").notNull(),
  tool: text("tool").notNull(),
  retrievedAt: timestamp("retrieved_at", { withTimezone: true, mode: "string" }).notNull(),
  exchangeTs: timestamp("exchange_ts", { withTimezone: true, mode: "string" }),
  runId: uuid("run_id"),
};

export const instruments = pgTable(
  "instruments",
  {
    exchange: text("exchange").notNull(),
    symbol: text("symbol").notNull(),
    series: text("series"),
    name: text("name"),
    isin: text("isin"),
    sector: text("sector"),
    industry: text("industry"),
    marketCapCr: doublePrecision("market_cap_cr"),
    marketCapCategory: text("market_cap_category").notNull().default("UNKNOWN"),
    stockscansKey: text("stockscans_key"),
    isActive: boolean("is_active").notNull().default(true),
    firstSeen: timestamp("first_seen", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    lastSeen: timestamp("last_seen", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    ...provenance,
  },
  (t) => [primaryKey({ columns: [t.exchange, t.symbol] })],
);

export const dailyBars = pgTable(
  "daily_bars",
  {
    symbol: text("symbol").notNull(),
    series: text("series").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    open: doublePrecision("open").notNull(),
    high: doublePrecision("high").notNull(),
    low: doublePrecision("low").notNull(),
    close: doublePrecision("close").notNull(),
    prevClose: doublePrecision("prev_close"),
    last: doublePrecision("last"),
    volume: bigint("volume", { mode: "number" }).notNull(),
    tradedValue: doublePrecision("traded_value"),
    vwap: doublePrecision("vwap"),
    deliveryQty: bigint("delivery_qty", { mode: "number" }),
    ...provenance,
  },
  (t) => [primaryKey({ columns: [t.symbol, t.series, t.date] }), index("daily_bars_date_idx").on(t.date)],
);

export const indexBars = pgTable(
  "index_bars",
  {
    indexName: text("index_name").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    open: doublePrecision("open"),
    high: doublePrecision("high"),
    low: doublePrecision("low"),
    close: doublePrecision("close").notNull(),
    volume: doublePrecision("volume"),
    turnoverCr: doublePrecision("turnover_cr"),
    pe: doublePrecision("pe"),
    pb: doublePrecision("pb"),
    divYield: doublePrecision("div_yield"),
    ...provenance,
  },
  (t) => [primaryKey({ columns: [t.indexName, t.date] })],
);

export const corporateActions = pgTable(
  "corporate_actions",
  {
    symbol: text("symbol").notNull(),
    exDate: date("ex_date", { mode: "string" }).notNull(),
    actionType: text("action_type").notNull(),
    purpose: text("purpose").notNull(),
    adjustmentFactor: doublePrecision("adjustment_factor").notNull(),
    ...provenance,
  },
  (t) => [primaryKey({ columns: [t.symbol, t.exDate, t.purpose] })],
);

export const marketBreadth = pgTable("market_breadth", {
  date: date("date", { mode: "string" }).primaryKey(),
  totalStocks: bigint("total_stocks", { mode: "number" }).notNull(),
  advances: bigint("advances", { mode: "number" }).notNull(),
  declines: bigint("declines", { mode: "number" }).notNull(),
  unchanged: bigint("unchanged", { mode: "number" }).notNull(),
  adRatio: doublePrecision("ad_ratio"),
  totalVolume: doublePrecision("total_volume"),
  ...provenance,
});

/** Latest delayed snapshot per symbol (overwritten each poll). */
export const liveQuotes = pgTable("live_quotes", {
  symbol: text("symbol").primaryKey(),
  series: text("series"),
  last: doublePrecision("last").notNull(),
  open: doublePrecision("open"),
  high: doublePrecision("high"),
  low: doublePrecision("low"),
  prevClose: doublePrecision("prev_close"),
  change: doublePrecision("change"),
  pctChange: doublePrecision("pct_change"),
  volume: doublePrecision("volume"),
  valueCr: doublePrecision("value_cr"),
  high52w: doublePrecision("high_52w"),
  low52w: doublePrecision("low_52w"),
  ...provenance,
});

export const liveIndexValues = pgTable("live_index_values", {
  indexName: text("index_name").primaryKey(),
  group: text("group_name"),
  last: doublePrecision("last").notNull(),
  previousClose: doublePrecision("previous_close"),
  change: doublePrecision("change"),
  pctChange: doublePrecision("pct_change"),
  open: doublePrecision("open"),
  high: doublePrecision("high"),
  low: doublePrecision("low"),
  ...provenance,
});

/** Watermarks for incremental ingestion: the last date fully ingested per dataset+key. */
export const ingestionWatermarks = pgTable(
  "ingestion_watermarks",
  {
    dataset: text("dataset").notNull(),
    key: text("key").notNull(),
    earliestDate: date("earliest_date", { mode: "string" }),
    latestDate: date("latest_date", { mode: "string" }),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.dataset, t.key] })],
);

/** Lineage: one row per ingestion job, referenced by run_id on every row it wrote. */
export const ingestionRuns = pgTable("ingestion_runs", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  kind: text("kind").notNull(),
  status: text("status").notNull(), // RUNNING | SUCCEEDED | PARTIAL | FAILED
  params: jsonb("params").notNull().default({}),
  stats: jsonb("stats").notNull().default({}),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true, mode: "string" }),
});

export const dataQualityIssues = pgTable(
  "data_quality_issues",
  {
    id: serial("id").primaryKey(),
    runId: uuid("run_id"),
    entity: text("entity").notNull(),
    key: text("key").notNull(),
    date: date("date", { mode: "string" }),
    code: text("code").notNull(),
    severity: text("severity").notNull(),
    message: text("message").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("dq_issue_uniq").on(t.entity, t.key, t.code, sql`coalesce(${t.date}, '1900-01-01')`)],
);

/** Fundamentals as retrieved (normalised JSON), versioned by retrieval time. */
export const fundamentalSnapshots = pgTable(
  "fundamental_snapshots",
  {
    id: serial("id").primaryKey(),
    symbol: text("symbol").notNull(),
    kind: text("kind").notNull(), // ANNUAL_FINANCIALS | QUARTERLY_FINANCIALS | RATIOS | SHAREHOLDING | VALUATION
    basis: text("basis").notNull(), // CONSOLIDATED | STANDALONE | AS_REPORTED_SUMMARY
    payload: jsonb("payload").notNull(),
    ...provenance,
  },
  (t) => [index("fund_snap_symbol_kind_idx").on(t.symbol, t.kind, t.retrievedAt)],
);
