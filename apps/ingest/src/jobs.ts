import { addDays, addMonths, compareDates, istDate, type DataQualityIssue, type IsoDate } from "@fd/core";
import { NseHistoricalProvider, NseLiveProvider, ProviderResponseError, sessionsFromIndexBars, validateDailySeries, validateIndexSeries, type ToolCaller } from "@fd/data";
import {
  extendWatermark, finishRun, getWatermark, readCorporateActions, readIndexBars, recordIssues, startRun, upsertBreadth,
  upsertCorporateActions, upsertDailyBars, upsertIndexBars, upsertInstrumentsFromQuotes, upsertLiveIndices, upsertLiveQuotes,
  type Db,
} from "@fd/db";
import { BENCHMARK_INDEX } from "./indices.js";

export interface JobDeps {
  db: Db;
  bhavcopy: ToolCaller;
  live: ToolCaller;
  log?: (msg: string) => void;
  now?: () => Date;
}

export interface JobStats {
  runId: string;
  status: "SUCCEEDED" | "PARTIAL" | "FAILED";
  [k: string]: unknown;
}

const ingestIssue = (key: string, message: string): DataQualityIssue => ({
  entity: "INGESTION", key, date: null, code: "FETCH_FAILED", severity: "ERROR", message,
});

/** Runs `body` inside an ingestion run with lineage; per-item failures make the run PARTIAL, not FAILED. */
async function inRun(deps: JobDeps, kind: string, params: Record<string, unknown>, body: (runId: string, stats: Record<string, number>, issues: DataQualityIssue[]) => Promise<void>): Promise<JobStats> {
  const runId = await startRun(deps.db, kind, params);
  const stats: Record<string, number> = { failures: 0 };
  const issues: DataQualityIssue[] = [];
  try {
    await body(runId, stats, issues);
    await recordIssues(deps.db, runId, issues);
    const status = stats.failures! > 0 ? "PARTIAL" : "SUCCEEDED";
    await finishRun(deps.db, runId, status, { ...stats, issues: issues.length });
    return { runId, status, ...stats, issues: issues.length };
  } catch (err) {
    await recordIssues(deps.db, runId, issues).catch(() => undefined);
    await finishRun(deps.db, runId, "FAILED", stats, (err as Error).message);
    throw err;
  }
}

