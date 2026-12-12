import { addDays, addMonths, compareDates, istDate, type CorporateAction, type DailyBar, type DataQualityIssue, type IsoDate } from "@fd/core";
import {
  createPublicFileFetcher, fetchClassification, isUnknownSymbolError, NseHistoricalProvider, NseLiveProvider, ProviderResponseError,
  sessionsFromIndexBars, validateDailySeries, validateIndexSeries, type FetchText, type ToolCaller,
} from "@fd/data";
import {
  applyClassification, databaseSizeBytes, extendWatermark, finishRun, getWatermark, readCorporateActions, readIndexBars, readLastDailyBarBefore,
  recordIssues, startRun, upsertBreadth, upsertCorporateActions, upsertDailyBars, upsertIndexBars, upsertInstrumentsFromQuotes,
  upsertLiveIndices, upsertLiveQuotes, type Db,
} from "@fd/db";
import { BENCHMARK_INDEX } from "./indices.js";

/**
 * Limits shared by the jobs of one invocation. A job checks them before each unit of work (an index, a symbol,
 * a day) and stops cleanly when one is reached: the unit in flight finishes, watermarks stay exact, and the
 * next run resumes where this one stopped.
 */
export interface Budget {
  /** Epoch milliseconds after which no new unit starts. */
  deadline?: number;
  /** No new unit starts once the database is at least this large (keeps a hosted plan under its storage cap). */
  maxDbBytes?: number;
}

export interface JobDeps {
  db: Db;
  bhavcopy: ToolCaller;
  live: ToolCaller;
  log?: (msg: string) => void;
  now?: () => Date;
  budget?: Budget;
  /** Downloads public files (classification); tests pass a fake. */
  fetchText?: FetchText;
}

export type StopReason = "TIME_BUDGET_REACHED" | "STORAGE_BUDGET_REACHED" | "SOURCE_UNAVAILABLE";

export interface RunMeta {
  stopReason?: StopReason;
}

export interface JobStats {
  runId: string;
  status: "SUCCEEDED" | "PARTIAL" | "FAILED";
  [k: string]: unknown;
}

const ingestIssue = (key: string, message: string): DataQualityIssue => ({
  entity: "INGESTION", key, date: null, code: "FETCH_FAILED", severity: "ERROR", message,
});

/**
 * Runs `body` inside an ingestion run with lineage. Per-item failures, or stopping early at a budget, make the
 * run PARTIAL (with `remaining` and `stopReason` in its stats), not FAILED.
 */
export async function inRun(
  deps: JobDeps,
  kind: string,
  params: Record<string, unknown>,
  body: (runId: string, stats: Record<string, number>, issues: DataQualityIssue[], meta: RunMeta) => Promise<void>,
): Promise<JobStats> {
  const runId = await startRun(deps.db, kind, params, deps.now?.().toISOString());
  const stats: Record<string, number> = { failures: 0 };
  const issues: DataQualityIssue[] = [];
  const meta: RunMeta = {};
  try {
    await body(runId, stats, issues, meta);
    await recordIssues(deps.db, runId, issues);
    const status = stats.failures! > 0 || meta.stopReason ? "PARTIAL" : "SUCCEEDED";
    const out = { ...stats, issues: issues.length, ...(meta.stopReason ? { stopReason: meta.stopReason } : {}) };
    await finishRun(deps.db, runId, status, out);
    return { runId, status, ...out };
  } catch (err) {
    await recordIssues(deps.db, runId, issues).catch(() => undefined);
    await finishRun(deps.db, runId, "FAILED", stats, (err as Error).message);
    throw err;
  }
}

/** A first bar more than this many days after the requested start means the source's history begins later. */
const HISTORY_START_SLACK_DAYS = 10;

