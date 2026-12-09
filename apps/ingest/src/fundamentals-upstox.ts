/**
 * The nightly fundamentals job: reads companies' statements, quarterly results, shareholding and ratios from Upstox's
 * fundamentals API with the account holder's own analytics token (GitHub secret UPSTOX_ANALYTICS_TOKEN), assembles
 * each into a fundamentals bundle and stores it for the daily analytics (fundamental_bundles, source UPSTOX_API).
 *
 * Which companies, in this order: holdings, watchlists and the latest BUY calls first (read again every 3 days),
 * then companies never read, most traded first, then the rest (read again every 14 days, so new results arrive
 * within two weeks). A company Upstox has nothing for is asked again after 30 days, a failed read after 20 hours.
 * A bundle from stored NSE filings is replaced only by a more recent one.
 *
 * Limits: one request every 1.1 seconds (Upstox allows 2,000 in 30 minutes), about 7 requests a company, and
 * `maxMinutes` a run (25 by default): about 190 companies a run. A refused token stops the run and raises an alert;
 * a 429 waits a minute once, then stops. Upstox's data is for the account holder's private use: the log shows counts
 * and statement line names only, never a company or a figure.
 */
import { createHash } from "node:crypto";
import { addMonths, istDate, type DataQualityIssue } from "@fd/core";
import {
  assembleUpstoxBundle, encodeBundlePayload, fetchUpstoxNseEquities, readUpstoxCompany, tokenExpiry, UpstoxClient, UpstoxError,
  type FetchFn, type UpstoxEquity,
} from "@fd/data";
import {
  addSystemAlerts, listActiveSymbolsByLiquidity, readBundleMeta, readCompanyIdentities, readFocusSymbols, readFundamentalReads, readLastCloses,
  readMonthEndCloses, readScalingActions, recordFundamentalReads, upsertBundles, type FundamentalRead, type NewAlert,
} from "@fd/db";
import { dueInOrder, FUNDAMENTALS_REFRESH_DAYS, fundamentalsDue } from "./fundamentals-due.js";
import { inRun, type JobDeps, type JobStats } from "./jobs.js";

export const UPSTOX_SOURCE = "UPSTOX_API";
/** Bump when reading or assembly changes: every company is then read again, whatever its last outcome. */
export const UPSTOX_READER_VERSION = 1;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Kept for callers of the first version: the refresh rules are shared by every fundamentals source. */
export const UPSTOX_REFRESH_DAYS = FUNDAMENTALS_REFRESH_DAYS;
const MAX_CONSECUTIVE_FAILURES = 5;
/** This many companies in a row with no data before anything is stored means the requests are wrong: stop, record nothing. */
const NO_DATA_STREAK = 10;
const MONTH_END_YEARS = 6;

export interface UpstoxJobOptions {
  /** The analytics token; without it the job does nothing. */
  token: string | null;
  fetchFn?: FetchFn;
  baseUrl?: string;
  instrumentsUrl?: string;
  maxMinutes?: number;
  maxCompanies?: number;
  minIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Only these companies (still subject to the refresh rules unless `force`). */
  symbols?: readonly string[];
  force?: boolean;
}

type Outcome = "stored" | "kept" | "no_isin" | "no_data" | "failed";

export const upstoxDue = (read: FundamentalRead | undefined, focus: boolean, now: Date) => fundamentalsDue(read, focus, now, UPSTOX_READER_VERSION);

/** Alerts as the token's year runs out (30, 7 and 1 days before), each once. */
export function tokenAlerts(token: string, now: Date): NewAlert[] {
  const exp = tokenExpiry(token);
  if (!exp) return [];
  const days = Math.floor((exp.getTime() - now.getTime()) / DAY);
  const step = [1, 7, 30].find((d) => days < d) ?? null;
  if (step == null) return [];
  const expDate = istDate(exp);
  const expired = exp.getTime() <= now.getTime();
  return [{
    key: `DATA:upstox-token:${expired ? "expired" : step}:${expDate}`,
    session: istDate(now), kind: "DATA", symbol: null, source: "SYSTEM", severity: expired || step === 1 ? 2 : 1,
    title: expired ? "The Upstox token has expired" : `The Upstox token runs out on ${expDate}`,
    message: `${expired ? "Company results stop updating until it is replaced." : "Company results stop updating when it does."} Generate a new analytics token at account.upstox.com/developer/apps and replace the GitHub secret UPSTOX_ANALYTICS_TOKEN.`,
    detail: { expiresOn: expDate },
  }];
}

