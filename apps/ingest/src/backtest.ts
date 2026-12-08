/**
 * Backtest of the signal rules over the stored history (Phase 6). For each session in the range, every stock's
 * score and signal are computed from its bars up to that session only (the same 260-bar window and code as the
 * daily job). Each new buy, a stock whose call becomes BUY or STRONG BUY, is played forward with the trade
 * simulator over the sessions after it. The trades are then summarised with their uncertainty: by fold (consecutive
 * test windows), by confidence (calibration of target-before-stop), and against Nifty 50 over the same holding
 * period.
 *
 * Sector strength comes from equal-weight composites of the stored stocks, cut at each session, as in the daily job.
 *
 * Known biases, reported with every run: the universe is today's listed stocks (delisted ones are missing:
 * survivorship bias); sector and size labels are today's; the earlier years hold only today's most traded stocks.
 * See docs/BACKTEST.md.
 */
import { addDays, type IsoDate } from "@fd/core";
import { adjustPriceBars } from "@fd/data";
import {
  earliestStockBarDate, insertBacktestRun, listSymbolsWithBars, readClassificationsNearest, readEquityBars, readIndexBars, readMarketRegime, readScalingActions,
  type LeanBar,
} from "@fd/db";
import {
  calibrationTable, curveStats, DEFAULT_PORTFOLIO_OPTIONS, DEFAULT_SIGNAL_CONFIG, DEFAULT_SIM_RULES, EqualWeightComposites, portfolioBacktest, scoreStocks, sectorStrength,
  signalFor, simulateTrade, stockFeatures, tradeStats, walkForwardFolds, type CurveStats, type PortfolioOptions, type PortfolioResult, type RegimeReport,
  type SectorStrength, type SimResult, type SimRules, type StockFeatures,
} from "@fd/quant";
import { ALL_STOCKS_COMPOSITE, LOOKBACK_CALENDAR_DAYS, MIN_COMPOSITE_MEMBERS, SCORE_BARS } from "./analytics.js";
import { BENCHMARK_INDEX } from "./indices.js";
import { inRun, type JobDeps, type JobStats } from "./jobs.js";

const EVERYTHING: [IsoDate, IsoDate] = ["1900-01-01", "2999-12-31"];
const SYMBOL_CHUNK = 150;
const BUYS = new Set(["BUY", "STRONG_BUY"]);
/** The end of an order or trade still live when the data ends. */
const OPEN_ENDED: IsoDate = "9999-12-31";
/** By default the backtest starts once the stored stocks have this many sessions of history (a 200-session trend). */
export const STOCK_WARMUP_SESSIONS = 200;

export interface BacktestOptions {
  horizon: "SWING" | "POSITIONAL";
  /**
   * First and last signal sessions. Default: the first session with a market regime and with
   * STOCK_WARMUP_SESSIONS sessions of stored stock history before it; and the latest session.
   */
  from?: IsoDate;
  to?: IsoDate;
  /** Compute signals every this many sessions (default 1). */
  every?: number;
  /** Only these symbols (tests and spot checks). */
  symbols?: readonly string[];
  rules?: Partial<SimRules>;
  portfolio?: Partial<PortfolioOptions>;
  /** Code version recorded with the run. */
  code?: string | null;
}

export interface BacktestTrade {
  symbol: string;
  signalDate: IsoDate;
  recommendation: string;
  composite: number | null;
  confidence: number | null;
  entryType: string;
  stop: number;
  regime: string | null;
  capCategory: string | null;
  sector: string | null;
  result: SimResult;
  /** Nifty 50's return over the same sessions (close before the entry to the close of the last exit), percent. */
  benchmarkReturnPct: number | null;
}