/** Ingests index history, incrementally per index, from `from` (or the last watermark) to the source's latest date. */
export async function ingestIndices(deps: JobDeps, indexNames: readonly string[], years: number): Promise<JobStats> {
  return inRun(deps, "indices", { indexNames, years }, async (runId, stats, issues, meta) => {
    const hist = new NseHistoricalProvider(deps.bhavcopy, { ingestionRunId: runId, now: deps.now });
    const status = await hist.getCacheStatus();
    const wanted = maxDate(addMonths(status.to, -12 * years), status.from);
    stats.indices = 0;
    stats.bars = 0;
    for (let n = 0; n < indexNames.length; n++) {
      const name = indexNames[n]!;
      const stop = await budgetStop(deps, n);
      if (stop) {
        markStopped(deps, "indices", meta, stats, stop, indexNames.length - n, indexNames.length);
        break;
      }
      try {
        const wm = await getWatermark(deps.db, "index_bars", name);
        const ranges = missingRanges(wanted, status.to, wm?.earliestDate ?? null, wm?.latestDate ?? null);
        for (const [from, to] of ranges) {
          const bars = await hist.getIndexBars(name, from, to);
          const older = wm?.earliestDate != null && compareDates(to, wm.earliestDate) < 0;
          if (bars.length === 0) {
            // Before the stored history of a known index: the source holds nothing earlier, so the range is
            // recorded as covered and not asked again. Otherwise (a new or misspelt name, or a newer session the
            // source has not published yet) it is retried next run.
            if (older) await extendWatermark(deps.db, "index_bars", name, from, to);
            else issues.push({ entity: "INDEX_BAR", key: name, date: null, code: "NO_DATA", severity: "WARNING", message: `No bars for ${from}..${to} (unknown index name or no history)` });
            continue;
          }
          const { clean, issues: vi } = validateIndexSeries(bars);
          issues.push(...vi);
          if (clean.length === 0) continue;
          stats.bars += await upsertIndexBars(deps.db, clean);
          const first = clean[0]!.date;
          if (compareDates(first, addDays(from, HISTORY_START_SLACK_DAYS)) > 0) {
            issues.push({ entity: "INDEX_BAR", key: name, date: first, code: "HISTORY_STARTS_LATER", severity: "INFO", message: `The source's history for this index starts ${first}; nothing earlier (asked from ${from})` });
          }
          // the walk reached `from` or the start of the source's history, so everything from `from` is covered;
          // the newer end stays at the last bar, so a session the source publishes late is fetched next run
          await extendWatermark(deps.db, "index_bars", name, from, clean.at(-1)!.date);
        }
        stats.indices++;
        deps.log?.(`index ${name}: ok`);
      } catch (err) {
        stats.failures!++;
        issues.push(ingestIssue(name, (err as Error).message));
        deps.log?.(`index ${name}: FAILED ${(err as Error).message}`);
      }
    }
  });
}

export interface StockHistoryOptions {
  /** Corporate actions are re-fetched once the stored list is older than this many days (default 7). */
  caRefreshDays?: number;
  /**
   * A close-to-close move larger than this in newly fetched bars (including the step from the last stored
   * bar) triggers an immediate corporate-action re-fetch before validation (default 0.08: a 1:10 bonus moves 9.1%).
   */
  caCheckMove?: number;
}

/**
 * Ingests unadjusted daily bars + corporate actions for each symbol. Incremental: only date ranges outside
 * the stored watermark are fetched. Bars are validated against corporate actions, the session calendar
 * (derived from the benchmark index) and, for an append, the last stored bar, before storage; issues are
 * persisted with the run id. Symbols are processed in the order given (callers pass the most liquid first).
 */
