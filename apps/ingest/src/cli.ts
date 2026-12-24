/**
 * Ingestion CLI (server-side only). Examples:
 *   pnpm ingest status
 *   pnpm ingest indices --years 5
 *   pnpm ingest history --symbols RELIANCE,TCS --years 5
 *   pnpm ingest history --all --years 2          # every active instrument registered by `live`, most traded first
 *   pnpm ingest history --top 500 --years 5      # the 500 most traded active instruments
 *   pnpm ingest breadth --years 1
 *   pnpm ingest live                              # delayed snapshot + universe registration
 *   pnpm ingest analytics [--full]                # breadth, market regime and sector strength from stored data
 *   pnpm ingest daily [--full]                    # scheduled update and resumable backfill (see below); --full: analytics for every session
 *   pnpm ingest quality                           # recent runs and data-quality issues found so far
 *   pnpm ingest backtest --horizon SWING [--from D] [--to D] [--every N] [--symbols A,B] [--out trades.json]
 *                                                 # signal rules over history (Phase 6), on the database's stocks
 *   pnpm ingest forward [--out outcomes.json]     # paper record: what every new buy signal went on to do (Phase 6)
 *   pnpm ingest alerts                            # check holdings, plans, watchlists and the market at the latest session (Phase 8b)
 *   pnpm ingest notify [--test]                   # send new alerts by Telegram (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID); --test: a test message
 *   pnpm ingest live-alerts                       # during the session: stops, targets, watchlist levels and entry zones at NSE's
 *                                                 # live prices (delayed 1–3 min), then Telegram; does nothing outside market hours
 *   pnpm ingest fundamentals [--symbols A,B] [--max-companies N] [--force]
 *                                                 # company results from Upstox's fundamentals API (UPSTOX_ANALYTICS_TOKEN);
 *                                                 # does nothing without the token (also a step of `daily`)
 *   pnpm ingest dalalos [--symbols A,B] [--max-companies N] [--force]
 *                                                 # company results from DalalOS (DALALOS_API_KEY) within the month's credits
 *                                                 # (the free plan's 500 MCP + 50 REST; DALALOS_MONTHLY_MCP_CREDITS and
 *                                                 # DALALOS_MONTHLY_CREDITS change them); also a step of `daily`
 *   pnpm ingest macro                             # rupee, Brent, US yields, India's repo rate and inflation (open data, no key)
 *   pnpm ingest news                              # headlines that name a listed company or are about the economy (GDELT)
 *   pnpm ingest stockscans-sync --sign-in         # ON THE OWNER'S COMPUTER, once: connect StockScans (click Allow in the browser)
 *   pnpm ingest stockscans-sync [--symbols A,B] [--max-companies N] [--force]
 *                                                 # ON THE OWNER'S COMPUTER: company results from StockScans into the portal's
 *                                                 # database (DATABASE_URL in .env); see docs/DATA_PIPELINE.md, "StockScans sync"
 *   pnpm ingest macro-study --trades backtest.json # would macro readings have improved a backtest's calls? (reads only)
 *
 * Budgets (any command): --max-minutes N stops starting new work after N minutes; --max-db-mb N (or MAX_DB_MB)
 * stops once the database reaches N MB. Either way the run ends PARTIAL and the next run resumes.
 *
 * `daily` runs, in order: index history (--years), the delayed live snapshot (which registers the universe and
 * its turnover), stock history for the --top most traded (--years), market breadth (--years), stock history for
 * every other active stock (--rest-years), then analytics, the forward (paper) record, alerts and their Telegram
 * message. Source steps stop starting once the time budget is reached; the steps from analytics on make no source
 * calls and always run. A step that fails does not stop the steps after it; the command exits with an error at the end.
 *
 * Prices: NSE's official MCP feeds only (nse-bhavcopy and cm-market). NSE's website terms forbid systematic or
 * automated data collection, so since 9 December 2026 nothing here downloads from nseindia.com, its archives or
 * niftyindices.com. The code that read those files (filings, index archive, classification) stays in the
 * repository, unused.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { addMonths } from "@fd/core";
import { createNseCallers, NseHistoricalProvider, NseLiveProvider, type ToolCaller } from "@fd/data";
import { countRows, databaseSizeBytes, listActiveSymbolsByLiquidity, openDb, readSignalOutcomes, schema, summarizeIssues } from "@fd/db";
import { desc } from "drizzle-orm";
import { readFileSync, writeFileSync } from "node:fs";
import { runAlerts, runNotify, sendTelegram, TEST_MESSAGE, telegramFromEnv } from "./alerts.js";
import { runAnalytics, summarizeSignals } from "./analytics.js";
import { runBacktest } from "./backtest.js";
import { runForward } from "./forward.js";
import { DEFAULT_INDICES } from "./indices.js";
import { ingestBreadth, ingestIndices, ingestLiveSnapshot, ingestStockHistory, type Budget, type JobDeps } from "./jobs.js";
import { runDalalosFundamentals } from "./fundamentals-dalalos.js";
import { runUpstoxFundamentals } from "./fundamentals-upstox.js";
import { liveSessionToday, runLiveAlerts } from "./live-alerts.js";
import { runMacroStudy } from "./macro-study.js";
import { runMacro, runNews } from "./open-data.js";
import { connectionFile, runStockScansSync, signInToStockScans } from "./stockscans-sync.js";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    years: { type: "string", default: "5" },
    "rest-years": { type: "string", default: "2" },
    symbols: { type: "string" },
    all: { type: "boolean", default: false },
    top: { type: "string" },
    indices: { type: "string" },
    "max-minutes": { type: "string" },
    "max-db-mb": { type: "string" },
    full: { type: "boolean", default: false },
    horizon: { type: "string", default: "SWING" },
    from: { type: "string" },
    to: { type: "string" },
    every: { type: "string" },
    out: { type: "string" },
    trades: { type: "string" },
    test: { type: "boolean", default: false },
    "sign-in": { type: "boolean", default: false },
    "max-companies": { type: "string" },
    force: { type: "boolean", default: false },
  },
});

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);

const yearsArg = (v: string | undefined, d: number) => Math.min(5, Math.max(1, Number(v) || d));
const positiveArg = (v: string | undefined): number | undefined => {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) && n > 0 ? n : undefined;
};

async function main() {
  const cmd = positionals[0] ?? "status";
  if (cmd === "notify" && values.test) {
    // needs no database: proves the bot's secrets work
    const telegram = telegramFromEnv();
    if (!telegram) throw new Error("Telegram is not set up: add the repository secrets TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID");
    await sendTelegram(telegram, TEST_MESSAGE);
    log("notify: test message sent");
    return;
  }
  if (cmd === "stockscans-sync" && values["sign-in"]) {
    // needs no database: the sign-in is kept in a file on this computer
    await signInToStockScans({ file: connectionFile(), mcpUrl: process.env.STOCKSCANS_MCP_URL || undefined, log });
    log("Next: pnpm ingest stockscans-sync");
    return;
  }
  // The sync writes to the portal's database, never to a local stand-in by mistake.
  if (cmd === "stockscans-sync" && !process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set: put the portal's database address in the .env file at the repository root first");
  }
  const symbolsArg = values.symbols?.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const years = yearsArg(values.years, 5);
  const restYears = Math.min(years, yearsArg(values["rest-years"], 2));
  const top = positiveArg(values.top);
  const maxMinutes = positiveArg(values["max-minutes"]);
  const maxDbMb = positiveArg(values["max-db-mb"] ?? process.env.MAX_DB_MB);
  const budget: Budget = {
    ...(maxMinutes ? { deadline: Date.now() + maxMinutes * 60_000 } : {}),
    ...(maxDbMb ? { maxDbBytes: maxDbMb * 1024 * 1024 } : {}),
  };
  const outOfTime = () => budget.deadline != null && Date.now() >= budget.deadline;

  const { bhavcopy, live } = createNseCallers();
  if (cmd === "live-alerts") {
    try {
      await liveAlerts(bhavcopy, live);
    } finally {
      await bhavcopy.close();
      await live.close();
    }
    return;
  }
  const handle = await openDb({ dataDir: process.env.PGLITE_DIR || resolve(REPO_ROOT, ".data/pglite") });
  const deps: JobDeps = { db: handle.db, bhavcopy, live, log, budget };
  const sizeMb = async () => Math.round((await databaseSizeBytes(handle.db)) / 1024 / 1024);
  try {
    switch (cmd) {
      case "status": {
        const hist = await new NseHistoricalProvider(bhavcopy).getCacheStatus();
        const liveStatus = await new NseLiveProvider(live).getAllStocksStatus();
        console.log(JSON.stringify({ database: handle.kind, sizeMb: await sizeMb(), rows: await countRows(handle.db), nseBhavcopy: hist, nseLive: liveStatus }, null, 2));
        break;
      }
      case "indices": {
        const names = values.indices ? values.indices.split(",").map((s) => s.trim()) : [...DEFAULT_INDICES];
        console.log(await ingestIndices(deps, names, years));
        break;
      }
      case "history": {
        let symbols: string[];
        if (values.all || top) {
          symbols = await listActiveSymbolsByLiquidity(handle.db, values.all ? undefined : top);
          if (symbols.length === 0) throw new Error("No instruments registered yet: run `pnpm ingest live` first.");
        } else if (values.symbols) {
          symbols = values.symbols.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
        } else throw new Error("history needs --symbols A,B, --top N or --all");
        console.log(await ingestStockHistory(deps, symbols, years));
        break;
      }
      case "breadth": {
        const status = await new NseHistoricalProvider(bhavcopy).getCacheStatus();
        console.log(await ingestBreadth(deps, addMonths(status.to, -12 * years), status.to));
        break;
      }
      case "live":
        console.log(await ingestLiveSnapshot(deps));
        break;
      case "analytics": {
        const { result, ...stats } = await runAnalytics(deps, { full: values.full });
        console.log(stats);
        console.log(JSON.stringify(summarize(result), null, 2));
        break;
      }
      case "daily": {
        let analyticsSkipped = false;
        // [name, run, makes source calls (skipped once the time budget is reached)]
        const steps: Array<[string, () => Promise<unknown>, boolean]> = [
          ["index history", () => ingestIndices(deps, [...DEFAULT_INDICES], years), true],
          ["live snapshot", () => ingestLiveSnapshot(deps), true],
          [`stock history, ${top ?? 1000} most traded, ${years}y`, async () => ingestStockHistory(deps, await listActiveSymbolsByLiquidity(handle.db, top ?? 1000), years), true],
          ["market breadth", async () => {
            const status = await new NseHistoricalProvider(bhavcopy).getCacheStatus();
            return ingestBreadth(deps, addMonths(status.to, -12 * years), status.to);
          }, true],
          [`stock history, all active, ${restYears}y`, async () => ingestStockHistory(deps, await listActiveSymbolsByLiquidity(handle.db), restYears), true],
          // Company results from Upstox before the analytics use them; does nothing without the token.
          ["fundamentals (Upstox)", () => runUpstoxFundamentals(deps, { token: process.env.UPSTOX_ANALYTICS_TOKEN || null, maxMinutes: 25 }), true],
          // Company results from DalalOS, within the free plan's monthly credits; does nothing without the key.
          ["fundamentals (DalalOS)", () => runDalalosFundamentals(deps, { apiKey: process.env.DALALOS_API_KEY || null, monthlyCredits: positiveArg(process.env.DALALOS_MONTHLY_CREDITS), monthlyMcpCredits: positiveArg(process.env.DALALOS_MONTHLY_MCP_CREDITS) }), true],
          // Open data (free to reuse with attribution): macro readings, and headlines before the analytics check them.
          ["macro readings", () => runMacro(deps), true],
          ["news headlines", () => runNews(deps), true],
          ["analytics", async () => {
            // On GitHub Actions a repeat with the same commit and unchanged data is skipped (network transfer).
            const { result, ...stats } = await runAnalytics({ ...deps, budget: undefined }, { full: values.full, skipUnchangedFor: process.env.GITHUB_SHA ?? null });
            analyticsSkipped = !!stats.skipped;
            return stats.skipped ? stats : { ...stats, summary: summarize(result) };
          }, false],
          ["forward (paper) record", async () => {
            // Same commit and unchanged data (analytics skipped): the outcomes cannot have changed either.
            if (analyticsSkipped) return { skipped: true };
            const { summaries, ...stats } = await runForward({ ...deps, budget: undefined });
            return { ...stats, summaries: summaries.map(briefForward) };
          }, false],
          // Always: the user's levels and lists can change between loads. Counts only in the (public) log.
          ["alerts", () => runAlerts({ ...deps, budget: undefined }), false],
          ["telegram", () => runNotify({ ...deps, budget: undefined }, { telegram: telegramFromEnv(), webUrl: process.env.WEB_URL ?? null }), false],
        ];
        const failed: string[] = [];
        for (const [name, run, usesSources] of steps) {
          if (usesSources && outOfTime()) {
            log(`daily: time budget reached; skipped ${name} (the next run resumes)`);
            continue;
          }
          log(`daily: ${name}`);
          try {
            console.log(JSON.stringify(await run(), null, 2));
          } catch (err) {
            failed.push(name);
            log(`daily: ${name} FAILED: ${err instanceof Error ? err.message : String(err)}; continuing with the next step`);
          }
        }
        log(`daily: done; database ${await sizeMb()} MB`);
        if (failed.length) throw new Error(`daily: ${failed.length} step(s) failed: ${failed.join(", ")}`);
        break;
      }
      case "backtest": {
        const horizon = (values.horizon ?? "SWING").toUpperCase();
        if (horizon !== "SWING" && horizon !== "POSITIONAL") throw new Error("backtest --horizon is SWING or POSITIONAL (investment needs fundamentals)");
        const isDate = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
        const { summary, trades: _trades, ...stats } = await runBacktest(deps, {
          horizon, from: isDate(values.from), to: isDate(values.to), every: positiveArg(values.every),
          symbols: values.symbols?.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean), code: process.env.GITHUB_SHA ?? null,
          universe: "stored", archiveCacheDir: null,
          // the file is written before the summary is stored, so a failed database write loses no result
          beforeStore: values.out ? (s, t) => writeFileSync(values.out!, JSON.stringify({ summary: s, trades: t })) : undefined,
        });
        console.log(JSON.stringify({ ...stats, summary }, null, 2));
        break;
      }
      case "fundamentals":
        console.log(JSON.stringify(await runUpstoxFundamentals(deps, {
          token: process.env.UPSTOX_ANALYTICS_TOKEN || null, maxMinutes: maxMinutes ?? 25, maxCompanies: positiveArg(values["max-companies"]), symbols: symbolsArg, force: values.force,
        }), null, 2));
        break;
      case "dalalos":
        console.log(JSON.stringify(await runDalalosFundamentals(deps, {
          apiKey: process.env.DALALOS_API_KEY || null, monthlyCredits: positiveArg(process.env.DALALOS_MONTHLY_CREDITS), monthlyMcpCredits: positiveArg(process.env.DALALOS_MONTHLY_MCP_CREDITS),
          maxCompanies: positiveArg(values["max-companies"]), symbols: symbolsArg, force: values.force,
        }), null, 2));
        break;
      case "stockscans-sync":
        console.log(JSON.stringify(await runStockScansSync(deps, {
          file: connectionFile(), mcpUrl: process.env.STOCKSCANS_MCP_URL || undefined,
          maxMinutes: maxMinutes ?? 30, maxCompanies: positiveArg(values["max-companies"]), symbols: symbolsArg, force: values.force,
        }), null, 2));
        break;
      case "macro":
        console.log(JSON.stringify(await runMacro(deps), null, 2));
        break;
      case "news":
        console.log(JSON.stringify(await runNews(deps), null, 2));
        break;
      case "macro-study":
        if (!values.trades) throw new Error("macro-study needs --trades <the backtest's result file>");
        console.log(JSON.stringify(await runMacroStudy(handle.db, JSON.parse(readFileSync(values.trades, "utf8"))), null, 2));
        break;
      case "alerts":
        console.log(JSON.stringify(await runAlerts(deps), null, 2));
        break;
      case "notify":
        console.log(JSON.stringify(await runNotify(deps, { telegram: telegramFromEnv(), webUrl: process.env.WEB_URL ?? null }), null, 2));
        break;
      case "forward": {
        const { summaries, ...stats } = await runForward(deps);
        if (values.out) writeFileSync(values.out, JSON.stringify({ summaries, outcomes: await readSignalOutcomes(handle.db) }));
        console.log(JSON.stringify({ ...stats, summaries }, null, 2));
        break;
      }
      case "quality": {
        const runs = await handle.db
          .select({ kind: schema.ingestionRuns.kind, status: schema.ingestionRuns.status, startedAt: schema.ingestionRuns.startedAt, stats: schema.ingestionRuns.stats })
          .from(schema.ingestionRuns)
          .orderBy(desc(schema.ingestionRuns.startedAt))
          .limit(20);
        console.log(JSON.stringify({ database: handle.kind, sizeMb: await sizeMb(), rows: await countRows(handle.db), recentRuns: runs, issues: await summarizeIssues(handle.db) }, null, 2));
        break;
      }
      default:
        throw new Error(`unknown command "${cmd}"`);
    }
  } finally {
    await bhavcopy.close();
    await live.close();
    await handle.close();
  }
}

/**
 * `live-alerts`: finds out first, with one call to NSE's feed, whether there is a session to check, and opens the
 * database only then (each opening wakes the free database's compute). New alerts go out by Telegram at once.
 */
