/**
 * Every read the web app makes. Lean on purpose: the free database plan limits network transfer (5 GB a month), so
 * lists select headline columns only and never the explanation JSON, aggregation and ranking happen in SQL, and the
 * full explained rows are read for one stock at a time. Dates come back as text (YYYY-MM-DD) and instants as ISO
 * UTC strings, whatever the driver.
 */
import { sql, type SQL } from "drizzle-orm";
import type { CalibrationRow, CostSettings, CurveStats, Horizon, PortfolioOptions, RegimeReport, Recommendation, Signal, StockScore, TradeStats } from "@fd/quant";
import type { Db } from "./types";

async function rows<T>(db: Db, query: SQL): Promise<T[]> {
  const res = (await db.execute(query)) as unknown as { rows: T[] };
  return res.rows;
}

const list = (values: readonly string[]) => sql.join(values.map((v) => sql`${v}`), sql`, `);
const utc = (col: string) => sql.raw(`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`);
/** The company name from the latest classification row of `alias`.symbol. */
const nameJoin = (alias: string) =>
  sql.raw(`left join lateral (select ic.name from instrument_classifications ic where ic.symbol = ${alias}.symbol order by ic.valid_from desc limit 1) nm on true`);

// ---------- status ----------

export interface Status {
  /** The latest session analysed (the market regime's last date). */
  session: string | null;
  /** When the analytics job last finished (ISO UTC). */
  analyticsAt: string | null;
  /** When end-of-day prices were last loaded (ISO UTC). */
  barsAt: string | null;
  /** The database holds the made-up development data (apps/ingest/scripts/seed-dev.ts), not market data. */
  devData: boolean;
}

export async function getStatus(db: Db): Promise<Status> {
  const [r] = await rows<Status>(db, sql`
    select
      (select max(date)::text from market_regime) as "session",
      (select ${utc("max(finished_at)")} from ingestion_runs where kind = 'analytics' and status in ('SUCCEEDED', 'PARTIAL')) as "analyticsAt",
      (select ${utc("max(finished_at)")} from ingestion_runs where kind = 'stock_history' and status in ('SUCCEEDED', 'PARTIAL')) as "barsAt",
      exists (select 1 from index_bars where index_name = 'Nifty 50' and tool = 'dev-seed') as "devData"`);
  return r ?? { session: null, analyticsAt: null, barsAt: null, devData: false };
}

// ---------- market ----------

export interface RegimeNow {
  date: string;
  label: string;
  score: number | null;
  trendScore: number | null;
  breadthScore: number | null;
  volatilityState: string | null;
  leadership: string | null;
  sessionsInRegime: number;
  since: string | null;
  report: RegimeReport;
}

export async function getRegime(db: Db): Promise<RegimeNow | null> {
  const [r] = await rows<RegimeNow>(db, sql`
    select date::text as "date", label, score, trend_score as "trendScore", breadth_score as "breadthScore",
      volatility_state as "volatilityState", leadership, sessions_in_regime as "sessionsInRegime", since::text as "since", report
    from market_regime order by date desc limit 1`);
  return r ?? null;
}

export interface RegimePoint {
  date: string;
  label: string;
  score: number | null;
  /** Nifty 50's close that session (null when it is not stored). */
  close: number | null;
}

/** The regime label of every session in the last `days` calendar days, with Nifty 50's close, oldest first. */
export async function getRegimeHistory(db: Db, days = 366): Promise<RegimePoint[]> {
  return rows<RegimePoint>(db, sql`
    select mr.date::text as "date", mr.label, mr.score, ib.close from market_regime mr
    left join index_bars ib on ib.index_name = 'Nifty 50' and ib.date = mr.date
    where mr.date > (select max(date) from market_regime) - ${days}::int order by mr.date`);
}

export interface BreadthPoint {
  date: string;
  traded: number;
  advances: number;
  declines: number;
  unchanged: number;
  with50: number;
  above50: number;
  with200: number;
  above200: number;
  newHighs: number;
  newLows: number;
}

/** Breadth of the stored stocks, the last `sessions` sessions, oldest first. */
export async function getBreadth(db: Db, sessions = 130): Promise<BreadthPoint[]> {
  const r = await rows<BreadthPoint>(db, sql`
    select date::text as "date", traded, advances, declines, unchanged, with50, above50, with200, above200,
      new_highs as "newHighs", new_lows as "newLows"
    from universe_breadth order by date desc limit ${sessions}`);
  return r.reverse();
}

export interface ExchangeBreadth {
  date: string;
  advances: number;
  declines: number;
  unchanged: number;
  totalStocks: number;
}

/** NSE's own advance/decline count for its latest session. */
export async function getExchangeBreadth(db: Db): Promise<ExchangeBreadth | null> {
  const [r] = await rows<ExchangeBreadth>(db, sql`
    select date::text as "date", advances::int as "advances", declines::int as "declines", unchanged::int as "unchanged", total_stocks::int as "totalStocks"
    from market_breadth order by date desc limit 1`);
  return r ?? null;
}

