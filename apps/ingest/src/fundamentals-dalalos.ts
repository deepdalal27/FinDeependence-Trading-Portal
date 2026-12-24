/**
 * The DalalOS fundamentals step of the daily load: reads companies' annual and quarterly statements from DalalOS
 * with the owner's own API key (GitHub secret DALALOS_API_KEY), assembles each into a fundamentals bundle and stores
 * it for the daily analytics (fundamental_bundles, source DALALOS_API). Without the key it does nothing.
 *
 * The free plan has two monthly allowances, counted apart and reset on the 1st: 500 credits on the MCP server and 50
 * on the REST API. A company costs 2 (annual + quarterly; one DalalOS does not know costs none), so about 275
 * companies a month. The step uses the MCP credits first, then the REST ones, and spreads each evenly over the
 * month's days left: a day may use (credits left this month ÷ days left, rounded up), counted from the credits its
 * own runs recorded. An allowance DalalOS says is used up rests until the 1st. If the MCP server refuses the key or
 * changes its answers, the REST allowance still works.
 *
 * Which companies: holdings, watchlists and the latest BUY calls first, then the most traded. A company is due when
 * no source has its results, or when the quarter after its stored results should be out by now (60 days after the
 * quarter's end). So once the most traded companies are in, the credits go to keeping them current each quarter:
 * about 800 companies. Bundles from an older reader version come first of all. A bundle from another source with
 * the same or a later period is kept.
 *
 * DalalOS's data is for internal use: the log shows counts and field names only, never a company or a figure.
 */
import { createHash } from "node:crypto";
import { addDays, addMonths, istDate, type DataQualityIssue, type IsoDate } from "@fd/core";
import {
  assembleDalalosBundle, DalalosClient, DalalosError, DalalosMcpClient, encodeBundlePayload, readDalalosCompany, type DalalosReader, type FetchFn, type ToolCaller,
} from "@fd/data";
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
export const DALALOS_FREE_MCP_CREDITS = 500;
/** Credits one company can cost (annual + quarterly). */
export const CREDITS_PER_COMPANY = 2;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Results of a quarter are due 45 days after it ends, of a full year 60: by then the next ones should be out. */
const RESULTS_OUT_DAYS = 60;
/** A company whose next results were not there yet is read again after 30 days, one DalalOS has nothing for too; a failed read after 20 hours. */
export const DALALOS_RETRY_DAYS = 30;
const FAILED_RETRY_HOURS = 20;
/** At most this many companies are tried in one run (companies DalalOS does not know cost no credit). */
const MAX_TRIES_PER_RUN = 80;
/** The MCP server's allowance is dropped for the run after this many answers in a row that cannot be read. */
const MAX_UNREADABLE = 3;
const MONTH_END_YEARS = 6;

