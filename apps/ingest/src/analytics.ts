/**
 * Daily analytics from the stored data (no source calls): breadth of the stock universe, the market regime,
 * sector strength (NSE's sector indices and equal-weight composites of each NSE sector), the composite score of
 * every stock that traded recently, and its signal per horizon (with every change of recommendation logged).
 *
 * Incremental: breadth and regime are computed for sessions not stored yet plus the last few sessions again
 * (bars that arrive late, e.g. a backfill finishing, change them); `full` recomputes every session. Scores are
 * for the latest session only and always use the same window of bars, so a full and an incremental run agree.
 */
import { addDays, type DataQualityIssue, type IsoDate } from "@fd/core";
import { adjustPriceBars, decodeBundlePayload, type MonthEndClose } from "@fd/data";
import { isDeepStrictEqual } from "node:util";
import {
  analyticsInputs, applySignals, lastFinishedRun, listSymbolsWithBars, readBundlePayloads, readClassificationsNearest, readEquityBars, readExchangeAdvanceDecline, readIndexBars,
  readRegimeSummaries, readScalingActions, readSignalStates, readUniverseBreadth, upsertMarketRegime, upsertSectorStrength, upsertStockScores, upsertUniverseBreadth,
  type RegimeSummary, type SectorStrengthRow, type SignalLogEntry, type SignalRow, type SignalState, type StockScoreRow, type UniverseBreadthRow,
} from "@fd/db";
import {
  analyzeFundamentals, BreadthAccumulator, describeChange, EqualWeightComposites, fundamentalScores, generateSignals, regimeSeries, scoreStocks, sectorStrength,
  stockFeatures, type BreadthPoint, type ClosePoint, type FundamentalScores, type Horizon, type IndexBarLike, type Recommendation, type ReferencePrice,
  type RegimeReport, type SectorReport, type ShareAction, type Signal, type SignalSnapshot, type StockFeatures, type StockScore,
} from "@fd/quant";
import { BENCHMARK_INDEX, TRACKED_INDICES } from "./indices.js";
import { inRun, type JobDeps, type JobStats } from "./jobs.js";

/** Calendar days of bars read before the first session computed: covers 252 sessions plus holidays. */
export const LOOKBACK_CALENDAR_DAYS = 400;
/** Recent sessions recomputed on every run. */
export const RECOMPUTE_SESSIONS = 10;
/** Calendar days that cover RECOMPUTE_SESSIONS sessions (with holidays), for the window of bars an incremental run reads. */
const RECOMPUTE_LOOKBACK_SLACK_DAYS = 31;
/** Sessions of sector-strength history kept (about six months, for rotation trails). */
export const SECTOR_HISTORY_SESSIONS = 130;
/** Symbols read per query. */
const SYMBOL_CHUNK = 150;
/** Name of the equal-weight composite of every classified stock (the benchmark for sector composites). */
export const ALL_STOCKS_COMPOSITE = "All classified stocks";
/** Members a sector composite needs on a session. */
export const MIN_COMPOSITE_MEMBERS = 3;
/**
 * Bars per stock that the score sees: enough for the 200-session average and its slope (220), the 52-week range
 * and one-year beta, drawdown and Mansfield strength (252), with a little to spare. Always the same window, so a
 * score does not depend on how much history happened to be read.
 */
export const SCORE_BARS = 260;

export const REGIME_INDICES = {
  vix: "India VIX",
  large: "Nifty 100",
  mid: "Nifty Midcap 150",
  small: "Nifty Smallcap 250",
  others: ["Nifty Bank", "Nifty Midcap 150", "Nifty Smallcap 250"],
} as const;

const EVERYTHING: [IsoDate, IsoDate] = ["1900-01-01", "2999-12-31"];

export interface AnalyticsOptions {
  full?: boolean;
  /**
   * The code version (for example the commit). When given, an incremental run whose inputs and code are the same as
   * the last successful run's is skipped: it would compute the same rows again. Reading the bars is most of the
   * job's network transfer, which the free database plan limits.
   */
  skipUnchangedFor?: string | null;
}

export interface ScoreSummary {
  scored: number;
  /** Stocks per status, per horizon. */
  status: Record<Horizon, Record<StockScore["horizons"][Horizon]["status"], number>>;
  /** Stocks failing each hard filter. */
  failedFilters: Record<string, number>;
}