export interface IndexSeries {
  name: string;
  points: Array<{ date: string; close: number }>;
}

/** The last `sessions` closes of each named index (end of day), in the order asked. */
export async function getIndexSeries(db: Db, names: readonly string[], sessions = 66): Promise<IndexSeries[]> {
  if (!names.length) return [];
  const r = await rows<{ name: string; date: string; close: number }>(db, sql`
    select index_name as "name", date::text as "date", close from (
      select index_name, date, close, row_number() over (partition by index_name order by date desc) as rn
      from index_bars
      where index_name in (${list(names)})
        and date >= (select max(date) from index_bars where index_name = 'Nifty 50') - ${Math.ceil(sessions * 1.6) + 10}::int
    ) x where rn <= ${sessions} order by index_name, date`);
  const by = new Map<string, IndexSeries["points"]>();
  for (const p of r) {
    const arr = by.get(p.name) ?? [];
    arr.push({ date: p.date, close: p.close });
    by.set(p.name, arr);
  }
  return names.filter((n) => by.has(n)).map((name) => ({ name, points: by.get(name)! }));
}

export interface SectorRow {
  date: string;
  scheme: string;
  name: string;
  rank: number | null;
  score: number | null;
  quadrant: string | null;
  rsTrend: number | null;
  rsMomentum: number | null;
  relative3m: number | null;
  members: number | null;
  above50Pct: number | null;
  above200Pct: number | null;
}

/** Sector and theme rankings of the latest session (every scheme), best first. */
export async function getSectors(db: Db): Promise<SectorRow[]> {
  return rows<SectorRow>(db, sql`
    select date::text as "date", scheme, name, rank, score, quadrant, rs_trend as "rsTrend", rs_momentum as "rsMomentum",
      relative_3m as "relative3m", members, above50_pct as "above50Pct", above200_pct as "above200Pct"
    from sector_strength where date = (select max(date) from sector_strength)
    order by scheme, rank nulls last, name`);
}

// ---------- signals ----------

export interface IdeaRow {
  symbol: string;
  name: string | null;
  horizon: Horizon;
  recommendation: Recommendation;
  composite: number | null;
  confidence: number | null;
  entryType: string | null;
  entry: number | null;
  entryLow: number | null;
  entryHigh: number | null;
  stop: number | null;
  target1: number | null;
  target2: number | null;
  rewardRisk1: number | null;
  rewardRisk2: number | null;
  since: string;
  date: string;
  close: number | null;
  sector: string | null;
  capCategory: string | null;
  riskLevel: string | null;
}

export const BUY_CALLS: Recommendation[] = ["STRONG_BUY", "BUY"];
export const EXIT_CALLS: Recommendation[] = ["SELL", "REDUCE"];

/**
 * Current calls of the given kinds, ordered as the backtest's portfolio takes same-day entries: by the model's
 * confidence, then by composite score.
 */
export async function getIdeas(
  db: Db,
  opts: { horizons: readonly Horizon[]; recommendations: readonly Recommendation[]; limit?: number },
): Promise<IdeaRow[]> {
  if (!opts.horizons.length || !opts.recommendations.length) return [];
  return rows<IdeaRow>(db, sql`
    select s.symbol, nm.name, s.horizon, s.recommendation, s.composite, s.confidence, s.entry_type as "entryType", s.entry,
      s.entry_low as "entryLow", s.entry_high as "entryHigh", s.stop, s.target1, s.target2,
      s.reward_risk1 as "rewardRisk1", s.reward_risk2 as "rewardRisk2", s.since::text as "since", s.date::text as "date",
      sc.close, sc.sector, sc.market_cap_category as "capCategory", sc.risk_level as "riskLevel"
    from signals s
    left join stock_scores sc on sc.symbol = s.symbol
    ${nameJoin("s")}
    where s.horizon in (${list(opts.horizons)}) and s.recommendation in (${list(opts.recommendations)})
    order by case s.recommendation when 'STRONG_BUY' then 0 when 'SELL' then 0 when 'BUY' then 1 when 'REDUCE' then 1 else 2 end,
      s.confidence desc nulls last, s.composite desc nulls last, s.symbol
    limit ${opts.limit ?? 2000}`);
}

export interface CallCount {
  horizon: Horizon;
  recommendation: Recommendation;
  n: number;
}

export async function getCallCounts(db: Db): Promise<CallCount[]> {
  return rows<CallCount>(db, sql`select horizon, recommendation, count(*)::int as n from signals group by 1, 2`);
}

export interface SignalChange {
  id: number;
  symbol: string;
  name: string | null;
  horizon: Horizon;
  date: string;
  recommendation: Recommendation;
  previous: Recommendation | null;
  composite: number | null;
  previousComposite: number | null;
  confidence: number | null;
  reference: number | null;
  change: string;
  entryType: string | null;
}

/**
 * Changes of recommendation on the latest session (first calls left out): new buys first, then new sells and
 * reduces, then the rest.
 */
