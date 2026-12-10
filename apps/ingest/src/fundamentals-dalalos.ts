/**
 * The DalalOS fundamentals step of the daily load: reads companies' annual and quarterly statements from DalalOS's
 * REST API with the owner's own API key (GitHub secret DALALOS_API_KEY), assembles each into a fundamentals bundle
 * and stores it for the daily analytics (fundamental_bundles, source DALALOS_API). Without the key it does nothing.
 *
 * The free plan gives 50 credits a month (reset on the 1st) and a company costs 2 (annual + quarterly; a company
 * DalalOS does not know costs none). So the step spreads the month's credits evenly over the days left: each day may
 * use (credits left this month ÷ days left, rounded up), counted from the credits its own runs recorded this month.
 * About one company a day, 25 a month. A run that DalalOS says has used up the month stops every run until the 1st.
 *
 * Which companies: those with no fresh bundle from any other source (none, or its latest period more than ~6
 * months old), holdings, watchlists and the latest BUY calls first; then the rest, most traded first, but past the
 * companies the StockScans sync on the owner's computer will reach within a month at its recent pace, so the two
 * sources do not read the same companies. Then DalalOS's own bundles again after 60 days (results are quarterly);
 * its bundles from an older reader version come first of all.
 * A bundle from another source with a later period is kept.
 *
 * DalalOS's data is for internal use: the log shows counts and field names only, never a company or a figure.
 */
import { createHash } from "node:crypto";
import { addDays, addMonths, istDate, type DataQualityIssue, type IsoDate } from "@fd/core";
import { assembleDalalosBundle, DalalosClient, DalalosError, encodeBundlePayload, readDalalosCompany, type FetchFn } from "@fd/data";
import {
  addSystemAlerts, listActiveSymbolsByLiquidity, readBundleMeta, readCompanyIdentities, readFocusSymbols, readFundamentalReads, readMonthEndCloses,
  readRunStatsSince, readScalingActions, recordFundamentalReads, updateRunStats, upsertBundles, type BundleMeta, type FundamentalRead, type NewAlert,
} from "@fd/db";
import { inRun, type JobDeps, type JobStats } from "./jobs.js";

export const DALALOS_SOURCE = "DALALOS_API";
export const DALALOS_RUN_KIND = "fundamentals-dalalos";
/**
 * Bump when reading or assembly changes: every company is then read again, whatever its last outcome (2 credits
 * each, within the daily share). 2: lenders' interest income and expense, pretax_income, DalalOS's share count.
 */
export const DALALOS_READER_VERSION = 2;
export const DALALOS_FREE_CREDITS = 50;
/** Credits one company can cost (annual + quarterly). */
export const CREDITS_PER_COMPANY = 2;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** DalalOS's own bundles are read again after this many days; a company it has nothing for after 30; a failed read after 20 hours. */
export const DALALOS_REFRESH_DAYS = { stored: 60, nothing: 30 } as const;
const FAILED_RETRY_HOURS = 20;
/** Another source's bundle whose latest period is newer than this many days counts as fresh. */
const FRESH_ELSEWHERE_DAYS = 200;
/** At most this many companies are tried in one run (companies DalalOS does not know cost no credit). */
const MAX_TRIES_PER_RUN = 12;
const MONTH_END_YEARS = 6;
const STOCKSCANS_RUN_KIND = "fundamentals-stockscans";

export interface DalalosJobOptions {
  /** The API key; without it the job does nothing. */
  apiKey: string | null;
  /** Credits a month (the plan's allowance). */
  monthlyCredits?: number;
  fetchFn?: FetchFn;
  baseUrl?: string;
  minIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Only these companies (still subject to the refresh rules and the credit budget unless `force`, which skips the refresh rules). */
  symbols?: readonly string[];
  force?: boolean;
  maxCompanies?: number;
}

type Outcome = "stored" | "kept" | "no_data" | "failed";

/** Whether DalalOS should read a company again, from its last read there. */
export function dalalosDue(read: FundamentalRead | undefined, now: Date): boolean {
  if (!read || read.readerVersion !== DALALOS_READER_VERSION) return true;
  const age = now.getTime() - new Date(read.attemptedAt).getTime();
  if (read.outcome === "stored" || read.outcome === "kept") return age >= DALALOS_REFRESH_DAYS.stored * DAY - HOUR;
  if (read.outcome === "no_data") return age >= DALALOS_REFRESH_DAYS.nothing * DAY;
  return age >= FAILED_RETRY_HOURS * HOUR;
}