const refusedAlert = (now: Date, status: number | null): NewAlert => ({
  key: `DATA:upstox-token:refused:${istDate(now)}`,
  session: istDate(now), kind: "DATA", symbol: null, source: "SYSTEM", severity: 2,
  title: "Upstox refused the token",
  message: "Company results are not updating. Generate a new analytics token at account.upstox.com/developer/apps and replace the GitHub secret UPSTOX_ANALYTICS_TOKEN.",
  detail: { status },
});

export async function runUpstoxFundamentals(deps: JobDeps, opts: UpstoxJobOptions): Promise<JobStats & { skipped?: string }> {
  const log = deps.log ?? (() => {});
  if (!opts.token) {
    log("fundamentals: skipped (no Upstox token: add the repository secret UPSTOX_ANALYTICS_TOKEN)");
    return { runId: "", status: "SUCCEEDED", skipped: "no token" } as JobStats & { skipped: string };
  }
  const token = opts.token;
  return inRun(deps, "fundamentals-upstox", { maxMinutes: opts.maxMinutes ?? 25, symbols: opts.symbols?.length ?? null }, async (runId, stats, issues, meta) => {
    const db = deps.db;
    const now = () => deps.now?.() ?? new Date();
    const started = Date.now();
    const deadline = Math.min(started + (opts.maxMinutes ?? 25) * 60_000, deps.budget?.deadline ?? Infinity);
    Object.assign(stats, { due: 0, read: 0, failures: 0, stored: 0, kept: 0, noIsin: 0, noData: 0, calls: 0, notes: 0, alerts: 0 });

    stats.alerts! += await addSystemAlerts(db, tokenAlerts(token, now()), runId);

    // ---- which companies are due ----
    const universe = opts.symbols ? [...opts.symbols] : await listActiveSymbolsByLiquidity(db);
    const focusList = await readFocusSymbols(db);
    const reads = await readFundamentalReads(db, UPSTOX_SOURCE);
    const ordered = dueInOrder(universe, focusList, reads, UPSTOX_READER_VERSION, now(), opts.force);
    const queue = opts.maxCompanies ? ordered.slice(0, opts.maxCompanies) : ordered;
    stats.due = ordered.length;
    if (!queue.length) {
      log("fundamentals: nothing due");
      return;
    }

    // ---- what the reads need ----
    let upstoxIsins = new Map<string, UpstoxEquity>();
    try {
      upstoxIsins = await fetchUpstoxNseEquities(opts.fetchFn, opts.instrumentsUrl);
      stats.instrumentList = upstoxIsins.size;
    } catch (e) {
      log(`fundamentals: Upstox's instrument list could not be read (${(e as Error).message}); using stored ISINs`);
      stats.instrumentList = 0;
    }
    const identities = await readCompanyIdentities(db);
    const bundles = await readBundleMeta(db);
    const actions = await readScalingActions(db, queue);
    const closes = await readLastCloses(db, queue);
    const client = new UpstoxClient({ token, fetchFn: opts.fetchFn, baseUrl: opts.baseUrl, minIntervalMs: opts.minIntervalMs, sleep: opts.sleep });
    const unmapped = new Set<string>();
    const pending: FundamentalRead[] = [];
    const flush = async () => {
      if (pending.length) await recordFundamentalReads(db, UPSTOX_SOURCE, pending.splice(0), runId);
    };
    const note = (symbol: string, code: string, message: string, severity: DataQualityIssue["severity"] = "INFO") =>
      issues.push({ entity: "FUNDAMENTAL", key: symbol, date: null, code, severity, message });

    let consecutiveFailures = 0;
    let noDataStreak: FundamentalRead[] = [];
    let waitedForLimit = false;

    for (let i = 0; i < queue.length; i++) {
      if (Date.now() >= deadline) {
        meta.stopReason = "TIME_BUDGET_REACHED";
        stats.remaining = queue.length - i;
        log(`fundamentals: time budget reached with ${queue.length - i} of ${queue.length} due left; the next run goes on`);
        break;
      }
      const symbol = queue[i]!;
      const at = now().toISOString();
      const done = async (outcome: Outcome) => {
        const r: FundamentalRead = { symbol, attemptedAt: at, outcome, readerVersion: UPSTOX_READER_VERSION };
        if (outcome === "no_data" && stats.stored === 0 && stats.kept === 0) {
          noDataStreak.push(r);
          return;
        }
        pending.push(...noDataStreak.splice(0), r);
        if (pending.length >= 25) await flush();
      };
      const isin = upstoxIsins.get(symbol)?.isin ?? identities.get(symbol)?.isin ?? null;
      if (!isin) {
        stats.noIsin!++;
        await done("no_isin");
        continue;
      }
      try {
        const rawData = await readUpstoxCompany(client, isin, now());
        stats.read!++;
        consecutiveFailures = 0;
        const a = rawData
          ? assembleUpstoxBundle({
              symbol, companyName: identities.get(symbol)?.name ?? upstoxIsins.get(symbol)?.name ?? null, isin, raw: rawData, retrievedAt: at, runId,
              actions: actions.get(symbol) ?? [], lastClose: closes.get(symbol)?.close ?? null,
            })
          : null;
        if (!a?.bundle || !a.bundle.annual) {
          stats.noData!++;
          await done("no_data");
          if (stats.stored === 0 && stats.kept === 0 && noDataStreak.length >= NO_DATA_STREAK) {
            meta.stopReason = "SOURCE_UNAVAILABLE";
            log(`fundamentals: stopped: the first ${NO_DATA_STREAK} companies read had no data, so the requests are likely wrong; nothing recorded`);
            noDataStreak = [];
            break;
          }
          continue;
        }
        for (const u of a.unmapped) unmapped.add(u);
        stats.notes! += a.notes.length;
        for (const n of a.notes) note(symbol, "UPSTOX_ASSEMBLY", n);
        const stored = bundles.get(symbol);
        if (stored && stored.source !== UPSTOX_SOURCE && stored.latestPeriod && a.latestPeriod && stored.latestPeriod >= a.latestPeriod) {
          stats.kept!++;
          await done("kept");
          continue;
        }
        const monthEnds = (await readMonthEndCloses(db, [symbol], addMonths(istDate(now()), -12 * MONTH_END_YEARS))).get(symbol) ?? [];
        const payload = encodeBundlePayload(a.bundle, monthEnds);
        const fingerprint = `upstox:v${UPSTOX_READER_VERSION}:${createHash("sha1").update(JSON.stringify({ ...a.bundle, retrievedAt: null })).digest("hex")}`;
        await upsertBundles(db, [{ symbol, assembledAt: at, fingerprint, basis: a.basis, layout: a.layout, latestPeriod: a.latestPeriod, payload, source: UPSTOX_SOURCE }], runId);
        stats.stored!++;
        await done("stored");
      } catch (e) {
        if (e instanceof UpstoxError && e.problem === "unauthorized") {
          stats.alerts! += await addSystemAlerts(db, [refusedAlert(now(), e.status)], runId);
          meta.stopReason = "SOURCE_UNAVAILABLE";
          stats.refused = 1;
          log("fundamentals: stopped: Upstox refused the token (an alert asks for a new one)");
          break;
        }
        if (e instanceof UpstoxError && e.problem === "rate_limited") {
          if (!waitedForLimit) {
            waitedForLimit = true;
            log("fundamentals: Upstox asked to slow down; waiting a minute");
            await (opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(60_000);
            i--;
            continue;
          }
          meta.stopReason = "SOURCE_UNAVAILABLE";
          log("fundamentals: stopped: Upstox asked to slow down twice; the next run goes on");
          break;
        }
        stats.failures!++;
        consecutiveFailures++;
        note(symbol, "UPSTOX_READ_FAILED", e instanceof UpstoxError ? `${e.problem}${e.code ? ` ${e.code}` : ""}: ${e.message}` : (e as Error).message, "WARNING");
        await done("failed");
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          meta.stopReason = "SOURCE_UNAVAILABLE";
          log(`fundamentals: stopped after ${MAX_CONSECUTIVE_FAILURES} failed companies in a row; the next run goes on`);
          break;
        }
      }
    }
    await flush();
    stats.calls = client.calls;
    stats.unmappedLines = unmapped.size;
    // Line names only (accounting labels such as "income: Total Revenue"): they show what the mapping does not use yet.
    if (unmapped.size) log(`fundamentals: statement lines kept as reported only: ${[...unmapped].sort().join("; ")}`);
  });
}