export async function ingestStockHistory(deps: JobDeps, symbols: readonly string[], years: number, opts: StockHistoryOptions = {}): Promise<JobStats> {
  const caRefreshDays = opts.caRefreshDays ?? 7;
  const caCheckMove = opts.caCheckMove ?? 0.08;
  return inRun(deps, "stock_history", { symbols: symbols.length <= 50 ? symbols : `${symbols.length} symbols`, years }, async (runId, stats, issues, meta) => {
    const hist = new NseHistoricalProvider(deps.bhavcopy, { ingestionRunId: runId, now: deps.now });
    const status = await hist.getCacheStatus();
    const wanted = maxDate(addMonths(status.to, -12 * years), status.from);
    const caFreshFrom = addDays(status.to, -caRefreshDays);
    const sessions = sessionsFromIndexBars(await readIndexBars(deps.db, BENCHMARK_INDEX, wanted, status.to));
    if (sessions.length === 0) {
      issues.push({ entity: "INGESTION", key: BENCHMARK_INDEX, date: null, code: "NO_SESSION_CALENDAR", severity: "WARNING", message: "Benchmark index history not ingested; missing-session checks skipped. Run `ingest indices` first." });
    }
    stats.symbols = 0;
    stats.bars = 0;
    stats.corporateActions = 0;
    let consecutiveFailures = 0;
    for (let i = 0; i < symbols.length; i++) {
      const symbol = symbols[i]!;
      const stop = await budgetStop(deps, i);
      if (stop) {
        markStopped(deps, "history", meta, stats, stop, symbols.length - i, symbols.length);
        break;
      }
      try {
        const wm = await getWatermark(deps.db, "daily_bars", symbol);
        const ranges = missingRanges(wanted, status.to, wm?.earliestDate ?? null, wm?.latestDate ?? null);
        const caWm = await getWatermark(deps.db, "corporate_actions", symbol);
        const caFresh = caWm?.earliestDate != null && caWm.latestDate != null && compareDates(caWm.earliestDate, wanted) <= 0 && compareDates(caWm.latestDate, caFreshFrom) >= 0;
        if (ranges.length === 0 && caFresh) {
          stats.symbols++;
          consecutiveFailures = 0;
          continue;
        }
        // Corporate actions over the whole window, so new announcements are picked up. NSE's lookup fails
        // transiently at times; then the bars are still stored (they are unadjusted anyway), the gap is
        // logged, and the next run retries because the corporate-action watermark was not advanced.
        let caFetched = false;
        const refreshCorporateActions = async () => {
          caFetched = true;
          try {
            const ca = await hist.getCorporateActions(symbol, wanted, status.to);
            if (ca.warning) issues.push({ entity: "CORPORATE_ACTION", key: symbol, date: null, code: "CA_LIST_INCOMPLETE", severity: "WARNING", message: ca.warning });
            stats.corporateActions! += await upsertCorporateActions(deps.db, ca.actions);
            if (!ca.warning) await extendWatermark(deps.db, "corporate_actions", symbol, wanted, status.to);
          } catch (err) {
            if (!(err instanceof ProviderResponseError)) throw err;
            stats.caUnavailable = (stats.caUnavailable ?? 0) + 1;
            issues.push({ entity: "CORPORATE_ACTION", key: symbol, date: null, code: "CA_UNAVAILABLE", severity: "WARNING", message: `${err.message} — jumps in this run may be flagged as unexplained; retried next run` });
          }
        };
        if (!caFresh) await refreshCorporateActions();

        // Fetch every missing range first, so that a split or bonus visible in the new bars can be looked up
        // before anything is validated or stored.
        // A range older than the stored bars may lie wholly before the symbol's history in the source (a listing
        // or rename after `wanted`); `listed` makes that an empty answer rather than an unknown symbol.
        const batches: Array<{ from: IsoDate; to: IsoDate; bars: DailyBar[] }> = [];
        for (const [from, to] of ranges) {
          const older = wm?.earliestDate != null && compareDates(to, wm.earliestDate) < 0;
          batches.push({ from, to, bars: await hist.getDailyBars(symbol, from, to, { listed: older }) });
        }
        const oldest = batches.find((b) => b.from === wanted);
        const firstBar = oldest?.bars[0]?.date ?? null;
        if (firstBar && compareDates(firstBar, addDays(wanted, HISTORY_START_SLACK_DAYS)) > 0) {
          issues.push({ entity: "DAILY_BAR", key: symbol, date: firstBar, code: "HISTORY_STARTS_LATER", severity: "INFO", message: `The source's history for ${symbol} starts ${firstBar} (a listing, a rename or a long suspension); nothing earlier (asked from ${wanted})` });
        }

        // Validate per series (EQ, BE, …) since a series change breaks continuity. An append is checked against
        // the last stored bar, so even a one-bar daily update is compared with the previous session.
        const validate = async (actions: readonly CorporateAction[]) => {
          const results: Array<{ clean: DailyBar[]; issues: DataQualityIssue[] }> = [];
          let move = 0;
          for (const b of batches) {
            const isAppend = wm?.latestDate != null && compareDates(b.from, wm.latestDate) > 0;
            for (const seriesBars of groupBySeries(b.bars)) {
              const context = isAppend ? await readLastDailyBarBefore(deps.db, symbol, seriesBars[0]!.series, b.from) : null;
              const r = validateDailySeries(seriesBars, actions, { sessions, context });
              move = Math.max(move, largestMove(r.clean, context));
              results.push(r);
            }
          }
          return { results, move };
        };
        let checked = await validate(await readCorporateActions(deps.db, symbol));
        if (!caFetched && checked.move > caCheckMove) {
          stats.caRefreshedOnMove = (stats.caRefreshedOnMove ?? 0) + 1;
          await refreshCorporateActions();
          checked = await validate(await readCorporateActions(deps.db, symbol));
        }
        for (const r of checked.results) {
          issues.push(...r.issues);
          stats.bars! += await upsertDailyBars(deps.db, r.clean);
        }
        // the watermark records the range QUERIED, so a stock listed after `from` is not re-queried every run
        for (const b of batches) await extendWatermark(deps.db, "daily_bars", symbol, b.from, b.to);
        stats.symbols++;
        consecutiveFailures = 0;
        if ((i + 1) % 25 === 0 || i + 1 === symbols.length) deps.log?.(`history ${i + 1}/${symbols.length} (${symbol})`);
      } catch (err) {
        if (isUnknownSymbolError(err)) {
          // listed in the live feed but not (yet) in the history server: noted, retried next run, not a failure
          stats.notInSource = (stats.notInSource ?? 0) + 1;
          consecutiveFailures = 0;
          issues.push({ entity: "INGESTION", key: symbol, date: null, code: "SYMBOL_NOT_IN_HISTORY_SOURCE", severity: "INFO", message: (err as Error).message });
          continue;
        }
        stats.failures!++;
        consecutiveFailures++;
        issues.push(ingestIssue(symbol, (err as Error).message));
        deps.log?.(`history ${symbol}: FAILED ${(err as Error).message}`);
        if (!(err instanceof ProviderResponseError) && stats.failures! >= 10 && stats.symbols === 0) {
          throw new Error(`Aborting: first ${stats.failures} symbols all failed (last: ${(err as Error).message})`);
        }
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          markStopped(deps, "history", meta, stats, "SOURCE_UNAVAILABLE", symbols.length - i - 1, symbols.length);
          break;
        }
      }
    }
  });
}