/** Whether another source has a bundle recent enough that DalalOS's credits are better spent elsewhere. */
export function freshElsewhere(b: BundleMeta | undefined, today: IsoDate): boolean {
  return !!b && b.source !== DALALOS_SOURCE && !!b.latestPeriod && b.latestPeriod >= addDays(today, -FRESH_ELSEWHERE_DAYS);
}

/**
 * The reading order (see the module comment). `skipAhead`: how many of the most traded companies without a fresh
 * bundle to leave for the StockScans sync (they come last, so nothing is left out for good).
 */
export function dalalosOrder(
  universe: readonly string[],
  focusList: readonly string[],
  reads: ReadonlyMap<string, FundamentalRead>,
  bundles: ReadonlyMap<string, BundleMeta>,
  now: Date,
  skipAhead = 0,
  force = false,
): string[] {
  const today = istDate(now);
  const focus = new Set(focusList);
  const inUniverse = new Set(universe);
  const due = (s: string) => force || dalalosDue(reads.get(s), now);
  const mine = (s: string) => bundles.get(s)?.source === DALALOS_SOURCE;
  const wanted = (s: string) => !mine(s) && (force || (!freshElsewhere(bundles.get(s), today) && due(s)));
  const focusFirst = focusList.filter((s) => inUniverse.has(s) && wanted(s));
  const rest = universe.filter((s) => !focus.has(s) && wanted(s));
  const ahead = rest.slice(0, skipAhead);
  const refresh = universe.filter((s) => mine(s) && due(s)).sort((a, b) => (reads.get(a)?.attemptedAt ?? "").localeCompare(reads.get(b)?.attemptedAt ?? ""));
  // its own bundles from an older reader first: they are known to be mapped less well
  const older = refresh.filter((s) => reads.get(s)?.readerVersion !== DALALOS_READER_VERSION);
  return [...new Set([...older, ...focusFirst, ...rest.slice(skipAhead), ...refresh, ...ahead])];
}

/** The first moment of the IST calendar month holding `now`, as an ISO timestamp. */
export function istMonthStart(now: Date): string {
  return new Date(`${istDate(now).slice(0, 8)}01T00:00:00+05:30`).toISOString();
}

export interface CreditBudget {
  spentThisMonth: number;
  spentToday: number;
  /** DalalOS said this month's credits are used up. */
  exhausted: boolean;
  /** Credits this run may use. */
  allowance: number;
}

/** Today's share of the month's credits: what is left this month spread evenly over the days left, today included. */
export function creditBudget(runs: ReadonlyArray<{ startedAt: string; stats: Record<string, unknown> }>, now: Date, monthly: number): CreditBudget {
  const today = istDate(now);
  let spentThisMonth = 0;
  let spentToday = 0;
  let exhausted = false;
  for (const r of runs) {
    const c = typeof r.stats.credits === "number" && Number.isFinite(r.stats.credits) ? r.stats.credits : 0;
    spentThisMonth += c;
    if (istDate(new Date(r.startedAt)) === today) spentToday += c;
    if (r.stats.quotaExhausted === 1) exhausted = true;
  }
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const daysLeft = daysInMonth - d + 1;
  const leftForMonth = Math.max(0, monthly - spentThisMonth);
  const todayShare = Math.ceil(Math.max(0, monthly - (spentThisMonth - spentToday)) / daysLeft) - spentToday;
  const allowance = exhausted ? 0 : Math.max(0, Math.min(leftForMonth, todayShare));
  return { spentThisMonth, spentToday, exhausted, allowance };
}

/** Companies the StockScans sync finished a day, on average over the last 7 days (0 when it has not run). */
export function stockScansPace(runs: ReadonlyArray<{ stats: Record<string, unknown> }>): number {
  let n = 0;
  for (const r of runs) for (const k of ["stored", "unchanged", "kept", "noData"]) n += typeof r.stats[k] === "number" ? (r.stats[k] as number) : 0;
  return n / 7;
}