async function liveAlerts(bhavcopy: ToolCaller, live: ToolCaller) {
  const provider = new NseLiveProvider(live);
  const check = await liveSessionToday(provider, new Date());
  if (!check.open) {
    log(`live-alerts: nothing checked: ${check.reason}`);
    return;
  }
  const handle = await openDb({ dataDir: process.env.PGLITE_DIR || resolve(REPO_ROOT, ".data/pglite") });
  try {
    const deps: JobDeps = { db: handle.db, bhavcopy, live, log };
    const run = await runLiveAlerts(deps, { provider, date: check.date });
    console.log(JSON.stringify(run, null, 2));
    // only when this run found something: unsent alerts of earlier runs go with the next one, or after the daily load
    if (run.newAlerts > 0) console.log(JSON.stringify(await runNotify(deps, { telegram: telegramFromEnv(), webUrl: process.env.WEB_URL ?? null }), null, 2));
  } finally {
    await handle.close();
  }
}

/** The headline numbers of the forward record, for logs. */
function briefForward(s: Awaited<ReturnType<typeof runForward>>["summaries"][number]) {
  const c = s.closed;
  const pct = (x: number | null) => (x == null ? null : Number(x.toFixed(2)));
  return {
    horizon: s.horizon, counts: s.counts, firstSignal: s.firstSignal, asOf: s.asOf,
    closed: { trades: c.trades, winRate: pct(c.winRate), expectancyPct: pct(c.expectancyPct), expectancyLowPct: pct(c.expectancyLowPct), expectancyHighPct: pct(c.expectancyHighPct) },
    excessVsNifty: { trades: s.excessVsBenchmark.trades, meanPct: pct(s.excessVsBenchmark.meanPct) },
  };
}