export async function getSignalChanges(db: Db, limit = 40): Promise<{ date: string | null; total: number; changes: SignalChange[] }> {
  const [d] = await rows<{ date: string | null; total: number }>(db, sql`
    select r.d::text as "date", (select count(*)::int from signal_log l where l.date = r.d and l.previous is not null and l.horizon <> 'INVESTMENT') as "total"
    from (select max(date) as d from market_regime) r`);
  if (!d?.date) return { date: null, total: 0, changes: [] };
  const changes = await rows<SignalChange>(db, sql`
    select l.id, l.symbol, nm.name, l.horizon, l.date::text as "date", l.recommendation, l.previous, l.composite,
      l.previous_composite as "previousComposite", l.confidence, l.reference, l.change, l.entry_type as "entryType"
    from signal_log l
    ${nameJoin("l")}
    where l.date = ${d.date}::date and l.previous is not null and l.horizon <> 'INVESTMENT'
    order by case
        when l.recommendation in ('STRONG_BUY', 'BUY') and l.previous not in ('STRONG_BUY', 'BUY') then 0
        when l.recommendation = 'SELL' then 1
        when l.recommendation = 'REDUCE' and l.previous in ('STRONG_BUY', 'BUY', 'HOLD') then 2
        else 3 end,
      l.confidence desc nulls last, l.id
    limit ${limit}`);
  return { date: d.date, total: d.total, changes };
}

export interface UnusualVolume {
  symbol: string;
  name: string | null;
  sector: string | null;
  close: number | null;
  /** Previous session's close, adjusted for a split or bonus on the latest session. */
  prevClose: number | null;
  /** Volume on the latest session ÷ its recent average (the volume component's own measure). */
  rvol: number;
  swing: Recommendation | null;
  positional: Recommendation | null;
}

/** Stocks whose latest session traded at least `minRvol` times their usual volume; thin stocks left out. */
export async function getUnusualVolume(db: Db, opts: { minRvol?: number; limit?: number } = {}): Promise<UnusualVolume[]> {
  return rows<UnusualVolume>(db, sql`
    with top as (
      select sc.symbol, sc.sector, sc.close, sc.date, (r.value->>'value')::float8 as rvol
      from stock_scores sc
      cross join lateral jsonb_array_elements(sc.detail->'components'->'volume'->'rules') as r(value)
      where r.value->>'key' = 'volumeOnMove' and sc.bar_date = sc.date
        and jsonb_typeof(r.value->'value') = 'number' and (r.value->>'value')::float8 >= ${opts.minRvol ?? 2}
        and not (sc.failed_filters @> '["LIQUIDITY"]'::jsonb)
      order by rvol desc limit ${opts.limit ?? 12}
    )
    select t.symbol, nm.name, t.sector, t.close, t.rvol, prev.close * coalesce(ca.f, 1) as "prevClose",
      sw.recommendation as "swing", po.recommendation as "positional"
    from top t
    left join lateral (select b.close from daily_bars b where b.symbol = t.symbol and b.series = 'EQ' and b.date < t.date order by b.date desc limit 1) prev on true
    left join lateral (select exp(sum(ln(a.adjustment_factor))) as f from corporate_actions a
      where a.symbol = t.symbol and a.ex_date = t.date and a.action_type in ('SPLIT', 'BONUS') and a.adjustment_factor > 0) ca on true
    left join signals sw on sw.symbol = t.symbol and sw.horizon = 'SWING'
    left join signals po on po.symbol = t.symbol and po.horizon = 'POSITIONAL'
    ${nameJoin("t")}
    order by t.rvol desc`);
}

export interface FilterCount {
  code: string;
  n: number;
}

/** How many stocks fail each hard filter today. */
export async function getFilterCounts(db: Db): Promise<FilterCount[]> {
  return rows<FilterCount>(db, sql`
    select f.code, count(*)::int as n from stock_scores sc cross join lateral jsonb_array_elements_text(sc.failed_filters) as f(code)
    group by 1 order by 2 desc`);
}

// ---------- forward (paper) record ----------

export interface OutcomeGroup {
  horizon: Horizon;
  status: string;
  n: number;
  avgNetPct: number | null;
  wins: number;
  avgR: number | null;
  firstSignal: string | null;
}

export async function getOutcomeSummary(db: Db): Promise<OutcomeGroup[]> {
  return rows<OutcomeGroup>(db, sql`
    select horizon, status, count(*)::int as n, avg(net_return_pct) as "avgNetPct",
      (count(*) filter (where net_return_pct > 0))::int as wins, avg(r_multiple) as "avgR", min(signal_date)::text as "firstSignal"
    from signal_outcomes group by 1, 2 order by 1, 2`);
}

// ---------- one stock ----------

export interface StockProfile {
  symbol: string;
  name: string | null;
  isin: string | null;
  series: string | null;
  sector: string | null;
  marketCapCategory: string;
  indices: string[];
  listed: boolean;
  listingDate: string | null;
  validFrom: string;
}

