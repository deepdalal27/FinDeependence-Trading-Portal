/**
 * The point-in-time stock universe for backtests (Phase 6d), from NSE's daily bhavcopy archive (see @fd/data
 * bhavcopy-archive): for every session, every equity share that traded on NSE that day, including stocks since
 * delisted or merged away. A renamed stock's rows are put under the symbol it trades under today (NSE's list of
 * symbol changes), so its history does not break at the rename.
 *
 * - Downloaded files are kept in a cache directory (the backtest workflow keeps it between runs), so each session's
 *   file is downloaded once. A cached file that no longer reads is downloaded again.
 * - A session without a file is reported; its stocks simply have no bar that day.
 * - Prices are as published (unadjusted). `ensureCorporateActions` makes sure the split and bonus history of every
 *   stock is stored for the whole span of its bars, so they can be adjusted on read as everywhere else.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DataQualityIssue, IsoDate } from "@fd/core";
import {
  BhavcopyArchiveFormatError, bhavcopyArchiveFile, createPublicBinaryFetcher, createPublicFileFetcher, fetchBhavcopyArchive, NseHistoricalProvider, parseBhavcopyArchive,
  parseSymbolChanges, symbolResolver, SYMBOL_CHANGE_URLS, unzipBhavcopyArchive, type FetchBytes, type FetchText, type SymbolChange,
} from "@fd/data";
import { EQUITY_SERIES, extendWatermark, readWatermarks, upsertCorporateActions, type LeanBar } from "@fd/db";
import type { JobDeps } from "./jobs.js";

export interface ArchiveUniverseOptions {
  /** The sessions to read (the benchmark's calendar), oldest first. */
  sessions: readonly IsoDate[];
  /** Directory where downloaded files are kept between runs (null: kept nowhere). */
  cacheDir?: string | null;
  fetchBytes?: FetchBytes;
  fetchText?: FetchText;
  /** Least time between two downloads, ms (default 300). */
  minIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string) => void;
}

export interface ArchiveStock {
  /** The symbol it trades under today, or the last one it traded under. */
  symbol: string;
  /** Its ISIN on its latest session. */
  isin: string;
  /** Unadjusted, oldest first, one per session (EQ preferred to BE to BZ on a session with two). */
  bars: LeanBar[];
  /** Older symbols some of its rows were published under. */
  formerSymbols: string[];
}

export interface ArchiveUniverseStats {
  sessions: number;
  files: number;
  downloaded: number;
  fromCache: number;
  /** Sessions of the calendar without a file. */
  missing: number;
  rows: number;
  stocks: number;
  /** Rows published under an older symbol, put under the current one. */
  renamedRows: number;
  /** Rows of other instruments (SME, ETFs, bonds, …) and of equities without a trade, not read. */
  otherRows: number;
  untraded: number;
  symbolChanges: number;
}

export interface ArchiveUniverse {
  stocks: Map<string, ArchiveStock>;
  missingSessions: IsoDate[];
  stats: ArchiveUniverseStats;
}

const rank = (s: string) => EQUITY_SERIES.indexOf(s as (typeof EQUITY_SERIES)[number]);
const issuerOf = (isin: string) => isin.slice(3, 7);