export interface AnalyticsResult {
  latest: IsoDate | null;
  regime: RegimeReport | null;
  sectorIndices: SectorReport | null;
  thematicIndices: SectorReport | null;
  sectorComposites: SectorReport | null;
  scores: StockScore[];
  scoreSummary: ScoreSummary | null;
  signals: Signal[];
  /** Changes of recommendation logged this run. */
  signalChanges: SignalLogEntry[];
  /** Stocks scored with fundamentals from company filings: usable (OK) and present but insufficient. */
  fundamentals: { ok: number; insufficient: number; unreadable: number };
}

/**
 * The market regime of every session of the benchmark, from the stored indices (trend, volatility, leadership),
 * NSE's own advance/decline counts, and the given breadth of a stock universe. Shared by the daily job (breadth of
 * the stored stocks) and point-in-time backtests (breadth of every stock that traded each session).
 */
export async function regimeSeriesFor(db: JobDeps["db"], bench: ReadonlyArray<{ date: IsoDate; high: number | null; low: number | null; close: number }>, breadth: BreadthPoint[]): Promise<RegimeReport[]> {
  const idx = async (name: string): Promise<IndexBarLike[]> => (await readIndexBars(db, name, ...EVERYTHING)).map((b) => ({ date: b.date, high: b.high, low: b.low, close: b.close }));
  const others = await Promise.all(REGIME_INDICES.others.map(async (name) => ({ name, bars: await idx(name) })));
  return regimeSeries({
    benchmark: { name: BENCHMARK_INDEX, bars: bench.map((b) => ({ date: b.date, high: b.high, low: b.low, close: b.close })) },
    others: others.filter((o) => o.bars.length),
    vix: (await idx(REGIME_INDICES.vix)).map((b) => ({ date: b.date, close: b.close })),
    breadth,
    advanceDecline: await readExchangeAdvanceDecline(db, ...EVERYTHING),
    capSegments: { large: await idx(REGIME_INDICES.large), mid: await idx(REGIME_INDICES.mid), small: await idx(REGIME_INDICES.small) },
  });
}