export async function getStockProfile(db: Db, symbol: string): Promise<StockProfile | null> {
  const [r] = await rows<StockProfile>(db, sql`
    select symbol, name, isin, series, sector, market_cap_category as "marketCapCategory", indices, listed,
      listing_date::text as "listingDate", valid_from::text as "validFrom"
    from instrument_classifications where symbol = ${symbol} order by valid_from desc limit 1`);
  return r ?? null;
}

/** Where the stock's stored company results came from, and when: the bundle the calls score. No payload is read. */
export interface FundamentalsSource {
  /** STOCKSCANS_MCP, DALALOS_API, UPSTOX_API or NSE_FILINGS. */
  source: string;
  /** When the bundle was read and stored (ISO UTC). */
  assembledAt: string;
  /** The latest period end in it. */
  latestPeriod: string | null;
  /** CONSOLIDATED or STANDALONE. */
  basis: string | null;
}

export async function getFundamentalsSource(db: Db, symbol: string): Promise<FundamentalsSource | null> {
  try {
    const [r] = await rows<FundamentalsSource>(db, sql`
      select source, ${utc("assembled_at")} as "assembledAt", latest_period::text as "latestPeriod", basis
      from fundamental_bundles where symbol = ${symbol}`);
    return r ?? null;
  } catch {
    return null; // a line on the page, never a reason for the page to fail
  }
}

export interface StockScoreRow {
  date: string;
  barDate: string | null;
  close: number | null;
  detail: StockScore;
  computedAt: string;
}

export async function getStockScore(db: Db, symbol: string): Promise<StockScoreRow | null> {
  const [r] = await rows<StockScoreRow>(db, sql`
    select date::text as "date", bar_date::text as "barDate", close, detail, ${utc("computed_at")} as "computedAt"
    from stock_scores where symbol = ${symbol}`);
  return r ?? null;
}

export interface StockSignalRow {
  horizon: Horizon;
  recommendation: Recommendation;
  since: string;
  detail: Signal;
}

export async function getStockSignals(db: Db, symbol: string): Promise<StockSignalRow[]> {
  return rows<StockSignalRow>(db, sql`
    select horizon, recommendation, since::text as "since", detail from signals where symbol = ${symbol}
    order by case horizon when 'SWING' then 0 when 'POSITIONAL' then 1 else 2 end`);
}

export interface LogRow {
  id: number;
  horizon: Horizon;
  date: string;
  recommendation: Recommendation;
  previous: Recommendation | null;
  composite: number | null;
  confidence: number | null;
  reference: number | null;
  stop: number | null;
  target1: number | null;
  change: string;
}

export async function getSignalHistory(db: Db, symbol: string, limit = 60): Promise<LogRow[]> {
  return rows<LogRow>(db, sql`
    select id, horizon, date::text as "date", recommendation, previous, composite, confidence, reference, stop, target1, change
    from signal_log where symbol = ${symbol} order by date desc, id desc limit ${limit}`);
}

export interface OutcomeRow {
  signalLogId: number;
  horizon: Horizon;
  signalDate: string;
  recommendation: Recommendation;
  entryType: string;
  status: string;
  reason: string | null;
  final: boolean;
  entryDate: string | null;
  entryPrice: number | null;
  exitDate: string | null;
  exitReason: string | null;
  netReturnPct: number | null;
  rMultiple: number | null;
}

export async function getStockOutcomes(db: Db, symbol: string): Promise<OutcomeRow[]> {
  return rows<OutcomeRow>(db, sql`
    select signal_log_id as "signalLogId", horizon, signal_date::text as "signalDate", recommendation, entry_type as "entryType", status,
      reason, final, entry_date::text as "entryDate", entry_price as "entryPrice", exit_date::text as "exitDate", exit_reason as "exitReason",
      net_return_pct as "netReturnPct", r_multiple as "rMultiple"
    from signal_outcomes where symbol = ${symbol} order by signal_date desc limit 30`);
}

export interface RawBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface CorporateActionRow {
  exDate: string;
  actionType: string;
  purpose: string;
  adjustmentFactor: number;
}

/** The last `sessions` end-of-day bars of a stock (EQ series), unadjusted as stored, oldest first, and its corporate actions. */
export async function getStockBars(db: Db, symbol: string, sessions = 500): Promise<{ bars: RawBar[]; actions: CorporateActionRow[] }> {
  const [bars, actions] = await Promise.all([
    rows<RawBar>(db, sql`
      select date::text as "date", open, high, low, close, volume::float8 as "volume"
      from daily_bars where symbol = ${symbol} and series = 'EQ' order by date desc limit ${sessions}`),
    rows<CorporateActionRow>(db, sql`
      select ex_date::text as "exDate", action_type as "actionType", purpose, adjustment_factor as "adjustmentFactor"
      from corporate_actions where symbol = ${symbol} order by ex_date`),
  ]);
  return { bars: bars.reverse(), actions };
}

// ---------- macro readings and news (open data) ----------