const alert = (now: Date, key: string, title: string, message: string, status: number | null): NewAlert => ({
  key: `DATA:dalalos:${key}`, session: istDate(now), kind: "DATA", symbol: null, source: "SYSTEM", severity: 2, title, message, detail: { status },
});

export async function runDalalosFundamentals(deps: JobDeps, opts: DalalosJobOptions): Promise<JobStats & { skipped?: string }> {
  const log = deps.log ?? (() => {});
  if (!opts.apiKey) {
    log("fundamentals (DalalOS): skipped (no key: add the repository secret DALALOS_API_KEY)");
    return { runId: "", status: "SUCCEEDED", skipped: "no key" } as JobStats & { skipped: string };
  }
  const apiKey = opts.apiKey;
  const monthly = opts.monthlyCredits ?? DALALOS_FREE_CREDITS;
  const now = () => deps.now?.() ?? new Date();
  return inRun(deps, DALALOS_RUN_KIND, { monthlyCredits: monthly, symbols: opts.symbols?.length ?? null }, async (runId, stats, issues, meta) => {
    const db = deps.db;
    Object.assign(stats, { credits: 0, allowance: 0, spentThisMonth: 0, due: 0, tried: 0, stored: 0, kept: 0, noData: 0, failures: 0, alerts: 0 });

    // ---- the credit budget (this run's own row is RUNNING with no credits yet) ----
    const budget = creditBudget(await readRunStatsSince(db, DALALOS_RUN_KIND, istMonthStart(now())), now(), monthly);
    Object.assign(stats, { allowance: budget.allowance, spentThisMonth: budget.spentThisMonth });
    if (budget.exhausted) {
      log("fundamentals (DalalOS): this month's credits are used up; nothing read until the 1st");
      return;
    }
    if (budget.allowance < CREDITS_PER_COMPANY) {
      log(`fundamentals (DalalOS): today's share of the month's credits is used (${budget.spentThisMonth} of ${monthly} this month)`);
      return;
    }

    // ---- which companies ----
    const universe = opts.symbols ? [...opts.symbols] : await listActiveSymbolsByLiquidity(db);
    const focusList = await readFocusSymbols(db);
    const reads = await readFundamentalReads(db, DALALOS_SOURCE);
    const bundles = await readBundleMeta(db);
    const pace = opts.symbols ? 0 : stockScansPace(await readRunStatsSince(db, STOCKSCANS_RUN_KIND, new Date(now().getTime() - 7 * DAY).toISOString()));
    const skipAhead = Math.round(pace * 30);
    stats.leftForStockScans = skipAhead;
    const ordered = dalalosOrder(universe, focusList, reads, bundles, now(), skipAhead, opts.force);
    stats.due = ordered.length;
    const queue = ordered.slice(0, Math.min(opts.maxCompanies ?? MAX_TRIES_PER_RUN, MAX_TRIES_PER_RUN));
    if (!queue.length) {
      log("fundamentals (DalalOS): nothing due");
      return;
    }

    const identities = await readCompanyIdentities(db);
    const actions = await readScalingActions(db, queue);
    const client = new DalalosClient({ apiKey, fetchFn: opts.fetchFn, baseUrl: opts.baseUrl, minIntervalMs: opts.minIntervalMs, sleep: opts.sleep });
    const unmapped = new Set<string>();
    const pending: FundamentalRead[] = [];
    const note = (symbol: string, code: string, message: string, severity: DataQualityIssue["severity"] = "INFO") =>
      issues.push({ entity: "FUNDAMENTAL", key: symbol, date: null, code, severity, message });
    const save = async () => {
      stats.credits = client.credits;
      stats.calls = client.calls;
      if (client.creditsLeft != null) stats.creditsLeftReported = client.creditsLeft;
      if (pending.length) await recordFundamentalReads(db, DALALOS_SOURCE, pending.splice(0), runId);
      await updateRunStats(db, runId, { ...stats });
    };
    let waitedForLimit = false;

    for (let i = 0; i < queue.length; i++) {
      const left = Math.min(budget.allowance - client.credits, client.creditsLeft ?? Infinity);
      if (left < CREDITS_PER_COMPANY) break;
      const symbol = queue[i]!;
      const at = now().toISOString();
      const done = (outcome: Outcome) => pending.push({ symbol, attemptedAt: at, outcome, readerVersion: DALALOS_READER_VERSION });
      stats.tried!++;
      try {
        const raw = await readDalalosCompany(client, symbol);
        const a = raw ? assembleDalalosBundle({ symbol, companyName: identities.get(symbol)?.name ?? null, raw, retrievedAt: at, runId, actions: actions.get(symbol) ?? [] }) : null;
        if (!a?.bundle?.annual) {
          stats.noData!++;
          done("no_data");
        } else {
          for (const u of a.unmapped) unmapped.add(u);
          for (const n of a.notes) note(symbol, "DALALOS_ASSEMBLY", n);
          const stored = bundles.get(symbol);
          if (stored && stored.source !== DALALOS_SOURCE && stored.latestPeriod && a.latestPeriod && stored.latestPeriod >= a.latestPeriod) {
            stats.kept!++;
            done("kept");
          } else {
            const monthEnds = (await readMonthEndCloses(db, [symbol], addMonths(istDate(now()), -12 * MONTH_END_YEARS))).get(symbol) ?? [];
            const payload = encodeBundlePayload(a.bundle, monthEnds);
            const fingerprint = `dalalos:v${DALALOS_READER_VERSION}:${createHash("sha1").update(JSON.stringify(a.bundle, (k, v) => (k === "retrievedAt" || k === "ingestionRunId" ? null : v))).digest("hex")}`;
            await upsertBundles(db, [{ symbol, assembledAt: at, fingerprint, basis: a.basis, layout: a.layout, latestPeriod: a.latestPeriod, payload, source: DALALOS_SOURCE }], runId);
            stats.stored!++;
            done("stored");
          }
        }
        await save();
      } catch (e) {
        const p = e instanceof DalalosError ? e.problem : null;
        if (p === "unauthorized" || p === "not_in_plan") {
          const refused = p === "unauthorized";
          stats.alerts! += await addSystemAlerts(db, [alert(now(),
            refused ? `key-refused:${istDate(now())}` : `not-in-plan:${istDate(now()).slice(0, 7)}`,
            refused ? "DalalOS refused the API key" : "DalalOS's plan does not allow this read",
            refused
              ? "Company results from DalalOS are not updating. Make a new key at dalalos.in (Dashboard, Keys) and replace the GitHub secret DALALOS_API_KEY."
              : "Company results from DalalOS are not updating: DalalOS says the plan or account does not allow its financials API. Check the account at dalalos.in.",
            (e as DalalosError).status)], runId);
          meta.stopReason = "SOURCE_UNAVAILABLE";
          log(`fundamentals (DalalOS): stopped: ${refused ? "the key was refused" : "not allowed on the plan"} (an alert says what to do)`);
          break;
        }
        if (p === "quota_exceeded") {
          stats.quotaExhausted = 1;
          log("fundamentals (DalalOS): this month's credits are used up; nothing read until the 1st");
          break;
        }
        if (p === "rate_limited" && !waitedForLimit) {
          waitedForLimit = true;
          log("fundamentals (DalalOS): asked to slow down; waiting a minute");
          await (opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(60_000);
          stats.tried!--;
          i--;
          continue;
        }
        stats.failures!++;
        note(symbol, "DALALOS_READ_FAILED", e instanceof DalalosError ? `${e.problem}${e.reasonCode ? ` ${e.reasonCode}` : ""}: ${e.message}` : (e as Error).message, "WARNING");
        done("failed");
        await save();
        if (p === "rate_limited" || p === "unavailable") {
          meta.stopReason = "SOURCE_UNAVAILABLE";
          log(`fundamentals (DalalOS): stopped: ${p === "rate_limited" ? "asked to slow down twice" : "DalalOS is unavailable"}; the next run goes on`);
          break;
        }
      }
    }
    await save();
    stats.unmappedFields = unmapped.size;
    // Field names only (e.g. "income.some_line"): they show what the mapping does not use yet.
    if (unmapped.size) log(`fundamentals (DalalOS): fields kept as reported only: ${[...unmapped].sort().join("; ")}`);
    log(`fundamentals (DalalOS): ${stats.stored} stored, ${stats.kept} kept, ${stats.noData} with no data, ${stats.failures} failed; ${budget.spentThisMonth + client.credits} of ${monthly} credits used this month`);
  });
}