/** Ingests index history, incrementally per index, from `from` (or the last watermark) to the source's latest date. */
export async function ingestIndices(deps: JobDeps, indexNames: readonly string[], years: number): Promise<JobStats> {
  return inRun(deps, "indices", { indexNames, years }, async (runId, stats, issues) => {
    const hist = new NseHistoricalProvider(deps.bhavcopy, { ingestionRunId: runId, now: deps.now });
    const status = await hist.getCacheStatus();
    const wanted = maxDate(addMonths(status.to, -12 * years), status.from);
    stats.indices = 0;
    stats.bars = 0;
    for (const name of indexNames) {
      try {
        const wm = await getWatermark(deps.db, "index_bars", name);
        const ranges = missingRanges(wanted, status.to, wm?.earliestDate ?? null, wm?.latestDate ?? null);
        for (const [from, to] of ranges) {
          const bars = await hist.getIndexBars(name, from, to);
          if (bars.length === 0) {
            issues.push({ entity: "INDEX_BAR", key: name, date: null, code: "NO_DATA", severity: "WARNING", message: `No bars for ${from}..${to} (unknown index name or no history)` });
            continue;
          }
          const { clean, issues: vi } = validateIndexSeries(bars);
          issues.push(...vi);
          stats.bars += await upsertIndexBars(deps.db, clean);
          await extendWatermark(deps.db, "index_bars", name, clean[0]!.date, clean.at(-1)!.date);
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

/**
 * Ingests unadjusted daily bars + corporate actions for each symbol. Incremental: only date ranges outside
 * the stored watermark are fetched. Bars are validated against corporate actions and the session calendar
 * (derived from the benchmark index) before storage; issues are persisted with the run id.
 */
export async function ingestStockHistory(deps: JobDeps, symbols: readonly string[], years: number): Promise<JobStats> {
  return inRun(deps, "stock_history", { symbols: symbols.length <= 50 ? symbols : `${symbols.length} symbols`, years }, async (runId, stats, issues) => {
    const hist = new NseHistoricalProvider(deps.bhavcopy, { ingestionRunId: runId, now: deps.now });
    const status = await hist.getCacheStatus();
    const wanted = maxDate(addMonths(status.to, -12 * years), status.from);
    const sessions = sessionsFromIndexBars(await readIndexBars(deps.db, BENCHMARK_INDEX, wanted, status.to));
    if (sessions.length === 0) {
      issues.push({ entity: "INGESTION", key: BENCHMARK_INDEX, date: null, code: "NO_SESSION_CALENDAR", severity: "WARNING", message: "Benchmark index history not ingested; missing-session checks skipped. Run `ingest indices` first." });
    }
    stats.symbols = 0;
    stats.bars = 0;
    stats.corporateActions = 0;
    let i = 0;
    for (const symbol of symbols) {
      i++;
      try {
        const wm = await getWatermark(deps.db, "daily_bars", symbol);
        const ranges = missingRanges(wanted, status.to, wm?.earliestDate ?? null, wm?.latestDate ?? null);
        const caWm = await getWatermark(deps.db, "corporate_actions", symbol);
        const caCurrent = caWm?.earliestDate != null && caWm.latestDate != null && compareDates(caWm.earliestDate, wanted) <= 0 && compareDates(caWm.latestDate, status.to) >= 0;
        if (ranges.length === 0 && caCurrent) {
          stats.symbols++;
          continue;
        }
        // Corporate actions over the whole window, so new announcements are picked up. NSE's lookup fails
        // transiently at times; then the bars are still stored (they are unadjusted anyway), the gap is
        // logged, and the next run retries because the corporate-action watermark was not advanced.
        if (!caCurrent) {
          try {
            const ca = await hist.getCorporateActions(symbol, wanted, status.to);
            if (ca.warning) issues.push({ entity: "CORPORATE_ACTION", key: symbol, date: null, code: "CA_LIST_INCOMPLETE", severity: "WARNING", message: ca.warning });
            stats.corporateActions += await upsertCorporateActions(deps.db, ca.actions);
            if (!ca.warning) await extendWatermark(deps.db, "corporate_actions", symbol, wanted, status.to);
          } catch (err) {
            if (!(err instanceof ProviderResponseError)) throw err;
            stats.caUnavailable = (stats.caUnavailable ?? 0) + 1;
            issues.push({ entity: "CORPORATE_ACTION", key: symbol, date: null, code: "CA_UNAVAILABLE", severity: "WARNING", message: `${err.message} — jumps in this run may be flagged as unexplained; retried next run` });
          }
        }
        const actions = await readCorporateActions(deps.db, symbol);
        for (const [from, to] of ranges) {
          const bars = await hist.getDailyBars(symbol, from, to);
          if (bars.length === 0) {
            await extendWatermark(deps.db, "daily_bars", symbol, from, to);
            continue;
          }
          // validate per series (EQ, BE, …) since series changes break continuity
          const bySeries = new Map<string, typeof bars>();
          for (const b of bars) bySeries.set(b.series, [...(bySeries.get(b.series) ?? []), b]);
          for (const seriesBars of bySeries.values()) {
            const { clean, issues: vi } = validateDailySeries(seriesBars, actions, { sessions });
            issues.push(...vi);
            stats.bars += await upsertDailyBars(deps.db, clean);
          }
          // the watermark records the range QUERIED, so a stock listed after `from` is not re-queried every run
          await extendWatermark(deps.db, "daily_bars", symbol, from, to);
        }
        stats.symbols++;
        if (i % 25 === 0 || i === symbols.length) deps.log?.(`history ${i}/${symbols.length} (${symbol})`);
      } catch (err) {
        stats.failures!++;
        issues.push(ingestIssue(symbol, (err as Error).message));
        deps.log?.(`history ${symbol}: FAILED ${(err as Error).message}`);
        if (!(err instanceof ProviderResponseError) && stats.failures! >= 10 && stats.symbols === 0) {
          throw new Error(`Aborting: first ${stats.failures} symbols all failed (last: ${(err as Error).message})`);
        }
      }
    }
  });
}

/** Market breadth for every session in [from, to] that is in the benchmark calendar and not yet stored. */
export async function ingestBreadth(deps: JobDeps, from: IsoDate, to: IsoDate): Promise<JobStats> {
  return inRun(deps, "breadth", { from, to }, async (runId, stats, issues) => {
    const hist = new NseHistoricalProvider(deps.bhavcopy, { ingestionRunId: runId, now: deps.now });
    const sessions = sessionsFromIndexBars(await readIndexBars(deps.db, BENCHMARK_INDEX, from, to));
    const wm = await getWatermark(deps.db, "market_breadth", "NSE");
    stats.days = 0;
    for (const d of sessions) {
      if (wm?.earliestDate && wm.latestDate && compareDates(d, wm.earliestDate) >= 0 && compareDates(d, wm.latestDate) <= 0) continue;
      try {
        const b = await hist.getMarketBreadth(d);
        if (b.date !== d) {
          issues.push({ entity: "INGESTION", key: "market_breadth", date: d, code: "DATE_MISMATCH", severity: "WARNING", message: `Asked for ${d}, server returned ${b.date}` });
          continue;
        }
        await upsertBreadth(deps.db, [b]);
        await extendWatermark(deps.db, "market_breadth", "NSE", d, d);
        stats.days++;
      } catch (err) {
        stats.failures!++;
        issues.push(ingestIssue(`breadth:${d}`, (err as Error).message));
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
    const quotes = await live.listEquityUniverse();
    stats.quotes = await upsertLiveQuotes(deps.db, quotes);
    stats.instruments = await upsertInstrumentsFromQuotes(deps.db, quotes);
    deps.log?.(`live snapshot: ${values.length} indices, ${quotes.length} equities (as of ${istDate(new Date())} IST retrieval)`);
  });
}

// ---------- helpers ----------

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