/** A table the next data load adds (or any read of these extras that fails) leaves its section empty, never the page. */
const orNone = async <T>(read: Promise<T[]>): Promise<T[]> => read.catch(() => []);

export interface MacroRow {
  series: string;
  date: string;
  value: number;
  source: string;
  /** The reading in force about a month earlier, and its day. */
  before: number | null;
  beforeDate: string | null;
  /** The first day of the current run of the same value (for a policy rate: since when it has been this). */
  since: string | null;
}

/** The latest reading of each macro series, with the one a month before it. */
export async function getMacro(db: Db): Promise<MacroRow[]> {
  return orNone(rows<MacroRow>(db, sql`
    select l.series, l.date::text as "date", l.value, l.source, b.value as "before", b.date::text as "beforeDate", s.date::text as "since"
    from (select distinct on (series) series, date, value, source from macro_points order by series, date desc) l
    left join lateral (select value, date from macro_points m where m.series = l.series and m.date <= l.date - interval '27 days' order by m.date desc limit 1) b on true
    left join lateral (
      select min(m.date) as date from macro_points m where m.series = l.series
        and m.date > coalesce((select max(x.date) from macro_points x where x.series = l.series and x.value <> l.value), '1900-01-01')
    ) s on true
    order by l.series`));
}

export interface NewsItem {
  id: number;
  url: string;
  outlet: string;
  title: string;
  publishedAt: string;
  /** The seriously adverse event the headline reports about the company, if any (see packages/data/src/open/match.ts). */
  adverse: string | null;
  symbol: string | null;
}

/** The same agency story on several sites is shown once: the first to publish it. */
function onceEach(items: NewsItem[], limit: number): NewsItem[] {
  const seen = new Set<string>();
  const out: NewsItem[] = [];
  for (const i of items) {
    const key = i.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").slice(0, 9).join(" ");
    if (seen.has(key)) continue;
    seen.add(key);
    // some sites end every title with their own name, which stands beside it anyway
    out.push({ ...i, title: i.title.replace(/\s*-\s*(?:Moneycontrol\.com|BusinessToday)\s*$/, "") });
    if (out.length >= limit) break;
  }
  return out;
}

/** The latest headlines about the economy and the market as a whole. */
export async function getMacroNews(db: Db, limit = 7): Promise<NewsItem[]> {
  return onceEach(await orNone(rows<NewsItem>(db, sql`
    select id, url, outlet, title, ${utc("published_at")} as "publishedAt", null as "adverse", null as "symbol"
    from news_items where macro and published_at >= now() - interval '7 days' order by published_at desc limit ${limit * 4}`)), limit);
}

/** The latest headline of each of the given stocks, newest first. */
export async function getNewsFor(db: Db, symbols: readonly string[], limit = 7): Promise<NewsItem[]> {
  if (!symbols.length) return [];
  return onceEach(await orNone(rows<NewsItem>(db, sql`
    select * from (
      select distinct on (m.symbol) n.id, n.url, n.outlet, n.title, ${utc("n.published_at")} as "publishedAt", m.adverse, m.symbol
      from news_mentions m join news_items n on n.id = m.news_id
      where m.symbol in (${list(symbols)}) and n.published_at >= now() - interval '10 days'
      order by m.symbol, n.published_at desc
    ) x order by "publishedAt" desc`)), limit);
}

/** Headlines that name the stock, newest first. */
export async function getStockNews(db: Db, symbol: string, limit = 25): Promise<NewsItem[]> {
  return onceEach(await orNone(rows<NewsItem>(db, sql`
    select n.id, n.url, n.outlet, n.title, ${utc("n.published_at")} as "publishedAt", m.adverse, m.symbol
    from news_mentions m join news_items n on n.id = m.news_id
    where m.symbol = ${symbol} and n.published_at >= now() - interval '90 days'
    order by n.published_at desc limit ${limit * 3}`)), limit);
}

/** When headlines were last loaded, and up to when they reach (ISO UTC); null before the first load. */
export async function getNewsStatus(db: Db): Promise<string | null> {
  const [r] = await orNone(rows<{ through: string | null }>(db, sql`
    select to_char(to_timestamp((stats->>'throughMs')::float8 / 1000) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "through"
    from ingestion_runs where kind = 'news' and status in ('SUCCEEDED', 'PARTIAL') and stats ? 'throughMs' order by started_at desc limit 1`));
  return r?.through ?? null;
}

/** A stock's stored company results as kept (compressed), with where they came from. The owner's API route only. */
export async function getFundamentalsPayload(db: Db, symbol: string): Promise<{ payload: string; source: string; assembledAt: string } | null> {
  const [r] = await rows<{ payload: string; source: string; assembledAt: string }>(db, sql`
    select payload, source, ${utc("assembled_at")} as "assembledAt" from fundamental_bundles where symbol = ${symbol}`);
  return r ?? null;
}

// ---------- backtests ----------

