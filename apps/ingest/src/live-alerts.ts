/**
 * Alerts during the session (`pnpm ingest live-alerts`, about every 15 minutes in market hours from
 * .github/workflows/intraday-alerts.yml): the user's stops and targets, watchlist levels, and the entry zones of the
 * buy calls on watched stocks, checked at NSE's live prices from the official cm-market feed (delayed 1–3 minutes).
 * Rules and their noise limits: packages/quant/src/alerts/live.ts. New alerts go out by Telegram like the daily ones.
 *
 * Kept light for the free database plan: outside market hours, or when the feed shows no session today (a holiday),
 * the command stops before it opens the database (`liveSessionToday`). It only adds alerts, and never changes the
 * state the end-of-day rules keep. The repository's Actions logs are public: this job reports counts only.
 */
import { addDays, istClock, istDate, MARKET_CLOSE_MIN, MARKET_OPEN_MIN, type IsoDate } from "@fd/core";
import { McpToolError, type NseLiveProvider } from "@fd/data";
import { latestScoredSession, readEntryZones, readEquityBars, saveLiveAlerts, type Db } from "@fd/db";
import { adjustLevel, evaluateLiveAlerts, type LiveEntryZone, type LivePriceInput, type ScalingEvent } from "@fd/quant";
import { readSubjects } from "./alerts.js";
import { inRun, type JobDeps } from "./jobs.js";

/** A run that GitHub starts late still checks this long after the close: the session's last prices. */
const LATE_MINUTES = 15;
/** At most this many stocks a run (each is one call to the feed): holdings first, then watchlist levels, then entry zones. */
export const MAX_LIVE_SYMBOLS = 150;
/** NSE's previous close this far from the stored close means a split or bonus today that the database does not know yet. */
const PREV_CLOSE_TOLERANCE = 0.15;
/** After this many failed calls in a row the feed is taken to be down, and the run stops asking it. */
const FEED_DOWN_AFTER = 3;
/** Calendar days back to find a stock's last stored close (long weekends and holidays). */
const LAST_CLOSE_DAYS = 14;

/** A weekday between the open (09:15 IST) and a little after the close. Exchange holidays are found by `liveSessionToday`. */
export function inLiveWindow(now: Date): boolean {
  const { minutes, weekday } = istClock(now);
  return weekday >= 1 && weekday <= 5 && minutes >= MARKET_OPEN_MIN && minutes <= MARKET_CLOSE_MIN + LATE_MINUTES;
}

export type SessionCheck = { open: true; date: IsoDate } | { open: false; reason: string };

/**
 * Whether there is a session to check now: market hours on a weekday, and NSE's feed showing Nifty 50 stamped today
 * (on a holiday it shows the last session's values). One call to the feed, none to the database.
 */
export async function liveSessionToday(provider: NseLiveProvider, now: Date): Promise<SessionCheck> {
  if (!inLiveWindow(now)) return { open: false, reason: "outside market hours" };
  let stamp: string | null | undefined;
  try {
    const { values } = await provider.getLiveIndices("derivatives", "NIFTY 50");
    stamp = values.find((v) => v.indexName.toUpperCase() === "NIFTY 50")?.provenance.exchangeTimestamp;
  } catch {
    return { open: false, reason: "NSE's live feed could not be reached" };
  }
  const date = istDate(now);
  if (!stamp) return { open: false, reason: "NSE's live feed gave no time for Nifty 50" };
  if (istDate(new Date(stamp)) !== date) return { open: false, reason: "NSE's live feed shows no session today (a holiday, or not started yet)" };
  return { open: true, date };
}

export interface LiveAlertsRun {
  runId: string;
  status: string;
  /** Stocks checked at today's live price. */
  checked: number;
  /** Stocks with a rule switched on but no usable price. */
  notChecked: number;
  newAlerts: number;
}

/** Each stock's last stored close before `date`, in today's share terms. */
async function lastCloses(db: Db, symbols: readonly string[], date: IsoDate, scaling: (s: string) => ScalingEvent[]): Promise<Map<string, number>> {
  const bars = await readEquityBars(db, symbols, addDays(date, -LAST_CLOSE_DAYS), addDays(date, -1));
  const out = new Map<string, number>();
  for (const [symbol, list] of bars) {
    const last = list.at(-1);
    if (last && last.close > 0) out.set(symbol, adjustLevel(last.close, last.date, scaling(symbol)));
  }
  return out;
}