/** Reads NSE's list of symbol changes, falling back to the copy cached by an earlier run. */
async function loadSymbolChanges(fetchText: FetchText, cacheDir: string | null, issues: DataQualityIssue[]): Promise<SymbolChange[]> {
  const cached = cacheDir ? join(cacheDir, "symbolchange.csv") : null;
  const failures: string[] = [];
  for (const url of SYMBOL_CHANGE_URLS) {
    try {
      const text = await fetchText(url);
      const changes = parseSymbolChanges(url, text, issues);
      if (cached) await writeFile(cached, text);
      return changes;
    } catch (err) {
      failures.push(`${url}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
    }
  }
  if (cached) {
    try {
      const changes = parseSymbolChanges(cached, await readFile(cached, "utf8"), issues);
      issues.push({ entity: "CLASSIFICATION", key: "symbolchange.csv", date: null, code: "SYMBOL_CHANGES_FROM_CACHE", severity: "WARNING", message: `NSE's list of symbol changes could not be downloaded (${failures.join("; ")}); used the copy from an earlier run` });
      return changes;
    } catch {
      // no usable copy: fall through
    }
  }
  throw new Error(`NSE's list of symbol changes is needed to join renamed stocks' history: ${failures.join("; ")}`);
}

export async function loadArchiveUniverse(opts: ArchiveUniverseOptions, issues: DataQualityIssue[]): Promise<ArchiveUniverse> {
  const fetchBytes = opts.fetchBytes ?? createPublicBinaryFetcher();
  const fetchText = opts.fetchText ?? createPublicFileFetcher();
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const minInterval = opts.minIntervalMs ?? 300;
  const cacheDir = opts.cacheDir ?? null;
  if (cacheDir) await mkdir(cacheDir, { recursive: true });

  const changes = await loadSymbolChanges(fetchText, cacheDir, issues);
  const resolve = symbolResolver(changes);
  const stats: ArchiveUniverseStats = {
    sessions: opts.sessions.length, files: 0, downloaded: 0, fromCache: 0, missing: 0, rows: 0, stocks: 0, renamedRows: 0, otherRows: 0, untraded: 0,
    symbolChanges: changes.length,
  };
  const stocks = new Map<string, ArchiveStock>();
  const missingSessions: IsoDate[] = [];
  const issuerNoted = new Set<string>();
  let lastRequest = 0;

  const download = async (date: IsoDate) => {
    const wait = lastRequest + minInterval - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequest = Date.now();
    const got = await fetchBhavcopyArchive(fetchBytes, date);
    if (got) stats.downloaded++;
    return got?.bytes ?? null;
  };

  for (let n = 0; n < opts.sessions.length; n++) {
    const date = opts.sessions[n]!;
    const file = bhavcopyArchiveFile(date);
    const path = cacheDir ? join(cacheDir, file.name) : null;
    let text: string | null = null;
    if (path) {
      try {
        text = unzipBhavcopyArchive(file.name, await readFile(path));
        stats.fromCache++;
      } catch (err) {
        // not cached yet, or a damaged copy: downloaded again
        if (!(err instanceof BhavcopyArchiveFormatError) && (err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        if (err instanceof BhavcopyArchiveFormatError) await rm(path, { force: true });
      }
    }
    if (text == null) {
      const bytes = await download(date);
      if (!bytes) {
        stats.missing++;
        missingSessions.push(date);
        issues.push({ entity: "DAILY_BAR", key: file.name, date, code: "ARCHIVE_FILE_MISSING", severity: "WARNING", message: `No bhavcopy archive file for the session ${date} (${file.url}): its stocks have no bar that day` });
        continue;
      }
      text = unzipBhavcopyArchive(file.name, bytes); // a damaged download throws: the run fails rather than miss a session
      if (path) await writeFile(path, bytes);
    }
    stats.files++;
    const parsed = parseBhavcopyArchive(file.name, text, { date }, issues);
    stats.otherRows += parsed.otherRows;
    stats.untraded += parsed.untraded;
    for (const b of parsed.bars) {
      const symbol = resolve(b.symbol, date);
      let stock = stocks.get(symbol);
      if (!stock) stocks.set(symbol, (stock = { symbol, isin: b.isin, bars: [], formerSymbols: [] }));
      if (symbol !== b.symbol) {
        stats.renamedRows++;
        if (!stock.formerSymbols.includes(b.symbol)) stock.formerSymbols.push(b.symbol);
      }
      if (issuerOf(b.isin) !== issuerOf(stock.isin) && !issuerNoted.has(symbol)) {
        issuerNoted.add(symbol);
        issues.push({
          entity: "CLASSIFICATION", key: symbol, date, code: "ARCHIVE_ISSUER_CHANGED", severity: "WARNING",
          message: `${symbol}: rows of two issuers (ISIN ${stock.isin}, then ${b.isin} under ${b.symbol}): a symbol taken up by another company, or a restructuring; kept as one stock`,
        });
      }
      stock.isin = b.isin;
      const bar: LeanBar = { date, series: b.series, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, tradedValue: b.tradedValue };
      const last = stock.bars.at(-1);
      if (last && last.date === date) {
        // two rows for one stock on one session (an old and a new symbol, or two series): the preferred series wins
        issues.push({ entity: "DAILY_BAR", key: symbol, date, code: "ARCHIVE_TWO_ROWS", severity: "INFO", message: `${symbol}: two rows on ${date} (${last.series} and ${b.series} under ${b.symbol}); kept the ${rank(b.series) < rank(last.series) ? b.series : last.series} row` });
        if (rank(b.series) < rank(last.series)) stock.bars[stock.bars.length - 1] = bar;
        continue;
      }
      stock.bars.push(bar);
      stats.rows++;
    }
    if ((n + 1) % 100 === 0) opts.log?.(`archive: ${n + 1}/${opts.sessions.length} sessions (${stats.downloaded} downloaded, ${stats.fromCache} cached, ${stocks.size} stocks so far)`);
  }
  stats.stocks = stocks.size;
  return { stocks, missingSessions, stats };
}

export interface CorporateActionCoverage {
  /** Stocks whose corporate actions were already stored for the span of their bars. */
  covered: number;
  fetched: number;
  actions: number;
  failed: number;
}

/**
 * Makes sure each stock's corporate actions are stored for the whole span of its bars, fetching the missing ones
 * from the bhavcopy MCP (by today's symbol, which holds the history of earlier symbols too). The daily load covers
 * the stocks it loads for their stored history; stocks no longer listed, and older years, are fetched here once,
 * and the watermark records it.
 */
export async function ensureCorporateActions(
  deps: JobDeps,
  runId: string,
  universe: ArchiveUniverse,
  issues: DataQualityIssue[],
  opts: { concurrency?: number; slackDays?: number } = {},
): Promise<CorporateActionCoverage> {
  const wm = await readWatermarks(deps.db, "corporate_actions");
  const hist = new NseHistoricalProvider(deps.bhavcopy, { ingestionRunId: runId, now: deps.now });
  const slack = opts.slackDays ?? 10;
  const out: CorporateActionCoverage = { covered: 0, fetched: 0, actions: 0, failed: 0 };
  const todo: Array<{ symbol: string; from: IsoDate; to: IsoDate }> = [];
  for (const s of universe.stocks.values()) {
    const from = s.bars[0]!.date;
    const to = s.bars.at(-1)!.date;
    const w = wm.get(s.symbol);
    // covered when the stored range starts by the first bar and ends near the last (the daily load refreshes the
    // listed stocks' actions every week)
    if (w?.earliestDate && w.latestDate && daysBetween(from, w.earliestDate) <= slack && daysBetween(w.latestDate, to) <= 30) out.covered++;
    else todo.push({ symbol: s.symbol, from, to });
  }
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const t = todo[next++]!;
      try {
        const ca = await hist.getCorporateActions(t.symbol, t.from, t.to);
        out.actions += await upsertCorporateActions(deps.db, ca.actions);
        if (ca.warning) issues.push({ entity: "CORPORATE_ACTION", key: t.symbol, date: null, code: "CA_LIST_INCOMPLETE", severity: "WARNING", message: ca.warning });
        else await extendWatermark(deps.db, "corporate_actions", t.symbol, t.from, t.to);
        out.fetched++;
      } catch (err) {
        out.failed++;
        issues.push({
          entity: "CORPORATE_ACTION", key: t.symbol, date: null, code: "CA_UNAVAILABLE", severity: "WARNING",
          message: `${err instanceof Error ? err.message.split("\n")[0] : String(err)}: splits and bonuses of ${t.symbol} between ${t.from} and ${t.to} unknown; its prices there may be unadjusted (retried next run)`,
        });
      }
      if ((out.fetched + out.failed) % 250 === 0) deps.log?.(`corporate actions: ${out.fetched + out.failed}/${todo.length} fetched`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 3) }, worker));
  return out;
}

/** Days from a to b (negative when b is earlier). */
const daysBetween = (a: IsoDate, b: IsoDate) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;