/**
 * Market breadth for every session in [from, to] that is in the benchmark calendar and not yet stored.
 * The watermark is one contiguous range, so it only grows from its edges: sessions after it are fetched oldest
 * first, sessions before it newest first (the most recent history is complete first), and it is extended on
 * success only. A failed day between two successes stays a logged gap; failures at the end are retried next run.
 */
export async function ingestBreadth(deps: JobDeps, from: IsoDate, to: IsoDate): Promise<JobStats> {
  return inRun(deps, "breadth", { from, to }, async (runId, stats, issues, meta) => {
    const hist = new NseHistoricalProvider(deps.bhavcopy, { ingestionRunId: runId, now: deps.now });
    const sessions = sessionsFromIndexBars(await readIndexBars(deps.db, BENCHMARK_INDEX, from, to));
    const wm = await getWatermark(deps.db, "market_breadth", "NSE");
    const lo = wm?.earliestDate ?? null;
    const hi = wm?.latestDate ?? null;
    const newer = lo && hi ? sessions.filter((d) => compareDates(d, hi) > 0) : [];
    const older = (lo && hi ? sessions.filter((d) => compareDates(d, lo) < 0) : sessions).slice().reverse();
    const queue = [...newer, ...older];
    stats.days = 0;
    let consecutiveFailures = 0;
    for (let i = 0; i < queue.length; i++) {
      const d = queue[i]!;
      const stop = await budgetStop(deps, i);
      if (stop) {
        markStopped(deps, "breadth", meta, stats, stop, queue.length - i, queue.length);
        break;
      }
      try {
        const b = await hist.getMarketBreadth(d);
        consecutiveFailures = 0;
        if (b.date !== d) {
          issues.push({ entity: "INGESTION", key: "market_breadth", date: d, code: "DATE_MISMATCH", severity: "WARNING", message: `Asked for ${d}, server returned ${b.date}` });
          continue;
        }
        await upsertBreadth(deps.db, [b]);
        await extendWatermark(deps.db, "market_breadth", "NSE", d, d);
        stats.days++;
      } catch (err) {
        stats.failures!++;
        consecutiveFailures++;
        issues.push(ingestIssue(`breadth:${d}`, (err as Error).message));
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          markStopped(deps, "breadth", meta, stats, "SOURCE_UNAVAILABLE", queue.length - i - 1, queue.length);
          break;
        }
      }
    }
  });
}

