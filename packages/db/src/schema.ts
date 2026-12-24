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
  integer,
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

/**
 * Classification history: one row per stock each time its classification changes (name, series, NSE sector,
 * size category from index membership, memberships, listing status). `valid_from` is the IST date of the download
 * that first showed it, so analysis of a past date uses the row current then. History starts with the first
 * download: earlier dates have no point-in-time classification.
 */
export const instrumentClassifications = pgTable(
  "instrument_classifications",
  {
    symbol: text("symbol").notNull(),
    validFrom: date("valid_from", { mode: "string" }).notNull(),
    listed: boolean("listed").notNull(),
    name: text("name"),
    isin: text("isin"),
    series: text("series"),
    listingDate: date("listing_date", { mode: "string" }),
    faceValue: doublePrecision("face_value"),
    sector: text("sector"),
    marketCapCategory: text("market_cap_category").notNull(),
    indices: jsonb("indices").$type<string[]>().notNull().default([]),
    ...provenance,
  },
  (t) => [primaryKey({ columns: [t.symbol, t.validFrom] })],
);

/** Breadth computed from the stored stock universe (split- and bonus-adjusted closes), one row per session. */
export const universeBreadth = pgTable("universe_breadth", {
  date: date("date", { mode: "string" }).primaryKey(),
  traded: integer("traded").notNull(),
  advances: integer("advances").notNull(),
  declines: integer("declines").notNull(),
  unchanged: integer("unchanged").notNull(),
  with50: integer("with50").notNull(),
  above50: integer("above50").notNull(),
  with200: integer("with200").notNull(),
  above200: integer("above200").notNull(),
  with252: integer("with252").notNull(),
  newHighs: integer("new_highs").notNull(),
  newLows: integer("new_lows").notNull(),
  computedAt: timestamp("computed_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  runId: uuid("run_id"),
});

/** Market regime per session: key fields as columns, the full explained report as JSON. */
export const marketRegime = pgTable("market_regime", {
  date: date("date", { mode: "string" }).primaryKey(),
  benchmark: text("benchmark").notNull(),
  label: text("label").notNull(),
  score: doublePrecision("score"),
  trendScore: doublePrecision("trend_score"),
  breadthScore: doublePrecision("breadth_score"),
  volatilityState: text("volatility_state"),
  leadership: text("leadership"),
  sessionsInRegime: integer("sessions_in_regime").notNull(),
  since: date("since", { mode: "string" }),
  report: jsonb("report").notNull(),
  computedAt: timestamp("computed_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  runId: uuid("run_id"),
});

/**
 * Sector strength per session. Schemes: SECTOR_INDEX and THEMATIC_INDEX rank NSE's indices against Nifty 50;
 * SECTOR_EQUAL_WEIGHT ranks an equal-weight composite of the stocks NSE puts in each sector, computed here from
 * stored closes, against the same composite of every classified stock (computed, not official).
 */
export const sectorStrength = pgTable(
  "sector_strength",
  {
    date: date("date", { mode: "string" }).notNull(),
    scheme: text("scheme").notNull(),
    name: text("name").notNull(),
    rank: integer("rank"),
    score: doublePrecision("score"),
    quadrant: text("quadrant"),
    rsTrend: doublePrecision("rs_trend"),
    rsMomentum: doublePrecision("rs_momentum"),
    relative3m: doublePrecision("relative_3m"),
    members: integer("members"),
    above50Pct: doublePrecision("above50_pct"),
    above200Pct: doublePrecision("above200_pct"),
    detail: jsonb("detail").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    runId: uuid("run_id"),
  },
  (t) => [primaryKey({ columns: [t.date, t.scheme, t.name] })],
);

/**
 * The latest composite score of each stock (one row per symbol, replaced by every analytics run): headline numbers
 * as columns for screening, the full explained score as JSON. `date` is the market session scored; a stock whose
 * own last close is older shows that in `bar_date` and is never scored as current.
 */
export const stockScores = pgTable(
  "stock_scores",
  {
    symbol: text("symbol").primaryKey(),
    date: date("date", { mode: "string" }).notNull(),
    barDate: date("bar_date", { mode: "string" }),
    close: doublePrecision("close"),
    sector: text("sector"),
    marketCapCategory: text("market_cap_category"),
    swing: doublePrecision("swing"),
    swingStatus: text("swing_status").notNull(),
    positional: doublePrecision("positional"),
    positionalStatus: text("positional_status").notNull(),
    investment: doublePrecision("investment"),
    investmentStatus: text("investment_status").notNull(),
    technical: doublePrecision("technical"),
    momentum: doublePrecision("momentum"),
    fundamental: doublePrecision("fundamental"),
    risk: doublePrecision("risk"),
    riskLevel: text("risk_level"),
    failedFilters: jsonb("failed_filters").$type<string[]>().notNull().default([]),
    detail: jsonb("detail").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    runId: uuid("run_id"),
  },
  (t) => [index("stock_scores_date_idx").on(t.date)],
);

/**
 * The current signal of each stock per horizon (replaced by every analytics run). Plan levels are columns for
 * screening; the full signal with its explanation is JSON. Prices are adjusted for splits and bonuses, as the
 * analysis that produced them.
 */
export const signals = pgTable(
  "signals",
  {
    symbol: text("symbol").notNull(),
    horizon: text("horizon").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    barDate: date("bar_date", { mode: "string" }),
    recommendation: text("recommendation").notNull(),
    composite: doublePrecision("composite"),
    confidence: doublePrecision("confidence"),
    /** PULLBACK or BREAKOUT for a buy; HOLDING for a hold or reduce (stop and levels for holders, no entry). */
    entryType: text("entry_type"),
    /** Entry and zone: buys only (null for HOLDING). */
    entry: doublePrecision("entry"),
    entryLow: doublePrecision("entry_low"),
    entryHigh: doublePrecision("entry_high"),
    stop: doublePrecision("stop"),
    target1: doublePrecision("target1"),
    target2: doublePrecision("target2"),
    /** Reward to each target ÷ risk to the stop, from the entry (HOLDING: from the last close). */
    rewardRisk1: doublePrecision("reward_risk1"),
    rewardRisk2: doublePrecision("reward_risk2"),
    regime: text("regime"),
    /** The session the current recommendation was first given (it has held since). */
    since: date("since", { mode: "string" }).notNull(),
    detail: jsonb("detail").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    runId: uuid("run_id"),
  },
  (t) => [primaryKey({ columns: [t.symbol, t.horizon] }), index("signals_recommendation_idx").on(t.horizon, t.recommendation)],
);

/**
 * Every change of recommendation, kept for good (an audit trail): one row when a stock's call for a horizon differs
 * from the one before (a first call is logged unless it is INSUFFICIENT_DATA). Compact on purpose: the change in
 * words, the headline numbers and the plan, not the whole explanation.
 */
export const signalLog = pgTable(
  "signal_log",
  {
    id: serial("id").primaryKey(),
    symbol: text("symbol").notNull(),
    horizon: text("horizon").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    recommendation: text("recommendation").notNull(),
    previous: text("previous"),
    composite: doublePrecision("composite"),
    previousComposite: doublePrecision("previous_composite"),
    confidence: doublePrecision("confidence"),
    reference: doublePrecision("reference"),
    entryLow: doublePrecision("entry_low"),
    entryHigh: doublePrecision("entry_high"),
    stop: doublePrecision("stop"),
    target1: doublePrecision("target1"),
    target2: doublePrecision("target2"),
    /** PULLBACK or BREAKOUT for a call with an entry plan (logged from 8 Dec 2026; earlier rows have none). */
    entryType: text("entry_type"),
    change: text("change").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    runId: uuid("run_id"),
  },
  (t) => [index("signal_log_symbol_idx").on(t.symbol, t.horizon, t.date), index("signal_log_date_idx").on(t.date)],
);

/**
 * Forward (paper) performance: what each new buy in the signal log went on to do, played with the backtest's fill
 * rules over the sessions after it (Phase 6). Recomputed on every run until final; the out-of-sample record of the
 * model.
 */
export const signalOutcomes = pgTable(
  "signal_outcomes",
  {
    /** The session's final log entry for the stock and horizon (the job can log more than one a session). */
    signalLogId: integer("signal_log_id").primaryKey(),
    symbol: text("symbol").notNull(),
    horizon: text("horizon").notNull(),
    signalDate: date("signal_date", { mode: "string" }).notNull(),
    recommendation: text("recommendation").notNull(),
    confidence: doublePrecision("confidence"),
    entryType: text("entry_type").notNull(),
    /** PENDING (order still open), NO_ENTRY, SKIPPED (a trade in the stock was still live), OPEN or CLOSED. */
    status: text("status").notNull(),
    /** Why there was no entry, or why it was skipped. */
    reason: text("reason"),
    /** No later session can change it. */
    final: boolean("final").notNull(),
    entryDate: date("entry_date", { mode: "string" }),
    entryPrice: doublePrecision("entry_price"),
    exitDate: date("exit_date", { mode: "string" }),
    exitReason: text("exit_reason"),
    sessions: integer("sessions"),
    grossReturnPct: doublePrecision("gross_return_pct"),
    netReturnPct: doublePrecision("net_return_pct"),
    rMultiple: doublePrecision("r_multiple"),
    target1BeforeStop: boolean("target1_before_stop"),
    mfePct: doublePrecision("mfe_pct"),
    maePct: doublePrecision("mae_pct"),
    benchmarkReturnPct: doublePrecision("benchmark_return_pct"),
    /** The last session of the order or trade (null while it is live): a new buy in the stock before then is skipped. */
    liveUntil: date("live_until", { mode: "string" }),
    /** The latest session this outcome has seen. */
    asOf: date("as_of", { mode: "string" }),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    runId: uuid("run_id"),
  },
  (t) => [index("signal_outcomes_horizon_idx").on(t.horizon, t.status), index("signal_outcomes_symbol_idx").on(t.symbol, t.horizon, t.signalDate)],
);

/**
 * One backtest of the signal rules over stored history (Phase 6): its settings and summary statistics. The trades
 * themselves are written to a file next to the run (a GitHub Actions artifact), not kept here.
 */
export const backtestRuns = pgTable("backtest_runs", {
  id: serial("id").primaryKey(),
  horizon: text("horizon").notNull(),
  fromDate: date("from_date", { mode: "string" }).notNull(),
  toDate: date("to_date", { mode: "string" }).notNull(),
  /** Code version (commit) the rules came from. */
  code: text("code"),
  params: jsonb("params").notNull(),
  summary: jsonb("summary").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  runId: uuid("run_id"),
});

// ---------------------------------------------------------------- the user's own data (Phase 8)
//
// Written by the web app. Its database role (fd_web) can read every table but write only these; migration
// 0006 grants that when the role exists. The portal places no orders: trades are entered by hand.

/**
 * The user's trades, a manual ledger. Quantity and price as traded; the portfolio adjusts them for later splits and
 * bonuses on read, as it does the price history.
 */
export const portfolioTrades = pgTable(
  "portfolio_trades",
  {
    id: serial("id").primaryKey(),
    symbol: text("symbol").notNull(),
    /** BUY or SELL. */
    side: text("side").notNull(),
    tradeDate: date("trade_date", { mode: "string" }).notNull(),
    quantity: doublePrecision("quantity").notNull(),
    price: doublePrecision("price").notNull(),
    /** Brokerage, taxes and fees paid on the trade, ₹; 0 when not entered. */
    charges: doublePrecision("charges").notNull().default(0),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [index("portfolio_trades_symbol_idx").on(t.symbol, t.tradeDate)],
);

/** The stop and target the user keeps for a holding, in the prices of `basis_date` (adjusted for later splits on read). */
export const holdingPlans = pgTable("holding_plans", {
  symbol: text("symbol").primaryKey(),
  stop: doublePrecision("stop"),
  target: doublePrecision("target"),
  basisDate: date("basis_date", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const watchlists = pgTable(
  "watchlists",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("watchlists_name_idx").on(t.name)],
);

/** A stock on a watchlist, with optional price-alert levels in the prices of `basis_date`. */
export const watchlistItems = pgTable(
  "watchlist_items",
  {
    watchlistId: integer("watchlist_id")
      .notNull()
      .references(() => watchlists.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    alertAbove: doublePrecision("alert_above"),
    alertBelow: doublePrecision("alert_below"),
    basisDate: date("basis_date", { mode: "string" }),
    addedAt: timestamp("added_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.watchlistId, t.symbol] }), index("watchlist_items_symbol_idx").on(t.symbol)],
);

/** Settings the user changes in the app, one JSON value per key (for example "risk"). */
export const userSettings = pgTable("user_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

// ---------------------------------------------------------------- alerts (Phase 8b)
//
// Written by the alerts step of the daily load (apps/ingest, `pnpm ingest alerts`). The web app's role may only
// mark alerts read (migration 0007 grants UPDATE of read_at when the role exists).

/**
 * One alert: a rule that fired at a session's close (a stop or level reached, a change of call or regime, a
 * breakout, unusual volume). `key` is the rule and the session, so a repeated run adds nothing.
 */
export const alertEvents = pgTable(
  "alert_events",
  {
    id: serial("id").primaryKey(),
    key: text("key").notNull(),
    session: date("session", { mode: "string" }).notNull(),
    /** STOP, TARGET, ABOVE, BELOW, CALL, REGIME, BREAKOUT, BREAKDOWN or VOLUME. */
    kind: text("kind").notNull(),
    /** Null for the market regime. */
    symbol: text("symbol"),
    /** HOLDING, WATCHLIST or MARKET. */
    source: text("source").notNull(),
    /** 2: act on it; 1: worth a look; 0: for information. */
    severity: integer("severity").notNull(),
    title: text("title").notNull(),
    message: text("message").notNull(),
    detail: jsonb("detail").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    /** When the user marked it read in the app. */
    readAt: timestamp("read_at", { withTimezone: true, mode: "string" }),
    /** When it went out in a Telegram message (null: not sent, or Telegram is not set up). */
    notifiedAt: timestamp("notified_at", { withTimezone: true, mode: "string" }),
    runId: uuid("run_id"),
  },
  (t) => [uniqueIndex("alert_events_key_idx").on(t.key), index("alert_events_session_idx").on(t.session)],
);

/** Whether each level rule (a stop, a target, a watchlist level) held at its last check, so it alerts once per crossing. */
export const alertState = pgTable("alert_state", {
  /** The rule: for example STOP:INFY or ABOVE:3:TCS (list 3). */
  key: text("key").primaryKey(),
  active: boolean("active").notNull(),
  level: doublePrecision("level"),
  session: date("session", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

// ------------------------------------------------------------------ company filings (fundamentals source)

/**
 * Results filings NSE lists for each company (old results format and SEBI's integrated filing), with what became
 * of each: PENDING until read, PARSED, FAILED (with the reason) or SKIPPED (not needed). One row per XBRL file.
 */
export const filings = pgTable(
  "filings",
  {
    id: serial("id").primaryKey(),
    symbol: text("symbol").notNull(),
    /** RESULTS (to December 2024) or INTEGRATED (from March 2025). */
    format: text("format").notNull(),
    basis: text("basis").notNull(),
    periodStart: date("period_start", { mode: "string" }),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    audited: boolean("audited"),
    revision: boolean("revision").notNull().default(false),
    /** When the exchange broadcast it (or, failing that, when it was filed). */
    filedAt: timestamp("filed_at", { withTimezone: true, mode: "string" }),
    xbrlUrl: text("xbrl_url").notNull(),
    status: text("status").notNull(),
    error: text("error"),
    layout: text("layout"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true, mode: "string" }),
    runId: uuid("run_id"),
  },
  (t) => [uniqueIndex("filings_url_idx").on(t.xbrlUrl), index("filings_symbol_idx").on(t.symbol, t.periodEnd), index("filings_status_idx").on(t.status)],
);

/**
 * Statement lines read from the filings, ₹ crore (EPS in ₹, as filed: not restated for later bonus issues or
 * splits). kind: Q (a quarter), H1, 9M (year to date) or FY. A revised filing replaces the values; filed_at stays
 * the first time the period was public.
 */
export const financialPeriods = pgTable(
  "financial_periods",
  {
    symbol: text("symbol").notNull(),
    basis: text("basis").notNull(),
    kind: text("kind").notNull(),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    layout: text("layout").notNull(),
    fiscalYearEnd: date("fiscal_year_end", { mode: "string" }),
    filedAt: timestamp("filed_at", { withTimezone: true, mode: "string" }),
    xbrlUrl: text("xbrl_url").notNull(),
    /** Statement lines (only those filed). */
    values: jsonb("values").notNull(),
    /** Share count, face value, profit to owners, lender ratios, audit status, issues found. */
    extra: jsonb("extra").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    runId: uuid("run_id"),
  },
  (t) => [primaryKey({ columns: [t.symbol, t.basis, t.kind, t.periodEnd] })],
);

/** Shareholding pattern per quarter: promoter and public holding from NSE's listing (FII and DII when read). */
export const shareholdingQuarters = pgTable(
  "shareholding_quarters",
  {
    symbol: text("symbol").notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    filedAt: timestamp("filed_at", { withTimezone: true, mode: "string" }),
    promoterPct: doublePrecision("promoter_pct"),
    publicPct: doublePrecision("public_pct"),
    fiiPct: doublePrecision("fii_pct"),
    diiPct: doublePrecision("dii_pct"),
    governmentPct: doublePrecision("government_pct"),
    shareholders: doublePrecision("shareholders"),
    totalShares: doublePrecision("total_shares"),
    xbrlUrl: text("xbrl_url"),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    runId: uuid("run_id"),
  },
  (t) => [primaryKey({ columns: [t.symbol, t.periodEnd] })],
);

/** Promoter pledges as NSE publishes them (latest disclosure per company), kept per shareholding date. */
export const pledgeSnapshots = pgTable(
  "pledge_snapshots",
  {
    symbol: text("symbol").notNull(),
    asOf: date("as_of", { mode: "string" }).notNull(),
    promoterPledgedPct: doublePrecision("promoter_pledged_pct"),
    promoterPct: doublePrecision("promoter_pct"),
    allPledgedPct: doublePrecision("all_pledged_pct"),
    totalShares: doublePrecision("total_shares"),
    filedAt: timestamp("filed_at", { withTimezone: true, mode: "string" }),
    retrievedAt: timestamp("retrieved_at", { withTimezone: true, mode: "string" }).notNull(),
    runId: uuid("run_id"),
  },
  (t) => [primaryKey({ columns: [t.symbol, t.asOf] })],
);

/** Which companies' filing history has been listed and read (the backfill's progress). */
export const filingBackfill = pgTable("filing_backfill", {
  symbol: text("symbol").primaryKey(),
  listedAt: timestamp("listed_at", { withTimezone: true, mode: "string" }),
  filings: integer("filings"),
  doneAt: timestamp("done_at", { withTimezone: true, mode: "string" }),
  error: text("error"),
});

/**
 * Each company's fundamentals bundle (statements, shareholding, snapshot) assembled from the tables above, with
 * month-end closes for its P/E history: gzip-compressed JSON in base64, so the daily analytics read stays small.
 * Re-assembled when its filings, pledges or share-scaling actions change, and at least once a month.
 */
export const fundamentalBundles = pgTable("fundamental_bundles", {
  symbol: text("symbol").primaryKey(),
  assembledAt: timestamp("assembled_at", { withTimezone: true, mode: "string" }).notNull(),
  fingerprint: text("fingerprint").notNull(),
  basis: text("basis"),
  layout: text("layout"),
  latestPeriod: date("latest_period", { mode: "string" }),
  payload: text("payload").notNull(),
  bytes: integer("bytes").notNull(),
  runId: uuid("run_id"),
  /** Where the bundle came from: STOCKSCANS_MCP (the sync on the owner's computer), DALALOS_API, UPSTOX_API, or NSE_FILINGS (stored filings, no longer collected). */
  source: text("source").notNull().default("NSE_FILINGS"),
});

/**
 * The last time each company was read from a fundamentals source, and what came of it, so a night's job reads the
 * companies that are due and does not ask again for one the source has nothing for. Outcomes: stored, kept (the
 * stored bundle is as recent), no_isin, no_data, failed.
 */
export const fundamentalReads = pgTable(
  "fundamental_reads",
  {
    source: text("source").notNull(),
    symbol: text("symbol").notNull(),
    attemptedAt: timestamp("attempted_at", { withTimezone: true, mode: "string" }).notNull(),
    outcome: text("outcome").notNull(),
    /** The reader's version: a new version reads every company again. */
    readerVersion: integer("reader_version").notNull(),
    runId: uuid("run_id"),
  },
  (t) => [primaryKey({ columns: [t.source, t.symbol] })],
);

// ---------------------------------------------------------------- connected accounts (StockScans)
//
// The web app keeps the user's StockScans sign-in here: the OAuth client it registered and the tokens, each sealed
// with AES-256-GCM under a key derived from the web app's SESSION_SECRET (docs/WEB.md, "StockScans"). Migration
// 0009 lets the web app's role read and write this table.

/** One row per connected service ("stockscans"). */
export const oauthConnections = pgTable("oauth_connections", {
  provider: text("provider").primaryKey(),
  /** The address the service sends the user back to; the client below is registered for it. */
  redirectUri: text("redirect_uri").notNull(),
  /** The registered OAuth client (id, secret, authentication method), sealed. */
  client: text("client").notNull(),
  /** Access and refresh tokens, sealed; null when not connected. */
  tokens: text("tokens"),
  scope: text("scope"),
  /** When the access token runs out (it is refreshed before then). */
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }),
  connectedAt: timestamp("connected_at", { withTimezone: true, mode: "string" }),
  refreshedAt: timestamp("refreshed_at", { withTimezone: true, mode: "string" }),
  /** Why the connection stopped working (the service refused the tokens): shown in Settings until reconnected. */
  problem: text("problem"),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

// ---------------------------------------------------------------- invited members
//
// The portal is invite-only. The owner signs in with PORTAL_PASSWORD (no row here); the people the owner invites get
// a row in `members` once they open their invite link and choose a password. Members read the research pages only:
// portfolio, watchlists, alerts, settings and the StockScans connection stay the owner's. The web app's role reads
// and writes both tables (migration 0011); rows are never deleted, so a removed member stays on record as disabled.

/** One invited person with an account. `email` is stored lower-case. */
export const members = pgTable("members", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** scrypt, with its parameters and salt: "scrypt$N$r$p$salt$hash" (apps/web/src/lib/passwords.ts). */
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  /** Sessions started before this are refused: set when the password changes or the owner signs the member out. */
  sessionsFrom: timestamp("sessions_from", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true, mode: "string" }),
  /** Set when the owner removes access; the member can no longer sign in. */
  disabledAt: timestamp("disabled_at", { withTimezone: true, mode: "string" }),
});

/** An invite link. Only the SHA-256 of its secret is kept, so the link itself is shown once, when it is made. */
export const memberInvites = pgTable("member_invites", {
  id: serial("id").primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true, mode: "string" }),
  revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "string" }),
  memberId: integer("member_id").references(() => members.id),
});

// ---------------------------------------------------------------- open data: macro readings and news headlines
//
// Both come from sources whose terms allow reuse with attribution (packages/data/src/open). The web app's role only
// reads them (migration 0012).

/** One reading of a macro series on a day: rupees per dollar, Brent, US yields, India's repo rate and inflation. */
export const macroPoints = pgTable(
  "macro_points",
  {
    series: text("series").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    value: doublePrecision("value").notNull(),
    ...provenance,
  },
  (t) => [primaryKey({ columns: [t.series, t.date] })],
);

/** A news headline with its link. Only articles that name a listed company or are about the economy are kept. */
export const newsItems = pgTable(
  "news_items",
  {
    id: serial("id").primaryKey(),
    url: text("url").notNull().unique(),
    domain: text("domain").notNull(),
    outlet: text("outlet").notNull(),
    title: text("title").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "string" }).notNull(),
    /** About the economy, policy or the market as a whole. */
    macro: boolean("macro").notNull().default(false),
    ...provenance,
  },
  (t) => [index("news_items_published_idx").on(t.publishedAt)],
);

/** A listed company a headline names, and the seriously adverse event it reports about that company, if any. */
export const newsMentions = pgTable(
  "news_mentions",
  {
    newsId: integer("news_id").notNull().references(() => newsItems.id),
    symbol: text("symbol").notNull(),
    adverse: text("adverse"),
  },
  (t) => [primaryKey({ columns: [t.newsId, t.symbol] }), index("news_mentions_symbol_idx").on(t.symbol)],
);