export interface BacktestVerdictRow {
  id: number;
  horizon: Horizon;
  fromDate: string;
  toDate: string;
  universe: string | null;
  trades: number | null;
  expectancyPct: number | null;
  expectancyLowPct: number | null;
  expectancyHighPct: number | null;
  winRate: number | null;
  profitFactor: number | null;
  cagrPct: number | null;
  maxDrawdownPct: number | null;
  benchmarkCagrPct: number | null;
  createdAt: string;
}

/**
 * The latest backtest of each horizon, preferring the point-in-time universe (no survivorship bias). Only headline
 * numbers are read; the stored summaries are large.
 */
export async function getBacktestVerdicts(db: Db): Promise<BacktestVerdictRow[]> {
  return rows<BacktestVerdictRow>(db, sql`
    select distinct on (horizon) id, horizon, from_date::text as "fromDate", to_date::text as "toDate", params->>'universe' as "universe",
      (summary->'overall'->>'trades')::int as "trades",
      (summary->'overall'->>'expectancyPct')::float8 as "expectancyPct",
      (summary->'overall'->>'expectancyLowPct')::float8 as "expectancyLowPct",
      (summary->'overall'->>'expectancyHighPct')::float8 as "expectancyHighPct",
      (summary->'overall'->>'winRate')::float8 as "winRate",
      (summary->'overall'->>'profitFactor')::float8 as "profitFactor",
      (summary->'portfolio'->'stats'->>'cagrPct')::float8 as "cagrPct",
      (summary->'portfolio'->'stats'->>'maxDrawdownPct')::float8 as "maxDrawdownPct",
      (summary->'benchmark'->>'cagrPct')::float8 as "benchmarkCagrPct",
      ${utc("created_at")} as "createdAt"
    from backtest_runs
    order by horizon, (params->>'universe' = 'archive') desc, created_at desc`);
}

export interface BacktestRunRow extends BacktestVerdictRow {
  code: string | null;
  excessPct: number | null;
}

/** Every stored run, newest first: headline numbers only. */
export async function getBacktestRuns(db: Db, limit = 50): Promise<BacktestRunRow[]> {
  return rows<BacktestRunRow>(db, sql`
    select id, horizon, from_date::text as "fromDate", to_date::text as "toDate", params->>'universe' as "universe", code,
      (summary->'overall'->>'trades')::int as "trades",
      (summary->'overall'->>'expectancyPct')::float8 as "expectancyPct",
      (summary->'overall'->>'expectancyLowPct')::float8 as "expectancyLowPct",
      (summary->'overall'->>'expectancyHighPct')::float8 as "expectancyHighPct",
      (summary->'overall'->>'winRate')::float8 as "winRate",
      (summary->'overall'->>'profitFactor')::float8 as "profitFactor",
      (summary->'portfolio'->'stats'->>'cagrPct')::float8 as "cagrPct",
      (summary->'portfolio'->'stats'->>'maxDrawdownPct')::float8 as "maxDrawdownPct",
      (summary->'benchmark'->>'cagrPct')::float8 as "benchmarkCagrPct",
      (summary->'excessVsBenchmark'->>'meanPct')::float8 as "excessPct",
      ${utc("created_at")} as "createdAt"
    from backtest_runs
    order by created_at desc, id desc
    limit ${limit}`);
}

/** A stored run's summary as the backtest job writes it (apps/ingest/src/backtest.ts), without the equity curve. */
export interface BacktestSummary {
  horizon: Horizon;
  from: string;
  to: string;
  universe: { kind: "STORED" | "ARCHIVE"; stocks: number; stoppedTrading: number; archive?: { renamedStocks?: number; files?: number } };
  sessions: number;
  stocksPerSession: number | null;
  newBuys: number;
  skippedLive: number;
  noEntry: Record<string, number>;
  entered: number;
  open: number;
  overall: TradeStats;
  byRecommendation: Record<string, TradeStats>;
  byEntryType: Record<string, TradeStats>;
  byRegime: Record<string, TradeStats>;
  byCapCategory: Record<string, TradeStats>;
  byFold: Array<{ from: string; to: string; stats: TradeStats }>;
  exitReasons: Record<string, number>;
  delisted?: { trades: number; meanNetReturnPct: number | null; byLastSeries: Record<string, number>; expectancyIfTradeForTradeWorthlessPct: number | null };
  calibration: CalibrationRow[];
  excessVsBenchmark: { trades: number; meanPct: number | null; lowPct: number | null; highPct: number | null };
  portfolio: {
    stats: CurveStats | null;
    taken: number;
    skipped: { maxPositions: number; cash: number; size: number };
    turnoverPct: number | null;
    exposurePct: number | null;
    charges: number;
    settings: PortfolioOptions;
  };
  benchmark: CurveStats | null;
  costs: CostSettings;
  biases: string[];
}

export interface BacktestRunDetail {
  id: number;
  horizon: Horizon;
  fromDate: string;
  toDate: string;
  code: string | null;
  universe: string | null;
  /** The simulator's rules (fill windows, time stop, costs). */
  rules: Record<string, unknown> | null;
  every: number | null;
  createdAt: string;
  summary: BacktestSummary;
}