/** Snapshot of the delayed live feed: all index values and the mainboard equity universe (registers instruments). */
export async function ingestLiveSnapshot(deps: JobDeps): Promise<JobStats> {
  return inRun(deps, "live_snapshot", {}, async (runId, stats, issues) => {
    const live = new NseLiveProvider(deps.live, { ingestionRunId: runId, now: deps.now });
    const { values, warning } = await live.getLiveIndices("");
    if (warning) issues.push({ entity: "LIVE_QUOTE", key: "indices", date: null, code: "FEED_WARNING", severity: "WARNING", message: warning });
    stats.indices = await upsertLiveIndices(deps.db, values);
    const { quotes, unpriced } = await live.listEquityUniverse();
    stats.quotes = await upsertLiveQuotes(deps.db, quotes);
    // A stock listed without a traded price is still registered; its stored quote (with its own time) is kept.
    stats.instruments = await upsertInstrumentsFromQuotes(deps.db, [...quotes, ...unpriced]);
    if (unpriced.length) {
      stats.unpriced = unpriced.length;
      const names = unpriced.slice(0, 20).map((u) => u.symbol).join(", ") + (unpriced.length > 20 ? ", …" : "");
      issues.push({
        entity: "LIVE_QUOTE", key: "unpriced", date: null, code: "NO_TRADED_PRICE", severity: "WARNING",
        message: `${unpriced.length} listed stocks came without a traded price; no quote stored for them this time: ${names}`,
      });
    }
    deps.log?.(`live snapshot: ${values.length} indices, ${quotes.length} equities with a price, ${unpriced.length} without (as of ${istDate(new Date())} IST retrieval)`);
  });
}

/**
 * Stock classification from NSE's public files (index constituent lists and the equity list): NSE sector,
 * size category from index membership, name, ISIN and series. Stored as dated history; a file in an unexpected
 * format fails the run and leaves the previous classification in place.
 */