export interface BacktestSummary {
  horizon: string;
  from: IsoDate;
  to: IsoDate;
  sessions: number;
  stocksPerSession: number | null;
  newBuys: number;
  /** New buys skipped because the stock's previous trade or order was still live. */
  skippedLive: number;
  noEntry: Record<string, number>;
  entered: number;
  open: number;
  overall: ReturnType<typeof tradeStats>;
  byRecommendation: Record<string, ReturnType<typeof tradeStats>>;
  byEntryType: Record<string, ReturnType<typeof tradeStats>>;
  byRegime: Record<string, ReturnType<typeof tradeStats>>;
  byCapCategory: Record<string, ReturnType<typeof tradeStats>>;
  /** Consecutive test windows of about a quarter (63 sessions) by signal date. */
  byFold: Array<{ from: IsoDate; to: IsoDate; stats: ReturnType<typeof tradeStats> }>;
  exitReasons: Record<string, number>;
  /** How often the first target came before the stop, by model confidence (rates need 30 resolved trades). */
  calibration: ReturnType<typeof calibrationTable>;
  /** Trade return after costs less Nifty 50's price return over the same sessions, percent: mean and 95% interval. */
  excessVsBenchmark: { trades: number; meanPct: number | null; lowPct: number | null; highPct: number | null };
  /** The trades run through a portfolio (fixed-fractional sizing, a cap on open positions), marked to market daily. */
  portfolio: Omit<PortfolioResult, "curve"> & { settings: PortfolioOptions; curve: Array<{ date: string; value: number }> };
  /** Nifty 50 held over the same sessions. */
  benchmark: CurveStats | null;
  costs: SimRules["costs"];
  biases: string[];
}

/** The fill rules for a horizon, shared by backtests and the forward record so the two can be compared. */
export function simRulesFor(horizon: "SWING" | "POSITIONAL", overrides: Partial<SimRules> = {}): SimRules {
  const h = DEFAULT_SIGNAL_CONFIG.horizons[horizon];
  return {
    ...DEFAULT_SIM_RULES,
    fillWindow: horizon === "SWING" ? 3 : 5,
    timeStopSessions: h.timeStopSessions,
    maxHoldSessions: h.timeStopSessions * 2,
    ...overrides,
  };
}

/** Nifty 50's return from the close before `entryDate` to the close of `lastDate`, percent (null when unknown). */
export function benchmarkReturnPct(calendar: readonly IsoDate[], benchClose: ReadonlyMap<string, number>, entryDate: IsoDate, lastDate: IsoDate): number | null {
  const startIdx = calendar.indexOf(entryDate) - 1;
  const a = startIdx >= 0 ? benchClose.get(calendar[startIdx]!) : undefined;
  const b = benchClose.get(lastDate);
  return a && b ? (b / a - 1) * 100 : null;
}