/** The headline numbers of an analytics run, for logs. */
function summarize(r: Awaited<ReturnType<typeof runAnalytics>>["result"]) {
  const g = r.regime;
  const top = (rep: typeof r.sectorIndices) => rep?.sectors.filter((s) => s.rank != null).slice(0, 5).map((s) => `${s.name} (${s.score?.toFixed(0)}, ${s.quadrant ?? "n/a"})`) ?? [];
  return {
    latest: r.latest,
    regime: g && {
      label: g.label, score: g.score, trend: g.trend.score, breadth: g.breadth.score, since: g.since, sessions: g.sessionsInRegime,
      volatility: g.volatility.state, vix: g.volatility.vix, leadership: g.leadership.state, notes: g.notes,
    },
    leadingSectorIndices: top(r.sectorIndices),
    leadingThemes: top(r.thematicIndices),
    leadingSectorComposites: top(r.sectorComposites),
    scores: r.scoreSummary,
    fundamentals: r.fundamentals,
    highestSwing: highest(r.scores, "SWING"),
    highestPositional: highest(r.scores, "POSITIONAL"),
    // Signals: decision support from rule-based scores, not investment advice.
    signals: summarizeSignals(r.signals, r.signalChanges),
    swingBuys: buys(r.signals, "SWING"),
    positionalBuys: buys(r.signals, "POSITIONAL"),
    signalChanges: r.signalChanges.slice(0, 15).map((c) => `${c.symbol} ${c.horizon.toLowerCase()}: ${c.change}`),
  };
}