/** One run with its whole summary except the equity curve (about a third of the stored size). */
export async function getBacktestRun(db: Db, id: number): Promise<BacktestRunDetail | null> {
  const [row] = await rows<BacktestRunDetail>(db, sql`
    select id, horizon, from_date::text as "fromDate", to_date::text as "toDate", code, params->>'universe' as "universe",
      params->'rules' as "rules", (params->>'every')::int as "every", ${utc("created_at")} as "createdAt",
      jsonb_set(summary, '{portfolio}', (summary->'portfolio') - 'curve'::text) as "summary"
    from backtest_runs where id = ${id}`);
  return row ?? null;
}

export interface CurvePoint {
  date: string;
  /** Portfolio value, rupees. */
  value: number;
  /** Nifty 50's close that session (null where none is stored). */
  nifty: number | null;
  /** Fall from the highest value so far, percent (zero or negative); for the portfolio and for Nifty 50. */
  drawdownPct: number;
  niftyDrawdownPct: number | null;
}

/**
 * A run's portfolio curve with Nifty 50 on the same sessions, thinned in SQL to about `points` sessions. Drawdowns
 * are computed on every session before thinning, and the sessions where each largest drawdown ended are always kept.
 */
export async function getBacktestCurve(db: Db, id: number, points = 640): Promise<CurvePoint[]> {
  return rows<CurvePoint>(db, sql`
    with r as (select summary from backtest_runs where id = ${id}),
    c as (
      select (e->>'date') as d, (e->>'value')::float8 as v, o
      from r, jsonb_array_elements(r.summary->'portfolio'->'curve') with ordinality x(e, o)
    ),
    j as (
      select c.d, c.o, c.v, b.close as nifty,
        max(c.v) over w as vmax, max(b.close) over w as nmax, count(*) over () as n
      from c left join index_bars b on b.index_name = 'Nifty 50' and b.date = c.d::date
      window w as (order by c.o rows between unbounded preceding and current row)
    )
    select j.d as "date", j.v as "value", j.nifty,
      (j.v / nullif(j.vmax, 0) - 1) * 100 as "drawdownPct",
      case when j.nifty is null then null else (j.nifty / nullif(j.nmax, 0) - 1) * 100 end as "niftyDrawdownPct"
    from j, r
    where (j.o - 1) % greatest(1, ceil(j.n::float8 / ${points})::int) = 0 or j.o = j.n
      or j.d = r.summary->'portfolio'->'stats'->>'maxDrawdownEnd' or j.d = r.summary->'benchmark'->>'maxDrawdownEnd'
    order by j.o`);
}

export interface YearEnd {
  /** The calendar year, or "start" for the first session. */
  year: string;
  date: string;
  value: number;
  nifty: number | null;
}

/** The portfolio's value and Nifty 50's close on the first session and on each year's last session of a run. */
export async function getBacktestYearEnds(db: Db, id: number): Promise<YearEnd[]> {
  return rows<YearEnd>(db, sql`
    with c as (
      select (e->>'date') as d, (e->>'value')::float8 as v, o
      from backtest_runs r, jsonb_array_elements(r.summary->'portfolio'->'curve') with ordinality x(e, o)
      where r.id = ${id}
    ),
    y as (
      (select 'start' as year, d, v, o from c order by o limit 1)
      union all
      (select distinct on (left(d, 4)) left(d, 4) as year, d, v, o from c order by left(d, 4), o desc)
    )
    select y.year, y.d as "date", y.v as "value", b.close as "nifty"
    from y left join index_bars b on b.index_name = 'Nifty 50' and b.date = y.d::date
    order by y.o`);
}

// ---------- scanner ----------

/**
 * One row per scored stock, as a tuple to keep the page small (about 3,000 rows):
 * [symbol, name, sector, cap, close, swingScore, positionalScore, technical, momentum, riskLevel, failedFilters,
 *  swingCall, positionalCall, return3m, relative3m, relativeVolume, current]
 */
export type ScanTuple = [
  string,
  string | null,
  string | null,
  string | null,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  string | null,
  number,
  Recommendation | null,
  Recommendation | null,
  number | null,
  number | null,
  number | null,
  boolean,
];