export async function runAnalytics(deps: JobDeps, opts: AnalyticsOptions = {}): Promise<JobStats & { result: AnalyticsResult }> {
  const result: AnalyticsResult = {
    latest: null, regime: null, sectorIndices: null, thematicIndices: null, sectorComposites: null, scores: [], scoreSummary: null, signals: [], signalChanges: [],
    fundamentals: { ok: 0, insufficient: 0, unreadable: 0 },
  };
  // Skip a repeat: same code, same inputs as the last successful run (e.g. a morning run after the evening's).
  let inputs: Record<string, string> | null = null;
  if (opts.skipUnchangedFor && !opts.full) {
    inputs = { code: opts.skipUnchangedFor, ...(await analyticsInputs(deps.db, BENCHMARK_INDEX, LOOKBACK_CALENDAR_DAYS + RECOMPUTE_LOOKBACK_SLACK_DAYS)) };
    const last = await lastFinishedRun(deps.db, "analytics");
    const lastInputs = (last?.params as { inputs?: unknown } | undefined)?.inputs;
    if (last?.status === "SUCCEEDED" && isDeepStrictEqual(lastInputs, inputs)) {
      const stats = await inRun(deps, "analytics", { full: false, inputs, skippedAfter: last.id }, async (_runId, s) => {
        s.skipped = 1;
      });
      deps.log?.(`analytics: inputs and code unchanged since the run started ${last.startedAt}; skipped (nothing new to compute)`);
      return { ...stats, result };
    }
  }
  const stats = await inRun(deps, "analytics", { full: !!opts.full, ...(inputs ? { inputs } : {}) }, async (runId, stats, issues) => {
    const { db } = deps;
    const note = (key: string, code: string, message: string, severity: DataQualityIssue["severity"] = "WARNING") =>
      issues.push({ entity: "ANALYTICS", key, date: result.latest, code, severity, message });

    const bench = await readIndexBars(db, BENCHMARK_INDEX, ...EVERYTHING);
    if (!bench.length) {
      note("benchmark", "NO_BENCHMARK", `No ${BENCHMARK_INDEX} history stored: run the index load first`, "ERROR");
      return;
    }
    const calendar = bench.map((b) => b.date);
    const latest = calendar.at(-1)!;
    result.latest = latest;
    // A session is computed once it has a regime row (sessions before the stored stocks' history get one too, so
    // they are not taken up again on every run); the last few are always recomputed, for bars that arrive late.
    const storedRegime = await readRegimeSummaries(db);
    const recent = new Set(calendar.slice(-RECOMPUTE_SESSIONS));
    const targets = calendar.filter((d) => opts.full || !storedRegime.has(d) || recent.has(d));
    const wanted = new Set(targets);
    const sectorDates = calendar.slice(-SECTOR_HISTORY_SESSIONS).filter((d) => wanted.has(d));
    stats.sessions = targets.length;

    // ---- one pass over the stored stocks: universe breadth, sector composites, sector breadth, score features ----
    const from = addDays(targets[0]!, -LOOKBACK_CALENDAR_DAYS);
    const cls = await readClassificationsNearest(db, latest);
    if (cls.asOf && cls.asOf > latest) {
      note("classification", "CLASSIFICATION_AFTER_SESSION", `No classification on or before ${latest}; used the first download (${cls.asOf})`, "INFO");
    }
    const listed = cls.rows.filter((c) => c.listed);
    const classes = listed.filter((c) => c.sector);
    const sectorOf = new Map(classes.map((c) => [c.symbol, c.sector!]));
    const capOf = new Map(listed.map((c) => [c.symbol, c.marketCapCategory]));
    if (!classes.length) note("classification", "NO_CLASSIFICATION", "No stock classification stored yet: sector composites skipped");
    const scaling = await readScalingActions(db);
    const universe = new BreadthAccumulator();
    const bySector = new Map<string, BreadthAccumulator>();
    const composites = new EqualWeightComposites(calendar);
    // Stocks scored: those with a close in the last RECOMPUTE_SESSIONS sessions (one without a close on the latest
    // session is scored INSUFFICIENT_DATA for stale data); longer-suspended or delisted stocks keep their last score.
    const scoreFrom = calendar[Math.max(0, calendar.length - RECOMPUTE_SESSIONS)]!;
    const benchCloses = bench.map((b) => ({ date: b.date, close: b.close }));
    const features: StockFeatures[] = [];
    // Fundamentals assembled from company filings (job "filings"), for the stocks scored.
    const bundles = await readBundlePayloads(db);
    const fundInputs = new Map<string, { price: ReferencePrice; closes: ClosePoint[] }>();
    const symbols = await listSymbolsWithBars(db, from, latest);
    stats.symbols = symbols.length;
    stats.barsRead = 0;
    for (let i = 0; i < symbols.length; i += SYMBOL_CHUNK) {
      const chunk = await readEquityBars(db, symbols.slice(i, i + SYMBOL_CHUNK), from, latest);
      for (const [symbol, bars] of chunk) {
        stats.barsRead += bars.length;
        const full = adjustPriceBars(bars, scaling.get(symbol) ?? []);
        const last = full.at(-1);
        if (last && last.date >= scoreFrom) {
          features.push(stockFeatures({ symbol, bars: full.slice(-SCORE_BARS), series: last.series, benchmark: benchCloses }));
          // valuation uses the close as traded; the P/E history uses closes adjusted to today's share basis
          if (bundles.has(symbol)) fundInputs.set(symbol, { price: { close: bars.at(-1)!.close, date: bars.at(-1)!.date }, closes: full.map((b) => ({ date: b.date, close: b.close })) });
        }
        const adjusted = full.map((b) => ({ date: b.date, close: b.close }));
        universe.add(adjusted);
        const sector = sectorOf.get(symbol);
        if (!sector) continue;
        if (!bySector.has(sector)) bySector.set(sector, new BreadthAccumulator());
        bySector.get(sector)!.add(adjusted);
        composites.add([sector, ALL_STOCKS_COMPOSITE], adjusted);
      }
    }

    const points = universe.points().filter((p) => wanted.has(p.date));
    stats.breadthRows = await upsertUniverseBreadth(db, points.map(toRow), runId);
    if (!points.some((p) => p.date === latest)) note("breadth", "NO_BREADTH_LATEST", `No stock closes stored for ${latest}: breadth for it not computed`);

    // ---- market regime ----
    const breadth: BreadthPoint[] = await readUniverseBreadth(db, ...EVERYTHING);
    const series = await regimeSeriesFor(db, bench, breadth);
    const idx = async (name: string): Promise<IndexBarLike[]> => (await readIndexBars(db, name, ...EVERYTHING)).map((b) => ({ date: b.date, high: b.high, low: b.low, close: b.close }));
    // The series is recomputed in full: rows of other sessions that came out differently (older history arrived,
    // so a warm-up that was too short is now complete) are rewritten too.
    const regimeRows = series.filter((r) => wanted.has(r.date) || regimeChanged(storedRegime.get(r.date), r)).map((r) => ({
      date: r.date, benchmark: BENCHMARK_INDEX, label: r.label, score: r.score, trendScore: r.trend.score, breadthScore: r.breadth.score,
      volatilityState: r.volatility.state, leadership: r.leadership.state, sessionsInRegime: r.sessionsInRegime, since: r.since, report: r,
    }));
    stats.regimeRows = await upsertMarketRegime(db, regimeRows, runId);
    result.regime = series.at(-1) ?? null;

    // ---- sector strength: NSE's sector and thematic indices, against Nifty 50 ----
    const benchClose = { name: BENCHMARK_INDEX, bars: bench.map((b) => ({ date: b.date, close: b.close })) };
    const rows: SectorStrengthRow[] = [];
    for (const [kind, scheme] of [["sector", "SECTOR_INDEX"], ["thematic", "THEMATIC_INDEX"]] as const) {
      const list = (await Promise.all(TRACKED_INDICES.filter((t) => t.kind === kind).map(async (t) => ({ name: t.name, bars: (await idx(t.name)).map((b) => ({ date: b.date, close: b.close })) }))))
        .filter((s) => s.bars.length);
      for (const d of sectorDates) {
        const rep = sectorStrength(list, benchClose, { asOf: d });
        if (d === latest) result[scheme === "SECTOR_INDEX" ? "sectorIndices" : "thematicIndices"] = rep;
        for (const s of rep.sectors) rows.push(sectorRow(d, scheme, s, null, null, null));
      }
    }

    // ---- sector strength: equal-weight composites of NSE sectors, against all classified stocks ----
    const allSeries = composites.series(ALL_STOCKS_COMPOSITE, MIN_COMPOSITE_MEMBERS);
    if (allSeries.length) {
      const sectorSeries = composites.groups.filter((g) => g !== ALL_STOCKS_COMPOSITE).map((g) => {
        const points = composites.series(g, MIN_COMPOSITE_MEMBERS);
        return { name: g, bars: points, members: new Map(points.map((p) => [p.date, p.members])) };
      });
      const breadthAt = new Map([...bySector].map(([g, acc]) => [g, new Map(acc.points().map((p) => [p.date, p]))]));
      const pct = (part: number, whole: number) => (whole > 0 ? (100 * part) / whole : null);
      for (const d of sectorDates) {
        const rep = sectorStrength(sectorSeries, { name: ALL_STOCKS_COMPOSITE, bars: allSeries }, { asOf: d });
        if (d === latest) result.sectorComposites = rep;
        for (const s of rep.sectors) {
          const b = breadthAt.get(s.name)?.get(d);
          const members = sectorSeries.find((x) => x.name === s.name)?.members.get(d) ?? null;
          rows.push(sectorRow(d, "SECTOR_EQUAL_WEIGHT", s, members, b ? pct(b.above50, b.with50) : null, b ? pct(b.above200, b.with200) : null));
        }
      }
    } else if (classes.length) note("composites", "NO_COMPOSITES", "Too few classified stocks with stored closes for equal-weight sector composites");
    stats.sectorRows = await upsertSectorStrength(db, rows, runId);

    // ---- fundamentals: quality, valuation and red flags from the company's filings ----
    const fundamentals = new Map<string, FundamentalScores>();
    for (const [symbol, input] of fundInputs) {
      try {
        const { bundle, monthEnds } = decodeBundlePayload(bundles.get(symbol)!);
        const actions = scaling.get(symbol) ?? [];
        const report = analyzeFundamentals(bundle, { price: input.price, priceHistory: priceHistory(monthEnds, input.closes, actions), corporateActions: actions });
        fundamentals.set(symbol, fundamentalScores(report));
        result.fundamentals[report.status === "OK" ? "ok" : "insufficient"]++;
      } catch (err) {
        result.fundamentals.unreadable++;
        note(symbol, "FUNDAMENTALS_UNREADABLE", `Stored fundamentals could not be used: ${(err as Error).message.slice(0, 200)}`);
      }
    }
    stats.fundamentals = fundamentals.size;

    // ---- composite scores for the latest session ----
    const scores = scoreStocks(features, {
      asOf: latest,
      regime: result.regime?.date === latest ? result.regime : null,
      sectorOf: (s) => sectorOf.get(s) ?? null,
      capCategoryOf: (s) => capOf.get(s) ?? null,
      sectors: new Map((result.sectorComposites?.sectors ?? []).map((s) => [s.name, s])),
      fundamentals,
    });
    stats.scores = await upsertStockScores(db, scores.map((s) => scoreRow(latest, s)), runId);
    result.scores = scores;
    result.scoreSummary = summarizeScores(scores);
    if (!scores.length) note("scores", "NO_SCORES", `No stock has a close in the last ${RECOMPUTE_SESSIONS} sessions: nothing scored`);

    // ---- signals per horizon, and the log of changes ----
    const sectorByName = new Map((result.sectorComposites?.sectors ?? []).map((x) => [x.name, x]));
    const regimeNow = result.regime?.date === latest ? result.regime : null;
    const sigs = scores.flatMap((sc) => Object.values(generateSignals(sc, { asOf: latest, regime: regimeNow, sector: sc.sector ? (sectorByName.get(sc.sector) ?? null) : null })));
    const current = new Map((await readSignalStates(db, scores.map((x) => x.symbol))).map((x) => [`${x.symbol}|${x.horizon}`, x]));
    const changes: SignalLogEntry[] = [];
    for (const sig of sigs) {
      const prev = current.get(`${sig.symbol}|${sig.horizon}`);
      if (prev ? prev.recommendation === sig.recommendation : sig.recommendation === "INSUFFICIENT_DATA") continue;
      changes.push(logEntry(sig, prev ?? null));
    }
    const applied = await applySignals(db, sigs.map(signalRow), changes, runId);
    stats.signals = applied.stored;
    stats.signalChanges = applied.logged;
    result.signals = sigs;
    result.signalChanges = changes;

    const r = result.regime;
    const pos = result.scoreSummary?.status.POSITIONAL;
    deps.log?.(
      `analytics: ${latest} regime ${r?.label ?? "n/a"}${r?.score != null ? ` (score ${r.score.toFixed(0)})` : ""}; ` +
        `${points.length} breadth sessions from ${symbols.length} stocks; leading sector indices: ${result.sectorIndices?.leading.join(", ") || "n/a"}; ` +
        `${scores.length} stocks scored (positional: ${pos ? `${pos.SCORED} scored, ${pos.BLOCKED} blocked, ${pos.INSUFFICIENT_DATA} insufficient data` : "n/a"}; ` +
        `fundamentals from filings: ${result.fundamentals.ok} usable, ${result.fundamentals.insufficient} insufficient); ` +
        `${changes.length} signal changes`,
    );
  });
  return { ...stats, result };
}