export interface DalalosJobOptions {
  /** The API key; without it the job does nothing. */
  apiKey: string | null;
  /** REST credits a month (the plan's allowance). */
  monthlyCredits?: number;
  /** MCP credits a month; 0 leaves the MCP server out. */
  monthlyMcpCredits?: number;
  /** Tests inject a fake MCP server. */
  mcpCaller?: ToolCaller;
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

/** Whether results later than the stored ones should be out: 60 days after the end of the quarter that follows them. */
export function newerResultsDue(latestPeriod: IsoDate | null | undefined, today: IsoDate): boolean {
  if (!latestPeriod) return true;
  const [y, m] = latestPeriod.split("-").map(Number) as [number, number];
  const nextQuarterEnd = new Date(Date.UTC(y, m + 3, 0)).toISOString().slice(0, 10); // the last day of the month 3 months on
  return addDays(nextQuarterEnd, RESULTS_OUT_DAYS) <= today;
}

/** Whether DalalOS should read a company now, from what is stored for it and its last read there. */
export function dalalosDue(read: FundamentalRead | undefined, bundle: BundleMeta | undefined, now: Date): boolean {
  if (bundle?.source === DALALOS_SOURCE && read?.readerVersion !== DALALOS_READER_VERSION) return true;
  if (bundle && !newerResultsDue(bundle.latestPeriod, istDate(now))) return false;
  if (!read || read.readerVersion !== DALALOS_READER_VERSION) return true;
  const age = now.getTime() - new Date(read.attemptedAt).getTime();
  return age >= (read.outcome === "failed" ? FAILED_RETRY_HOURS * HOUR : DALALOS_RETRY_DAYS * DAY - HOUR);
}

/** The reading order (see the module comment). `universe` is most traded first. */
export function dalalosOrder(
  universe: readonly string[],
  focusList: readonly string[],
  reads: ReadonlyMap<string, FundamentalRead>,
  bundles: ReadonlyMap<string, BundleMeta>,
  now: Date,
  force = false,
): string[] {
  const inUniverse = new Set(universe);
  const due = (s: string) => force || dalalosDue(reads.get(s), bundles.get(s), now);
  // its own bundles from an older reader first: they are known to be mapped less well
  const older = universe.filter((s) => bundles.get(s)?.source === DALALOS_SOURCE && reads.get(s)?.readerVersion !== DALALOS_READER_VERSION);
  return [...new Set([...older, ...focusList.filter((s) => inUniverse.has(s) && due(s)), ...universe.filter(due)])];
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

/** Where a run's stats keep each allowance's use. */
const STAT_KEYS = { rest: { credits: "credits", exhausted: "quotaExhausted" }, mcp: { credits: "mcpCredits", exhausted: "mcpQuotaExhausted" } } as const;
export type DalalosSurface = keyof typeof STAT_KEYS;

/** Today's share of one allowance's month: what is left spread evenly over the days left, today included. */
export function creditBudget(
  runs: ReadonlyArray<{ startedAt: string; stats: Record<string, unknown> }>, now: Date, monthly: number, surface: DalalosSurface = "rest",
): CreditBudget {
  const keys = STAT_KEYS[surface];
  const today = istDate(now);
  let spentThisMonth = 0;
  let spentToday = 0;
  let exhausted = false;
  for (const r of runs) {
    const used = r.stats[keys.credits];
    const c = typeof used === "number" && Number.isFinite(used) ? used : 0;
    spentThisMonth += c;
    if (istDate(new Date(r.startedAt)) === today) spentToday += c;
    if (r.stats[keys.exhausted] === 1) exhausted = true;
  }
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const daysLeft = daysInMonth - d + 1;
  const leftForMonth = Math.max(0, monthly - spentThisMonth);
  const todayShare = Math.ceil(Math.max(0, monthly - (spentThisMonth - spentToday)) / daysLeft) - spentToday;
  const allowance = exhausted ? 0 : Math.max(0, Math.min(leftForMonth, todayShare));
  return { spentThisMonth, spentToday, exhausted, allowance };
}

/** One allowance during a run. */
interface Pool {
  surface: DalalosSurface;
  label: string;
  client: DalalosReader;
  budget: CreditBudget;
  monthly: number;
  /** The most credits a company has cost here in this run: the next one is only started when that much is left. */
  costPerCompany: number;
  unreadable: number;
  waited: boolean;
  /** Closed for the rest of the run. */
  closed: boolean;
}

const roomFor = (p: Pool) => !p.closed && Math.min(p.budget.allowance - p.client.credits, p.client.creditsLeft ?? Infinity) >= p.costPerCompany;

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
  const monthlyMcp = opts.monthlyMcpCredits ?? DALALOS_FREE_MCP_CREDITS;
  const now = () => deps.now?.() ?? new Date();
  const wait = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return inRun(deps, DALALOS_RUN_KIND, { monthlyCredits: monthly, monthlyMcpCredits: monthlyMcp, symbols: opts.symbols?.length ?? null }, async (runId, stats, issues, meta) => {
    const db = deps.db;
    Object.assign(stats, {
      credits: 0, mcpCredits: 0, allowance: 0, mcpAllowance: 0, spentThisMonth: 0, mcpSpentThisMonth: 0, due: 0, tried: 0, stored: 0, kept: 0, noData: 0, failures: 0, alerts: 0,
    });

    // ---- the two allowances (this run's own row is RUNNING with no credits yet) ----
    const runs = await readRunStatsSince(db, DALALOS_RUN_KIND, istMonthStart(now()));
    const restBudget = creditBudget(runs, now(), monthly);
    const mcpBudget = creditBudget(runs, now(), monthlyMcp, "mcp");
    Object.assign(stats, {
      allowance: restBudget.allowance, spentThisMonth: restBudget.spentThisMonth, mcpAllowance: mcpBudget.allowance, mcpSpentThisMonth: mcpBudget.spentThisMonth,
    });
    const pool = (surface: DalalosSurface, label: string, budget: CreditBudget, month: number, client: DalalosReader): Pool => ({
      surface, label, client, budget, monthly: month, costPerCompany: CREDITS_PER_COMPANY, unreadable: 0, waited: false, closed: false,
    });
    const pools = [
      pool("mcp", "MCP", mcpBudget, monthlyMcp, new DalalosMcpClient({ apiKey, caller: opts.mcpCaller, minIntervalMs: opts.minIntervalMs, sleep: opts.sleep })),
      pool("rest", "REST", restBudget, monthly, new DalalosClient({ apiKey, fetchFn: opts.fetchFn, baseUrl: opts.baseUrl, minIntervalMs: opts.minIntervalMs, sleep: opts.sleep })),
    ];
    const used = () => pools.map((p) => `${p.label} ${p.budget.spentThisMonth + p.client.credits} of ${p.monthly}`).join(", ");
    if (!pools.some(roomFor)) {
      log(`fundamentals (DalalOS): ${pools.every((p) => p.budget.exhausted) ? "this month's credits are used up" : "today's share of the month's credits is used"} (${used()})`);
      return;
    }

    // ---- which companies ----
    const universe = opts.symbols ? [...opts.symbols] : await listActiveSymbolsByLiquidity(db);
    const focusList = await readFocusSymbols(db);
    const reads = await readFundamentalReads(db, DALALOS_SOURCE);
    const bundles = await readBundleMeta(db);
    const ordered = dalalosOrder(universe, focusList, reads, bundles, now(), opts.force);
    stats.due = ordered.length;
    const queue = ordered.slice(0, Math.min(opts.maxCompanies ?? MAX_TRIES_PER_RUN, MAX_TRIES_PER_RUN));
    if (!queue.length) {
      log("fundamentals (DalalOS): nothing due");
      return;
    }

    const identities = await readCompanyIdentities(db);
    const actions = await readScalingActions(db, queue);
    const unmapped = new Set<string>();
    const pending: FundamentalRead[] = [];
    const note = (symbol: string, code: string, message: string, severity: DataQualityIssue["severity"] = "INFO") =>
      issues.push({ entity: "FUNDAMENTAL", key: symbol, date: null, code, severity, message });
    const save = async () => {
      for (const p of pools) {
        stats[STAT_KEYS[p.surface].credits] = p.client.credits;
        if (p.client.creditsLeft != null) stats[p.surface === "mcp" ? "mcpCreditsLeftReported" : "creditsLeftReported"] = p.client.creditsLeft;
      }
      stats.calls = pools.reduce((n, p) => n + p.client.calls, 0);
      if (pending.length) await recordFundamentalReads(db, DALALOS_SOURCE, pending.splice(0), runId);
      await updateRunStats(db, runId, { ...stats });
    };
    /** Why each allowance closed, for the alert when none is left. */
    const refusals: DalalosError[] = [];

    try {
      for (let i = 0; i < queue.length; i++) {
        const p = pools.find(roomFor);
        if (!p) break;
        const symbol = queue[i]!;
        const at = now().toISOString();
        const done = (outcome: Outcome) => pending.push({ symbol, attemptedAt: at, outcome, readerVersion: DALALOS_READER_VERSION });
        const before = p.client.credits;
        stats.tried!++;
        try {
          const raw = await readDalalosCompany(p.client, symbol);
          p.unreadable = 0;
          p.costPerCompany = Math.max(p.costPerCompany, p.client.credits - before);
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
          const err = e instanceof DalalosError ? e : null;
          const close = (why: string) => {
            p.closed = true;
            log(`fundamentals (DalalOS): ${p.label} stopped: ${why}`);
          };
          /** The company was not the reason: it is tried again. */
          const again = () => {
            stats.tried!--;
            i--;
          };
          if (err?.problem === "unauthorized" || err?.problem === "not_in_plan") {
            refusals.push(err);
            close(err.problem === "unauthorized" ? "the key was refused" : "not allowed on the plan");
            again();
            continue;
          }
          if (err?.problem === "quota_exceeded") {
            stats[STAT_KEYS[p.surface].exhausted] = 1;
            close("this month's credits are used up; it rests until the 1st");
            again();
            continue;
          }
          if (err?.problem === "rate_limited") {
            if (p.waited) {
              meta.stopReason = "SOURCE_UNAVAILABLE";
              close("asked to slow down twice; the next run goes on");
            } else {
              p.waited = true;
              log(`fundamentals (DalalOS): ${p.label} asked to slow down; waiting a minute`);
              await wait(60_000);
            }
            again();
            continue;
          }
          // An outage or an unreadable answer may come from this one company, so it counts as failed and waits its
          // turn; otherwise it would head the queue, and stop the step, every day.
          if (err?.problem === "unavailable") {
            meta.stopReason = "SOURCE_UNAVAILABLE";
            close(`unavailable (${err.message}); the next run goes on`);
          } else if (err?.problem === "bad_response" && ++p.unreadable >= MAX_UNREADABLE) {
            meta.stopReason = "SOURCE_UNAVAILABLE";
            close(`${MAX_UNREADABLE} answers in a row could not be read: ${err.message}`);
          }
          stats.failures!++;
          note(symbol, "DALALOS_READ_FAILED", err ? `${err.problem}${err.reasonCode ? ` ${err.reasonCode}` : ""}: ${err.message}` : (e as Error).message, "WARNING");
          done("failed");
          await save();
        }
      }
    } finally {
      for (const p of pools) await p.client.close?.();
    }

    // an alert only when neither allowance can be used any more
    if (refusals.length && pools.every((p) => p.closed || p.budget.exhausted)) {
      const err = refusals.find((r) => r.problem === "unauthorized") ?? refusals[0]!;
      const refused = err.problem === "unauthorized";
      stats.alerts! += await addSystemAlerts(db, [alert(now(),
        refused ? `key-refused:${istDate(now())}` : `not-in-plan:${istDate(now()).slice(0, 7)}`,
        refused ? "DalalOS refused the API key" : "DalalOS's plan does not allow this read",
        refused
          ? "Company results from DalalOS are not updating. Make a new key at dalalos.in (Dashboard, Keys) and replace the GitHub secret DALALOS_API_KEY."
          : "Company results from DalalOS are not updating: DalalOS says the plan or account does not allow its financials. Check the account at dalalos.in.",
        err.status)], runId);
      meta.stopReason = "SOURCE_UNAVAILABLE";
    }
    await save();
    stats.unmappedFields = unmapped.size;
    // Field names only (e.g. "income.some_line"): they show what the mapping does not use yet.
    if (unmapped.size) log(`fundamentals (DalalOS): fields kept as reported only: ${[...unmapped].sort().join("; ")}`);
    log(`fundamentals (DalalOS): ${stats.stored} stored, ${stats.kept} kept, ${stats.noData} with no data, ${stats.failures} failed; credits used this month: ${used()}`);
  });
}