export async function runBacktest(deps: JobDeps, opts: BacktestOptions): Promise<JobStats & { summary: BacktestSummary | null; trades: BacktestTrade[] }> {
  let summary: BacktestSummary | null = null;
  const trades: BacktestTrade[] = [];
  const rules = simRulesFor(opts.horizon, opts.rules);
  const stats = await inRun(deps, "backtest", { ...opts, rules }, async (runId, stats) => {
    const { db } = deps;
    const bench = await readIndexBars(db, BENCHMARK_INDEX, ...EVERYTHING);
    if (!bench.length) throw new Error(`No ${BENCHMARK_INDEX} history stored: run the index load first`);
    const calendar = bench.map((b) => b.date);
    const benchClose = new Map(bench.map((b) => [b.date, b.close]));
    const regimes = new Map((await readMarketRegime(db, ...EVERYTHING)).map((r) => [r.date, r.report as RegimeReport]));
    const firstStock = await earliestStockBarDate(db);
    const warm = firstStock ? calendar.findIndex((d) => d >= firstStock) : -1;
    const warmFrom = warm >= 0 ? calendar[warm + STOCK_WARMUP_SESSIONS] : undefined;
    const withRegime = calendar.filter((d) => regimes.get(d) && regimes.get(d)!.label !== "INSUFFICIENT_DATA" && (!warmFrom || d >= warmFrom));
    const from = opts.from ?? withRegime[0];
    const to = opts.to ?? calendar.at(-1)!;
    if (!from) throw new Error("No stored market regime after the stocks' warm-up: run `pnpm ingest analytics` first");
    const every = Math.max(1, opts.every ?? 1);
    const signalDates = calendar.filter((d) => d >= from && d <= to).filter((_, i) => i % every === 0);
    stats.sessions = signalDates.length;

    // Bars from the score window before the first signal session to the latest (the future of each signal).
    const readFrom = addDays(from, -LOOKBACK_CALENDAR_DAYS);
    const symbols = opts.symbols ? [...opts.symbols] : await listSymbolsWithBars(db, readFrom, calendar.at(-1)!);
    const scaling = await readScalingActions(db);
    const cls = await readClassificationsNearest(db, to);
    const sectorOf = new Map(cls.rows.filter((c) => c.listed && c.sector).map((c) => [c.symbol, c.sector!]));
    const capOf = new Map(cls.rows.filter((c) => c.listed).map((c) => [c.symbol, c.marketCapCategory]));
    const barsOf = new Map<string, Array<LeanBar & { close: number }>>();
    for (let i = 0; i < symbols.length; i += SYMBOL_CHUNK) {
      const chunk = await readEquityBars(db, symbols.slice(i, i + SYMBOL_CHUNK), readFrom, calendar.at(-1)!);
      for (const [symbol, bars] of chunk) barsOf.set(symbol, adjustPriceBars(bars, scaling.get(symbol) ?? []));
    }
    stats.symbols = barsOf.size;

    // Equal-weight sector composites over the whole calendar; each session's sector strength reads them up to it.
    const composites = new EqualWeightComposites(calendar);
    for (const [symbol, bars] of barsOf) {
      const sector = sectorOf.get(symbol);
      if (sector) composites.add([sector, ALL_STOCKS_COMPOSITE], bars.map((b) => ({ date: b.date, close: b.close })));
    }
    const allSeries = composites.series(ALL_STOCKS_COMPOSITE, MIN_COMPOSITE_MEMBERS);
    const sectorSeries = composites.groups.filter((g) => g !== ALL_STOCKS_COMPOSITE).map((g) => ({ name: g, bars: composites.series(g, MIN_COMPOSITE_MEMBERS) }));

    const position = new Map<string, number>(); // next index into each stock's bars
    const prev = new Map<string, string>(); // each stock's previous call
    const liveUntil = new Map<string, IsoDate>(); // the last session of each stock's order or trade (OPEN_ENDED: still live)
    const benchSeries = bench.map((b) => ({ date: b.date, close: b.close }));
    let benchIdx = 0;
    let scoredTotal = 0;
    let skippedLive = 0;

    for (let s = 0; s < signalDates.length; s++) {
      const d = signalDates[s]!;
      while (benchIdx < benchSeries.length && benchSeries[benchIdx]!.date <= d) benchIdx++;
      const benchUpTo = benchSeries.slice(0, benchIdx);
      const features: StockFeatures[] = [];
      const idxOf = new Map<string, number>();
      for (const [symbol, bars] of barsOf) {
        let k = position.get(symbol) ?? 0;
        while (k < bars.length && bars[k]!.date <= d) k++;
        position.set(symbol, k);
        const last = bars[k - 1];
        if (!last || last.date !== d) continue; // no close on this session
        idxOf.set(symbol, k - 1);
        features.push(stockFeatures({ symbol, bars: bars.slice(Math.max(0, k - SCORE_BARS), k), series: last.series, benchmark: benchUpTo }));
      }
      scoredTotal += features.length;
      const regime = regimes.get(d) ?? null;
      const sectors = new Map<string, SectorStrength>(
        allSeries.length ? sectorStrength(sectorSeries, { name: ALL_STOCKS_COMPOSITE, bars: allSeries }, { asOf: d }).sectors.map((x) => [x.name, x]) : [],
      );
      const scores = scoreStocks(features, { asOf: d, regime, sectorOf: (x) => sectorOf.get(x) ?? null, capCategoryOf: (x) => capOf.get(x) ?? null, sectors });
      for (const score of scores) {
        const sig = signalFor(score, opts.horizon, { asOf: d, regime, sector: score.sector ? (sectors.get(score.sector) ?? null) : null });
        const before = prev.get(score.symbol);
        prev.set(score.symbol, sig.recommendation);
        // A new buy: the call becomes a buy (the first session only sets the starting calls).
        if (s === 0 || !BUYS.has(sig.recommendation) || (before && BUYS.has(before))) continue;
        const p = sig.plan;
        if (!p || p.entryType === "HOLDING") continue;
        stats.newBuys = (stats.newBuys ?? 0) + 1;
        if ((liveUntil.get(score.symbol) ?? "") > d) {
          skippedLive++;
          continue;
        }
        const bars = barsOf.get(score.symbol)!;
        const after = bars.slice(idxOf.get(score.symbol)! + 1);
        const result = simulateTrade({ entryType: p.entryType, entryLow: p.entryLow, entryHigh: p.entryHigh, stop: p.stop, target1: p.target1, target2: p.target2 }, after, rules);
        liveUntil.set(score.symbol, result.status === "NO_ENTRY" ? (result.lastDate ?? OPEN_ENDED) : result.status === "OPEN" ? OPEN_ENDED : result.exits.at(-1)!.date);
        const benchPct = result.status === "NO_ENTRY" ? null : benchmarkReturnPct(calendar, benchClose, result.entryDate, result.exits.at(-1)!.date);
        trades.push({
          symbol: score.symbol, signalDate: d, recommendation: sig.recommendation, composite: sig.composite, confidence: sig.confidence,
          entryType: p.entryType, stop: p.stop, regime: sig.regime, capCategory: score.capCategory, sector: score.sector, result, benchmarkReturnPct: benchPct,
        });
      }
    }

    // The portfolio and the benchmark over the same sessions: from the first signal to the latest close.
    const span = calendar.filter((d) => d >= from);
    const closes = new Map<string, Map<string, number>>();
    const closeOf = (symbol: string, date: string) => {
      let m = closes.get(symbol);
      if (!m) closes.set(symbol, (m = new Map((barsOf.get(symbol) ?? []).map((b) => [b.date, b.close]))));
      return m.get(date) ?? null;
    };
    const settings = { ...DEFAULT_PORTFOLIO_OPTIONS, costs: rules.costs, ...opts.portfolio };
    const book = portfolioBacktest(
      trades.flatMap((t) => (t.result.status === "NO_ENTRY" ? [] : [{
        symbol: t.symbol, priority: t.confidence ?? 0, entryDate: t.result.entryDate, entryPrice: t.result.entryPrice, stop: t.stop,
        exits: t.result.exits.filter((x) => x.reason !== "OPEN").map((x) => ({ date: x.date, price: x.price, fraction: x.shares / (t.result as { shares: number }).shares })),
      }])),
      span, closeOf, settings,
    );
    const benchmark = curveStats(span.flatMap((d) => (benchClose.has(d) ? [{ date: d, value: benchClose.get(d)! }] : [])), { riskFreePct: settings.riskFreePct });
    summary = summarize(trades, {
      horizon: opts.horizon, from, to, sessions: signalDates.length, stocksPerSession: signalDates.length ? scoredTotal / signalDates.length : null,
      skippedLive, rules, signalDates,
      portfolio: { ...book, settings, curve: book.curve.map((p) => ({ date: p.date, value: Math.round(p.value) })) }, benchmark,
    });
    stats.trades = summary.entered;
    stats.backtestId = await insertBacktestRun(db, { horizon: opts.horizon, fromDate: from, toDate: to, code: opts.code ?? null, params: { ...opts, rules }, summary }, runId);
  });
  return { ...stats, summary, trades };
}