/**
 * Closes for a stock's own P/E history: the month-end closes stored with its fundamentals (as traded, adjusted here
 * for later splits and bonus issues), then the daily closes of the analytics window (already adjusted).
 */
export function priceHistory(monthEnds: readonly MonthEndClose[], recent: readonly ClosePoint[], actions: readonly ShareAction[]): ClosePoint[] {
  const first = recent[0]?.date ?? null;
  const older = monthEnds.filter((m) => first == null || m.date < first).map((m) => ({ date: m.date, open: m.close, high: m.close, low: m.close, close: m.close, volume: 0 }));
  return [...adjustPriceBars(older, actions).map((b) => ({ date: b.date, close: b.close })), ...recent];
}

/** The entry part of a plan: none for a hold or reduce, whose plan is the stop and levels for holders. */
const entryOf = (s: Signal) => (s.plan && s.plan.entryType !== "HOLDING" ? s.plan : null);

function signalRow(s: Signal): SignalRow {
  const p = s.plan;
  const e = entryOf(s);
  return {
    symbol: s.symbol, horizon: s.horizon, date: s.date, barDate: s.barDate, recommendation: s.recommendation, composite: s.composite, confidence: s.confidence,
    entryType: p?.entryType ?? null, entry: e?.entry ?? null, entryLow: e?.entryLow ?? null, entryHigh: e?.entryHigh ?? null, stop: p?.stop ?? null,
    target1: p?.target1 ?? null, target2: p?.target2 ?? null, rewardRisk1: p?.rewardRisk1 ?? null, rewardRisk2: p?.rewardRisk2 ?? null, regime: s.regime, detail: s,
  };
}