export async function ingestClassification(deps: JobDeps): Promise<JobStats> {
  return inRun(deps, "classification", {}, async (runId, stats, issues) => {
    const snap = await fetchClassification(deps.fetchText ?? createPublicFileFetcher(), { now: deps.now, ingestionRunId: runId });
    issues.push(...snap.issues);
    const applied = await applyClassification(deps.db, snap.asOf, snap.stocks, snap.provenance);
    stats.stocks = snap.stocks.length;
    stats.added = applied.added;
    stats.changed = applied.changed;
    stats.unchanged = applied.unchanged;
    stats.delisted = applied.delisted;
    if (applied.delistingSkipped) {
      issues.push({
        entity: "CLASSIFICATION", key: "delisting", date: snap.asOf, code: "DELISTING_SKIPPED", severity: "WARNING",
        message: `The download has ${snap.stocks.length} stocks, under 90% of those listed before: none marked delisted this time`,
      });
    }
    const n = (c: string) => snap.stocks.filter((x) => x.marketCapCategory === c).length;
    deps.log?.(`classification ${snap.asOf}: ${snap.stocks.length} stocks (large ${n("LARGE")}, mid ${n("MID")}, small ${n("SMALL")}, micro ${n("MICRO")}); ${applied.added} new, ${applied.changed} changed, ${applied.delisted} delisted`);
  });
}

// ---------- helpers ----------

/** Whether a new unit of work must not start. The size check is a query, so it runs on every `every`-th unit. */
export async function budgetStop(deps: JobDeps, unit: number, every = 25): Promise<StopReason | null> {
  const b = deps.budget;
  if (!b) return null;
  if (b.deadline != null && Date.now() >= b.deadline) return "TIME_BUDGET_REACHED";
  if (b.maxDbBytes != null && unit % every === 0 && (await databaseSizeBytes(deps.db)) >= b.maxDbBytes) return "STORAGE_BUDGET_REACHED";
  return null;
}

export function markStopped(deps: JobDeps, kind: string, meta: RunMeta, stats: Record<string, number>, reason: StopReason, remaining: number, total: number) {
  meta.stopReason = reason;
  stats.remaining = remaining;
  const why = { TIME_BUDGET_REACHED: "time budget reached", STORAGE_BUDGET_REACHED: "database storage budget reached", SOURCE_UNAVAILABLE: "source failing repeatedly" }[reason];
  deps.log?.(`${kind}: stopped (${why}) with ${remaining} of ${total} left; the next run resumes there`);
}

/** Consecutive failures after which a job stops instead of logging the same outage for every remaining item. */
const MAX_CONSECUTIVE_FAILURES = 20;

function groupBySeries(bars: readonly DailyBar[]): DailyBar[][] {
  const m = new Map<string, DailyBar[]>();
  for (const b of bars) {
    const list = m.get(b.series);
    if (list) list.push(b);
    else m.set(b.series, [b]);
  }
  return [...m.values()];
}

/** Largest absolute close-to-close move in `bars`, including the step from `context` to the first bar. */
function largestMove(bars: readonly DailyBar[], context: DailyBar | null): number {
  const seq = context ? [context, ...bars] : bars;
  let max = 0;
  for (let i = 1; i < seq.length; i++) max = Math.max(max, Math.abs(seq[i]!.close / seq[i - 1]!.close - 1));
  return max;
}

function maxDate(a: IsoDate, b: IsoDate): IsoDate {
  return compareDates(a, b) >= 0 ? a : b;
}

/**
 * Date ranges in [wantFrom, wantTo] not covered by the stored [haveFrom, haveTo] range.
 * Returns at most two ranges: older history to backfill, and newer days to append.
 */
export function missingRanges(wantFrom: IsoDate, wantTo: IsoDate, haveFrom: IsoDate | null, haveTo: IsoDate | null): Array<[IsoDate, IsoDate]> {
  if (compareDates(wantFrom, wantTo) > 0) return [];
  if (!haveFrom || !haveTo) return [[wantFrom, wantTo]];
  const out: Array<[IsoDate, IsoDate]> = [];
  if (compareDates(wantFrom, haveFrom) < 0) out.push([wantFrom, addDays(haveFrom, -1)]);
  if (compareDates(haveTo, wantTo) < 0) out.push([addDays(haveTo, 1), wantTo]);
  return out;
}
