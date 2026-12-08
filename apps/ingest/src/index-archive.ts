/**
 * Index history older than the bhavcopy MCP's two-year window, from NSE's daily index files
 * (`ind_close_all_DDMMYYYY.csv`, see @fd/data index-archive), for the tracked indices (Phase 6b: backtests over
 * more than one year need the market regime, which needs Nifty 50's history).
 *
 * - One file per session, fetched politely (one request a second by default) from NSE's archive server.
 * - Walks back from the start of the MCP's history (with ten days of overlap) to `years` ago, and resumes where it
 *   stopped: the watermark ("index_archive", "ind_close_all") holds the dates visited, one contiguous range.
 * - Bars already stored are kept (the MCP stays the primary source). On overlapping dates the two closes are
 *   compared and a difference is reported.
 * - Weekdays are visited, and weekend dates on which stocks traded (special sessions). A date without a file is a
 *   holiday, unless stocks traded that day: then the missing file is reported.
 * - A date inside the visited range on which stocks traded but Nifty 50 has no bar (its file was missing, or could
 *   not be read before) is fetched again on every run, first.
 */
import { addDays, addMonths, compareDates, istDate, type IndexBar, type IsoDate } from "@fd/core";
import { createPublicFileFetcher, fetchIndexCloseFile, indexNameKey, IndexArchiveFormatError, parseIndexCloseFile, validateIndexSeries } from "@fd/data";
import { earliestIndexBarDate, extendWatermark, getWatermark, readIndexCloses, stockBarCountsByDate, upsertIndexBars } from "@fd/db";
import { BENCHMARK_INDEX, DEFAULT_INDICES } from "./indices.js";
import { budgetStop, inRun, markStopped, type JobDeps, type JobStats } from "./jobs.js";

export const ARCHIVE_WATERMARK = ["index_archive", "ind_close_all"] as const;
/** Days of overlap with the MCP's history, to compare the two sources. */
const OVERLAP_DAYS = 10;
/** A close differing by more than this fraction between the two sources is reported. */
const CLOSE_TOLERANCE = 1e-4;
const MAX_CONSECUTIVE_FAILURES = 5;

export interface IndexArchiveOptions {
  /** Oldest session to load (default: `years` before today). */
  from?: IsoDate;
  /** Newest session to load (default: ten days after the first Nifty 50 bar from the MCP; yesterday without one). */
  to?: IsoDate;
  /** Years of history (default 6). */
  years?: number;
  /** Indices to keep (default: the tracked indices). */
  indexNames?: readonly string[];
  /** Visit every date in the range again, ignoring the watermark. */
  force?: boolean;
  /** Least time between two downloads, ms (default 1000). */
  minIntervalMs?: number;
  /** A date with at least this many stored stock bars was a session (default 100). */
  sessionMinStocks?: number;
  sleep?: (ms: number) => Promise<void>;
}