/** Whether a stored regime row differs from the recomputed one in a headline field. */
function regimeChanged(stored: RegimeSummary | undefined, r: RegimeReport): boolean {
  if (!stored) return true;
  const same = (a: number | null, b: number | null) => (a == null || b == null ? a === b : Math.abs(a - b) <= 1e-9);
  return !(
    stored.label === r.label && same(stored.score, r.score) && same(stored.trendScore, r.trend.score) && same(stored.breadthScore, r.breadth.score) &&
    stored.volatilityState === r.volatility.state && stored.leadership === r.leadership.state && stored.sessionsInRegime === r.sessionsInRegime &&
    stored.since === r.since
  );
}

function logEntry(s: Signal, prev: SignalState | null): SignalLogEntry {
  const before: SignalSnapshot | null = prev
    ? { recommendation: prev.recommendation as Recommendation, composite: prev.composite, components: prev.components as SignalSnapshot["components"], regime: prev.regime }
    : null;
  const p = s.plan;
  const e = entryOf(s);
  return {
    symbol: s.symbol, horizon: s.horizon, date: s.date, recommendation: s.recommendation, previous: prev?.recommendation ?? null, composite: s.composite,
    previousComposite: prev?.composite ?? null, confidence: s.confidence, reference: p?.reference ?? null, entryLow: e?.entryLow ?? null, entryHigh: e?.entryHigh ?? null,
    stop: p?.stop ?? null, target1: p?.target1 ?? null, target2: p?.target2 ?? null, entryType: e?.entryType ?? null, change: describeChange(before, s),
  };
}