/** Checks the rules at today's live prices and stores the alerts that fired (`date`: today, from `liveSessionToday`). */
export async function runLiveAlerts(deps: JobDeps, opts: { provider: NseLiveProvider; date: IsoDate; maxSymbols?: number }): Promise<LiveAlertsRun> {
  const { date, provider } = opts;
  let checked = 0;
  let notChecked = 0;
  let newAlerts = 0;
  const run = await inRun(deps, "live-alerts", {}, async (runId, stats, _issues, meta) => {
    const db = deps.db;
    // splits and bonuses up to today only: one that goes ex tomorrow must not move today's levels
    const subjects = await readSubjects(db, date);
    const { settings, holdings, watch } = subjects;
    if (!settings.duringSession) {
      stats.off = 1;
      return;
    }

    // entry zones: the latest analysed buy calls on watched stocks that are not held, in today's share terms
    const held = new Set(holdings.map((h) => h.symbol));
    const watched = [...new Set(watch.map((w) => w.symbol))].filter((s) => !held.has(s));
    const session = watched.length ? await latestScoredSession(db) : null;
    const entries: LiveEntryZone[] = (session ? await readEntryZones(db, session, watched) : []).map((z) => {
      const level = (v: number | null) => (v == null ? null : z.barDate ? adjustLevel(v, z.barDate, subjects.scaling(z.symbol)) : v);
      return { symbol: z.symbol, horizon: z.horizon, recommendation: z.recommendation, date: z.date, entryLow: level(z.entryLow)!, entryHigh: level(z.entryHigh)!, stop: level(z.stop), target1: level(z.target1) };
    });

    // the stocks to price, most important first: only rules that are switched on need a price
    const wanted = [
      ...new Set([
        ...(settings.stopsAndTargets ? holdings.filter((h) => h.stop != null || h.target != null).map((h) => h.symbol) : []),
        ...(settings.watchLevels ? watch.filter((w) => w.above != null || w.below != null).map((w) => w.symbol) : []),
        ...entries.map((e) => e.symbol),
      ]),
    ];
    const symbols = wanted.slice(0, opts.maxSymbols ?? MAX_LIVE_SYMBOLS);
    stats.overLimit = wanted.length - symbols.length;
    const stored = symbols.length ? await lastCloses(db, symbols, date, subjects.scaling) : new Map<string, number>();

    const prices = new Map<string, LivePriceInput>();
    stats.corporateActionGuard = 0;
    let failedInRow = 0;
    for (const symbol of symbols) {
      if (failedInRow >= FEED_DOWN_AFTER) {
        meta.stopReason = "SOURCE_UNAVAILABLE";
        break;
      }
      try {
        const q = await provider.getStockQuote(symbol);
        failedInRow = 0;
        const known = stored.get(symbol) ?? null;
        if (q.prevClose != null && known != null && Math.abs(q.prevClose / known - 1) > PREV_CLOSE_TOLERANCE) {
          // a split or bonus today, or a mismatch: levels and price may be in different share terms, so not checked
          stats.corporateActionGuard++;
          continue;
        }
        prices.set(symbol, { last: q.last, prevClose: q.prevClose ?? known, at: q.provenance.exchangeTimestamp });
      } catch (err) {
        // a transport failure is the feed's; any other answer (unknown symbol, no trade yet) is about the stock
        if (err instanceof McpToolError) {
          failedInRow++;
          stats.failures!++;
        }
      }
    }

    const result = evaluateLiveAlerts({ date, settings, holdings, watch, entries, prices });
    ({ inserted: newAlerts } = await saveLiveAlerts(db, { runId, events: result.events }));
    checked = result.checked.length;
    notChecked = result.notChecked.length;
    // counts only: the log is public
    stats.checked = checked;
    stats.notChecked = notChecked;
    stats.newAlerts = newAlerts;
  });
  return { runId: run.runId, status: run.status, checked, notChecked, newAlerts };
}
