/**
 * Ingestion CLI (server-side only). Examples:
 *   pnpm ingest status
 *   pnpm ingest indices --years 5
 *   pnpm ingest history --symbols RELIANCE,TCS --years 5
 *   pnpm ingest history --all --years 2          # every active instrument registered by `live`
 *   pnpm ingest breadth --years 1
 *   pnpm ingest live                              # delayed snapshot + universe registration
 *   pnpm ingest daily                             # scheduled end-of-day update (indices, breadth, history, live)
 *   pnpm ingest quality                           # recent runs and data-quality issues found so far
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { addMonths } from "@fd/core";
import { createNseCallers, NseHistoricalProvider, NseLiveProvider } from "@fd/data";
import { countRows, openDb, schema, summarizeIssues } from "@fd/db";
import { desc, eq } from "drizzle-orm";
import { DEFAULT_INDICES } from "./indices.js";
import { ingestBreadth, ingestIndices, ingestLiveSnapshot, ingestStockHistory } from "./jobs.js";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    years: { type: "string", default: "5" },
    symbols: { type: "string" },
    all: { type: "boolean", default: false },
    indices: { type: "string" },
  },
});

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);

async function main() {
  const cmd = positionals[0] ?? "status";
  const years = Math.min(5, Math.max(1, Number(values.years) || 5));
  const { bhavcopy, live } = createNseCallers();
  const handle = await openDb({ dataDir: process.env.PGLITE_DIR || resolve(REPO_ROOT, ".data/pglite") });
  const deps = { db: handle.db, bhavcopy, live, log };
  try {
    switch (cmd) {
      case "status": {
        const hist = await new NseHistoricalProvider(bhavcopy).getCacheStatus();
        const liveStatus = await new NseLiveProvider(live).getAllStocksStatus();
        console.log(JSON.stringify({ database: handle.kind, rows: await countRows(handle.db), nseBhavcopy: hist, nseLive: liveStatus }, null, 2));
        break;
      }
      case "indices": {
        const names = values.indices ? values.indices.split(",").map((s) => s.trim()) : [...DEFAULT_INDICES];
        console.log(await ingestIndices(deps, names, years));
        break;
      }
      case "history": {
        let symbols: string[];
        if (values.all) {
          const rows = await handle.db.select({ s: schema.instruments.symbol }).from(schema.instruments).where(eq(schema.instruments.isActive, true));
          symbols = rows.map((r) => r.s).sort();
          if (symbols.length === 0) throw new Error("No instruments registered yet: run `pnpm ingest live` first.");
        } else if (values.symbols) {
          symbols = values.symbols.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
        } else throw new Error("history needs --symbols A,B or --all");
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
        console.log(await ingestIndices(deps, [...DEFAULT_INDICES], years));
        const status = await new NseHistoricalProvider(bhavcopy).getCacheStatus();
        console.log(await ingestBreadth(deps, addMonths(status.to, -1), status.to));
        console.log(await ingestLiveSnapshot(deps));
        const rows = await handle.db.select({ s: schema.instruments.symbol }).from(schema.instruments).where(eq(schema.instruments.isActive, true));
        console.log(await ingestStockHistory(deps, rows.map((r) => r.s).sort(), years));
        break;
      }
      case "quality": {
        const runs = await handle.db
          .select({ kind: schema.ingestionRuns.kind, status: schema.ingestionRuns.status, startedAt: schema.ingestionRuns.startedAt, stats: schema.ingestionRuns.stats })
          .from(schema.ingestionRuns)
          .orderBy(desc(schema.ingestionRuns.startedAt))
          .limit(20);
        console.log(JSON.stringify({ database: handle.kind, rows: await countRows(handle.db), recentRuns: runs, issues: await summarizeIssues(handle.db) }, null, 2));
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