export async function getScannerRows(db: Db): Promise<ScanTuple[]> {
  const r = await rows<{
    symbol: string; name: string | null; sector: string | null; cap: string | null; close: number | null; swing: number | null; positional: number | null;
    technical: number | null; momentum: number | null; risk: string | null; filters: number; swingRec: Recommendation | null; posRec: Recommendation | null;
    r3m: number | null; rel3m: number | null; rvol: number | null; current: boolean;
  }>(db, sql`
    select sc.symbol, nm.name, sc.sector, sc.market_cap_category as "cap", sc.close, sc.swing, sc.positional, sc.technical, sc.momentum,
      sc.risk_level as "risk", jsonb_array_length(sc.failed_filters)::int as "filters", sw.recommendation as "swingRec", po.recommendation as "posRec",
      (sc.detail->'returns'->>'r3m')::float8 as "r3m", (sc.detail->'returns'->>'rel3m')::float8 as "rel3m",
      (select (v.value->>'value')::float8 from jsonb_array_elements(sc.detail->'components'->'volume'->'rules') as v(value)
        where v.value->>'key' = 'volumeOnMove' and jsonb_typeof(v.value->'value') = 'number' limit 1) as "rvol",
      (sc.bar_date is not distinct from sc.date) as "current"
    from stock_scores sc
    left join signals sw on sw.symbol = sc.symbol and sw.horizon = 'SWING'
    left join signals po on po.symbol = sc.symbol and po.horizon = 'POSITIONAL'
    ${nameJoin("sc")}
    order by sc.symbol`);
  const r1 = (v: number | null) => (v == null ? null : Math.round(v * 10) / 10);
  return r.map((x) => [
    x.symbol, x.name, x.sector, x.cap, x.close, r1(x.swing), r1(x.positional), r1(x.technical), r1(x.momentum), x.risk, x.filters,
    x.swingRec, x.posRec, r1(x.r3m), r1(x.rel3m), x.rvol == null ? null : Math.round(x.rvol * 100) / 100, x.current,
  ]);
}

/** [symbol, name, sector]: one per scored stock, for the search box. */
export type SymbolTuple = [string, string | null, string | null];

/** Every scored stock's symbol, name and sector, about 3,000 rows (the search box's list, cached for an hour). */
export async function getSymbols(db: Db): Promise<SymbolTuple[]> {
  const r = await rows<{ symbol: string; name: string | null; sector: string | null }>(db, sql`
    select sc.symbol, nm.name, sc.sector from stock_scores sc
    ${nameJoin("sc")}
    order by sc.symbol`);
  return r.map((x) => [x.symbol, x.name, x.sector]);
}

// ---------- markets ----------

export interface IndexRow {
  name: string;
  date: string;
  last: number;
  /** Closes 1, 21, 63 and 250 sessions before the last (null when the history is shorter). */
  d1: number | null;
  m1: number | null;
  m3: number | null;
  y1: number | null;
}

/** Every stored index: the last close and the closes a session, a month, a quarter and a year before. */
export async function getIndexTable(db: Db): Promise<IndexRow[]> {
  return rows<IndexRow>(db, sql`
    with x as (
      select index_name, date, close, row_number() over (partition by index_name order by date desc) as rn
      from index_bars where date >= (select max(date) from index_bars where index_name = 'Nifty 50') - 400
    )
    select index_name as "name", max(date::text) filter (where rn = 1) as "date", max(close) filter (where rn = 1) as "last",
      max(close) filter (where rn = 2) as "d1", max(close) filter (where rn = 22) as "m1", max(close) filter (where rn = 64) as "m3",
      max(close) filter (where rn = 251) as "y1"
    from x where rn in (1, 2, 22, 64, 251) group by index_name order by index_name`);
}

export interface Mover {
  symbol: string;
  name: string | null;
  close: number;
  prevClose: number;
  changePct: number;
  tradedValueCr: number | null;
}

/**
 * The biggest rises and falls of the latest session among stocks that traded at least ₹1 crore (close to close, the
 * previous close adjusted for a split or bonus that day).
 */
export async function getMovers(db: Db, limit = 10): Promise<{ up: Mover[]; down: Mover[] }> {
  const r = await rows<Mover & { side: "up" | "down" }>(db, sql`
    with d as (select max(date) as d1 from market_regime),
    p as (select max(date) as d0 from index_bars where index_name = 'Nifty 50' and date < (select d1 from d)),
    t as (
      select b.symbol, b.close, b.traded_value, y.close * coalesce(ca.f, 1) as prev
      from daily_bars b
      join daily_bars y on y.symbol = b.symbol and y.series = b.series and y.date = (select d0 from p)
      left join lateral (select exp(sum(ln(a.adjustment_factor))) as f from corporate_actions a
        where a.symbol = b.symbol and a.ex_date = b.date and a.action_type in ('SPLIT', 'BONUS') and a.adjustment_factor > 0) ca on true
      where b.date = (select d1 from d) and b.series = 'EQ' and b.traded_value >= 1e7 and y.close > 0
    ),
    ranked as (
      (select t.*, 'up' as side from t order by t.close / t.prev desc limit ${limit})
      union all
      (select t.*, 'down' as side from t order by t.close / t.prev asc limit ${limit})
    )
    select r.symbol, nm.name, r.close, r.prev as "prevClose", (r.close / r.prev - 1) * 100 as "changePct", r.traded_value / 1e7 as "tradedValueCr", r.side
    from ranked r
    ${nameJoin("r")}`);
  const by = (side: "up" | "down") =>
    r.filter((x) => x.side === side).sort((a, b) => (side === "up" ? b.changePct - a.changePct : a.changePct - b.changePct)).map(({ side: _s, ...m }) => m);
  return { up: by("up").filter((m) => m.changePct > 0), down: by("down").filter((m) => m.changePct < 0) };
}