type Closed = BacktestTrade & { result: Exclude<SimResult, { status: "NO_ENTRY" }> & { status: "CLOSED" } };

function summarize(
  trades: readonly BacktestTrade[],
  ctx: {
    horizon: string; from: IsoDate; to: IsoDate; sessions: number; stocksPerSession: number | null; skippedLive: number; rules: SimRules; signalDates: readonly IsoDate[];
    portfolio: BacktestSummary["portfolio"]; benchmark: CurveStats | null;
  },
): BacktestSummary {
  const noEntry: Record<string, number> = {};
  for (const t of trades) if (t.result.status === "NO_ENTRY") noEntry[t.result.reason] = (noEntry[t.result.reason] ?? 0) + 1;
  const closed = trades.filter((t): t is Closed => t.result.status === "CLOSED");
  const stat = (xs: readonly Closed[]) => tradeStats(xs.map((t) => t.result));
  const group = (key: (t: Closed) => string | null) => {
    const out: Record<string, Closed[]> = {};
    for (const t of closed) (out[key(t) ?? "UNKNOWN"] ??= []).push(t);
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, stat(v)]));
  };
  const exitReasons: Record<string, number> = {};
  for (const t of closed) {
    const r = t.result.exits.at(-1)!.reason;
    exitReasons[r] = (exitReasons[r] ?? 0) + 1;
  }
  const folds = walkForwardFolds(ctx.signalDates, { test: 63, minTrain: 0 });
  const excess = closed.filter((t) => t.benchmarkReturnPct != null).map((t) => t.result.netReturnPct - t.benchmarkReturnPct!);
  const ex = tradeStats(excess.map((x) => ({ netReturnPct: x, rMultiple: 0, sessions: 0 })));
  return {
    horizon: ctx.horizon, from: ctx.from, to: ctx.to, sessions: ctx.sessions, stocksPerSession: ctx.stocksPerSession,
    newBuys: trades.length + ctx.skippedLive, skippedLive: ctx.skippedLive, noEntry,
    entered: trades.filter((t) => t.result.status !== "NO_ENTRY").length,
    open: trades.filter((t) => t.result.status === "OPEN").length,
    overall: stat(closed),
    byRecommendation: group((t) => t.recommendation),
    byEntryType: group((t) => t.entryType),
    byRegime: group((t) => t.regime),
    byCapCategory: group((t) => t.capCategory),
    byFold: folds.map((f) => ({ from: f.test.from, to: f.test.to, stats: stat(closed.filter((t) => t.signalDate >= f.test.from && t.signalDate <= f.test.to)) })),
    exitReasons,
    calibration: calibrationTable(
      closed.filter((t) => t.result.target1BeforeStop != null && t.confidence != null).map((t) => ({ score: t.confidence!, hit: t.result.target1BeforeStop! })),
      [0, 40, 50, 60, 70, 80, 90, 100],
    ),
    excessVsBenchmark: { trades: excess.length, meanPct: ex.expectancyPct, lowPct: ex.expectancyLowPct, highPct: ex.expectancyHighPct },
    portfolio: ctx.portfolio,
    benchmark: ctx.benchmark,
    costs: ctx.rules.costs,
    biases: [
      "Survivorship: the universe is the stocks listed today; stocks delisted during the period are missing, which flatters results",
      "Sector and size labels are today's (NSE's index lists), applied to the whole period",
      "History depth differs by stock: the 1,000 most traded stocks today have five years of bars, the others two, so the earlier years hold only stocks that are liquid today (a selection bias)",
      "No fundamentals: the positional calls rest on technical evidence only, as in the daily job",
      "Sector composites are built from the stored stocks under today's labels, so they share the survivorship bias",
      "Prices are adjusted for splits and bonuses, not dividends: returns are price returns",
      "Fills are judged on daily bars with the worse case assumed inside a session; circuit limits and partial fills are not modelled",
    ],
  };
}
