/**
 * Ingestion CLI (server-side only). Examples:
 *   pnpm ingest status
 *   pnpm ingest indices --years 5
 *   pnpm ingest history --symbols RELIANCE,TCS --years 5
 *   pnpm ingest history --all --years 2          # every active instrument registered by `live`, most traded first
 *   pnpm ingest history --top 500 --years 5      # the 500 most traded active instruments
 *   pnpm ingest breadth --years 1
 *   pnpm ingest live                              # delayed snapshot + universe registration
 *   pnpm ingest daily                             # scheduled update and resumable backfill (see below)
 *   pnpm ingest quality                           # recent runs and data-quality issues found so far
 *
 * Budgets (any command): --max-minutes N stops starting new work after N minutes; --max-db-mb N (or MAX_DB_MB)
 * stops once the database reaches N MB. Either way the run ends PARTIAL and the next run resumes.
 *
 * `daily` runs, in order, until a budget is reached: index history (--years), the delayed live snapshot (which
 * registers the universe and its turnover), stock history for the --top most traded (--years), market breadth
 * (--years), then stock history for every other active stock (--rest-years).
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { addMonths } from "@fd/core";
import { createNseCallers, NseHistoricalProvider, NseLiveProvider } from "@fd/data";
import { countRows, databaseSizeBytes, listActiveSymbolsByLiquidity, openDb, schema, summarizeIssues } from "@fd/db";
import { desc } from "drizzle-orm";
import { DEFAULT_INDICES } from "./indices.js";
import { ingestBreadth, ingestIndices, ingestLiveSnapshot, ingestStockHistory, type Budget, type JobDeps } from "./jobs.js";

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
      case "daily": {
        const steps: Array<[string, () => Promise<unknown>]> = [
          ["index history", () => ingestIndices(deps, [...DEFAULT_INDICES], years)],
          ["live snapshot", () => ingestLiveSnapshot(deps)],
          [`stock history, ${top ?? 1000} most traded, ${years}y`, async () => ingestStockHistory(deps, await listActiveSymbolsByLiquidity(handle.db, top ?? 1000), years)],
          ["market breadth", async () => {
            const status = await new NseHistoricalProvider(bhavcopy).getCacheStatus();
            return ingestBreadth(deps, addMonths(status.to, -12 * years), status.to);
          }],
          [`stock history, all active, ${restYears}y`, async () => ingestStockHistory(deps, await listActiveSymbolsByLiquidity(handle.db), restYears)],
        ];
        for (const [name, run] of steps) {
          if (outOfTime()) {
            log(`daily: time budget reached; skipped ${name} (the next run resumes)`);
            continue;
          }
          log(`daily: ${name}`);
          console.log(await run());
        }
        log(`daily: done; database ${await sizeMb()} MB`);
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

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