export interface SignalSummary {
  /** Stocks per recommendation, per horizon. */
  counts: Record<Horizon, Partial<Record<Recommendation, number>>>;
  changes: number;
}

export function summarizeSignals(sigs: readonly Signal[], changes: readonly SignalLogEntry[]): SignalSummary {
  const counts: SignalSummary["counts"] = { SWING: {}, POSITIONAL: {}, INVESTMENT: {} };
  for (const s of sigs) counts[s.horizon][s.recommendation] = (counts[s.horizon][s.recommendation] ?? 0) + 1;
  return { counts, changes: changes.length };
}

function scoreRow(date: IsoDate, s: StockScore): StockScoreRow {
  const h = s.horizons;
  return {
    symbol: s.symbol, date, barDate: s.date, close: s.close, sector: s.sector, marketCapCategory: s.capCategory,
    swing: h.SWING.composite, swingStatus: h.SWING.status, positional: h.POSITIONAL.composite, positionalStatus: h.POSITIONAL.status,
    investment: h.INVESTMENT.composite, investmentStatus: h.INVESTMENT.status,
    technical: s.summary.technical, momentum: s.summary.momentum, fundamental: s.summary.fundamental, risk: s.summary.risk, riskLevel: s.risk.level,
    failedFilters: s.filters.filter((f) => f.status === "FAIL").map((f) => f.code),
    detail: s,
  };
}

export function summarizeScores(scores: readonly StockScore[]): ScoreSummary {
  const blank = () => ({ SCORED: 0, BLOCKED: 0, INSUFFICIENT_DATA: 0 });
  const status: ScoreSummary["status"] = { SWING: blank(), POSITIONAL: blank(), INVESTMENT: blank() };
  const failedFilters: Record<string, number> = {};
  for (const s of scores) {
    for (const h of ["SWING", "POSITIONAL", "INVESTMENT"] as const) status[h][s.horizons[h].status]++;
    for (const f of s.filters) if (f.status === "FAIL") failedFilters[f.code] = (failedFilters[f.code] ?? 0) + 1;
  }
  return { scored: scores.length, status, failedFilters };
}

function toRow(p: BreadthPoint): UniverseBreadthRow {
  const { date, traded, advances, declines, unchanged, with50, above50, with200, above200, with252, newHighs, newLows } = p;
  return { date, traded, advances, declines, unchanged, with50, above50, with200, above200, with252, newHighs, newLows };
}

function sectorRow(
  date: IsoDate,
  scheme: SectorStrengthRow["scheme"],
  s: SectorReport["sectors"][number],
  members: number | null,
  above50Pct: number | null,
  above200Pct: number | null,
): SectorStrengthRow {
  return {
    date, scheme, name: s.name, rank: s.rank, score: s.score, quadrant: s.quadrant, rsTrend: s.rsTrend, rsMomentum: s.rsMomentum,
    relative3m: s.relative["3M"], members, above50Pct, above200Pct, detail: s,
  };
}