const isWeekend = (d: IsoDate) => {
  const day = new Date(`${d}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
};

/** The dates from `a` to `b` (inclusive, either order), stepping one day. */
function days(a: IsoDate, b: IsoDate): IsoDate[] {
  const out: IsoDate[] = [];
  const step = compareDates(a, b) <= 0 ? 1 : -1;
  for (let d = a; step > 0 ? compareDates(d, b) <= 0 : compareDates(d, b) >= 0; d = addDays(d, step)) out.push(d);
  return out;
}

export async function ingestIndexArchive(deps: JobDeps, opts: IndexArchiveOptions = {}): Promise<JobStats> {
  const today = istDate((deps.now ?? (() => new Date()))());
  const years = Math.max(1, Math.min(25, opts.years ?? 6));
  const names = opts.indexNames ?? DEFAULT_INDICES;
  return inRun(deps, "index-archive", { ...opts, sleep: undefined, years }, async (runId, stats, issues, meta) => {
    const { db } = deps;
    const fetchText = deps.fetchText ?? createPublicFileFetcher();
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const minInterval = opts.minIntervalMs ?? 1000;
    const sessionMin = opts.sessionMinStocks ?? 100;

    const mcpStart = await earliestIndexBarDate(db, BENCHMARK_INDEX, "NSE_BHAVCOPY_MCP");
    const yesterday = addDays(today, -1);
    let to = opts.to ?? (mcpStart ? addDays(mcpStart, OVERLAP_DAYS) : yesterday);
    if (compareDates(to, yesterday) > 0) to = yesterday;
    const from = opts.from ?? addMonths(today, -12 * years);
    if (compareDates(from, to) > 0) return;

    // Dates to visit, in order, each with the watermark range it completes.
    const wm = opts.force ? null : await getWatermark(db, ...ARCHIVE_WATERMARK);
    const plan: Array<{ date: IsoDate; covered: [IsoDate, IsoDate] | null }> = [];
    if (opts.force) for (const d of days(to, from)) plan.push({ date: d, covered: null });
    else if (!wm?.earliestDate || !wm.latestDate) for (const d of days(to, from)) plan.push({ date: d, covered: [d, to] });
    else {
      const lo = wm.earliestDate;
      const hi = wm.latestDate;
      // newer dates first, ascending from the end of the visited range; then older ones, descending from its start
      if (compareDates(hi, to) < 0) for (const d of days(addDays(hi, 1) > from ? addDays(hi, 1) : from, to)) plan.push({ date: d, covered: [lo, d] });
      if (compareDates(lo, from) > 0) for (const d of days(addDays(lo, -1) < to ? addDays(lo, -1) : to, from)) plan.push({ date: d, covered: [d, hi] });
    }
    const sessions = await stockBarCountsByDate(db, from, to);
    // Sessions inside the visited range without a Nifty 50 bar: fetched again (a format read now, a file published late).
    const holes: Array<{ date: IsoDate; covered: null }> = [];
    if (wm?.earliestDate && wm.latestDate) {
      const lo = compareDates(wm.earliestDate, from) > 0 ? wm.earliestDate : from;
      const hi = compareDates(wm.latestDate, to) < 0 ? wm.latestDate : to;
      if (compareDates(lo, hi) <= 0) {
        const bench = await readIndexCloses(db, [BENCHMARK_INDEX], lo, hi); // one index: a small read
        for (const d of days(lo, hi)) if ((sessions.get(d) ?? 0) >= sessionMin && !bench.has(`${BENCHMARK_INDEX}|${d}`)) holes.push({ date: d, covered: null });
      }
    }
    const visits = [...holes, ...plan.filter((p) => !isWeekend(p.date) || (sessions.get(p.date) ?? 0) >= sessionMin)];
    stats.dates = visits.length;
    stats.holes = holes.length;
    stats.files = 0;
    stats.missing = 0;
    stats.bars = 0;
    stats.compared = 0;
    stats.mismatched = 0;
    if (!visits.length) return;

    const byKey = new Map(names.map((n) => [indexNameKey(n), n]));
    const wanted = (name: string) => byKey.get(indexNameKey(name)) ?? null;
    const existing = await readIndexCloses(db, names, from, to);
    const noVolume = new Map<string, number>();
    const seen = new Set<string>();
    let lastRequest = 0;
    let consecutive = 0;

    for (let n = 0; n < visits.length; n++) {
      const { date, covered } = visits[n]!;
      const stop = await budgetStop(deps, n);
      if (stop) {
        markStopped(deps, "index-archive", meta, stats, stop, visits.length - n, visits.length);
        return;
      }
      const wait = lastRequest + minInterval - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequest = Date.now();

      let got: Awaited<ReturnType<typeof fetchIndexCloseFile>>;
      try {
        got = await fetchIndexCloseFile(fetchText, date);
        consecutive = 0;
      } catch (err) {
        stats.failures!++;
        issues.push({ entity: "INDEX_BAR", key: "ind_close_all", date, code: "ARCHIVE_DOWNLOAD_FAILED", severity: "ERROR", message: (err as Error).message });
        // the visited range must stay contiguous: stop here, the next run starts again from this date
        if (++consecutive >= MAX_CONSECUTIVE_FAILURES || covered) {
          markStopped(deps, "index-archive", meta, stats, "SOURCE_UNAVAILABLE", visits.length - n, visits.length);
          return;
        }
        continue;
      }

      if (!got) {
        stats.missing++;
        const stocks = sessions.get(date) ?? 0;
        if (stocks >= sessionMin) {
          issues.push({
            entity: "INDEX_BAR", key: "ind_close_all", date, code: "ARCHIVE_FILE_MISSING", severity: "WARNING",
            message: `No index file on NSE's archive for ${date}, though ${stocks} stock bars are stored for it`,
          });
        }
      } else {
        let bars: IndexBar[];
        try {
          bars = parseIndexCloseFile(got.url.split("/").pop()!, got.text, { date, retrievedAt: new Date().toISOString(), ingestionRunId: runId, wanted }, issues);
        } catch (err) {
          if (!(err instanceof IndexArchiveFormatError)) throw err;
          // A changed format must not be read blindly: stop, keep what was loaded, and report it.
          issues.push({ entity: "INDEX_BAR", key: "ind_close_all", date, code: "ARCHIVE_FORMAT", severity: "ERROR", message: err.message });
          stats.failures!++;
          markStopped(deps, "index-archive", meta, stats, "SOURCE_UNAVAILABLE", visits.length - n, visits.length);
          return;
        }
        stats.files++;
        const fresh: IndexBar[] = [];
        for (const bar of bars) {
          seen.add(bar.indexName);
          const { clean, issues: vi } = validateIndexSeries([bar]);
          for (const i of vi) {
            if (i.code === "VOLUME_NOT_PUBLISHED") noVolume.set(bar.indexName, (noVolume.get(bar.indexName) ?? 0) + 1);
            else issues.push(i);
          }
          if (!clean.length) continue;
          const stored = existing.get(`${bar.indexName}|${date}`);
          if (stored == null) {
            fresh.push(bar);
            continue;
          }
          stats.compared++;
          if (Math.abs(bar.close / stored - 1) > CLOSE_TOLERANCE) {
            stats.mismatched++;
            issues.push({
              entity: "INDEX_BAR", key: bar.indexName, date, code: "ARCHIVE_MISMATCH", severity: "WARNING",
              message: `Close ${bar.close} in NSE's index file vs ${stored} stored (kept)`,
            });
          }
        }
        if (fresh.length) stats.bars += await upsertIndexBars(db, fresh);
      }
      if (covered) await extendWatermark(db, ...ARCHIVE_WATERMARK, covered[0], covered[1]);
    }
    if (opts.force) await extendWatermark(db, ...ARCHIVE_WATERMARK, from, to);

    for (const [name, count] of noVolume) {
      issues.push({ entity: "INDEX_BAR", key: name, date: null, code: "VOLUME_NOT_PUBLISHED", severity: "INFO", message: `No volume or turnover on ${count} session(s) of NSE's index files` });
    }
    if (stats.files > 0) {
      for (const name of names.filter((x) => !seen.has(x))) {
        issues.push({ entity: "INDEX_BAR", key: name, date: null, code: "ARCHIVE_NO_ROWS", severity: "INFO", message: `Not in NSE's index files between ${from} and ${to} (launched later, or named differently)` });
      }
    }
  });
}