function buys(sigs: Awaited<ReturnType<typeof runAnalytics>>["result"]["signals"], h: "SWING" | "POSITIONAL", n = 10) {
  return sigs
    .filter((s) => s.horizon === h && (s.recommendation === "BUY" || s.recommendation === "STRONG_BUY") && s.plan)
    .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0) || (b.composite ?? 0) - (a.composite ?? 0))
    .slice(0, n)
    .map((s) => `${s.symbol} ${s.recommendation} (confidence ${s.confidence}, ${s.plan!.entryType.toLowerCase()} ${s.plan!.entryLow.toFixed(2)}–${s.plan!.entryHigh.toFixed(2)}, stop ${s.plan!.stop.toFixed(2)}, ${s.plan!.rewardRisk1.toFixed(1)}R)`);
}

function highest(scores: Awaited<ReturnType<typeof runAnalytics>>["result"]["scores"], h: "SWING" | "POSITIONAL" | "INVESTMENT", n = 10) {
  return scores
    .filter((s) => s.horizons[h].status === "SCORED")
    .sort((a, b) => b.horizons[h].composite! - a.horizons[h].composite!)
    .slice(0, n)
    .map((s) => `${s.symbol} ${s.horizons[h].composite!.toFixed(0)} (${s.sector ?? "no sector"}, risk ${s.risk.level ?? "n/a"})`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  // a wrapped driver error (e.g. drizzle's "Failed query") keeps the database's own message in `cause`
  const cause = (err as { cause?: unknown } | null)?.cause;
  if (cause) console.error("cause:", cause instanceof Error ? `${cause.message}${(cause as { code?: string }).code ? ` (${(cause as { code?: string }).code})` : ""}` : cause);
  process.exit(1);
});
