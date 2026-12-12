import type { CorporateAction, DailyBar, DataQualityIssue, IndexBar, IsoDate, LiveIndexValue, LiveQuote, MarketBreadth, Provenance } from "@fd/core";
import { and, asc, desc, eq, getTableColumns, gte, inArray, lt, lte, ne, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Db } from "./client.js";
import {
  corporateActions,
  dailyBars,
  dataQualityIssues,
  indexBars,
  ingestionRuns,
  ingestionWatermarks,
  instruments,
  liveIndexValues,
  liveQuotes,
  marketBreadth,
} from "./schema.js";

const BATCH = 500;

const prov = (p: Provenance) => ({
  source: p.source,
  tool: p.tool,
  retrievedAt: p.retrievedAt,
  exchangeTs: p.exchangeTimestamp,
  runId: p.ingestionRunId,
});

/**
 * `set` clause for an upsert: every listed property (JS key) takes the incoming row's value,
 * `excluded."<db column>"`. Keys are checked against the table so a typo fails loudly.
 */
export function excluded<T extends PgTable>(table: T, keys: ReadonlyArray<keyof T["_"]["columns"] & string>) {
  const cols = getTableColumns(table) as Record<string, { name: string }>;
  return Object.fromEntries(
    keys.map((k) => {
      const col = cols[k];
      if (!col) throw new Error(`unknown column ${k}`);
      return [k, sql.raw(`excluded."${col.name}"`)];
    }),
  );
}

/** Keeps the last row per key: Postgres rejects an upsert that touches the same row twice in one statement. */
function dedupe<T>(rows: readonly T[], key: (r: T) => string): T[] {
  const m = new Map<string, T>();
  for (const r of rows) m.set(key(r), r);
  return [...m.values()];
}

async function inBatches<T>(rows: readonly T[], fn: (batch: T[]) => Promise<unknown>): Promise<number> {
  for (let i = 0; i < rows.length; i += BATCH) await fn(rows.slice(i, i + BATCH));
  return rows.length;
}

// ---------- lineage ----------

/** `startedAt` (ISO) defaults to the database's clock; a job with an injected clock passes its own, so the run's
 * start agrees with the dates the job works out from that clock (e.g. which credits were spent "today"). */
export async function startRun(db: Db, kind: string, params: Record<string, unknown>, startedAt?: string): Promise<string> {
  const [row] = await db
    .insert(ingestionRuns)
    .values({ kind, status: "RUNNING", params, ...(startedAt ? { startedAt } : {}) })
    .returning({ id: ingestionRuns.id });
  return row!.id;
}

/** The stats of every run of `kind` started at or after `since` (ISO timestamp), oldest first: e.g. credits a source used this month. */
export async function readRunStatsSince(db: Db, kind: string, since: string): Promise<Array<{ startedAt: string; stats: Record<string, unknown> }>> {
  const rows = await db
    .select({ startedAt: ingestionRuns.startedAt, stats: ingestionRuns.stats })
    .from(ingestionRuns)
    .where(and(eq(ingestionRuns.kind, kind), gte(ingestionRuns.startedAt, since)))
    .orderBy(asc(ingestionRuns.startedAt));
  return rows.map((r) => ({ startedAt: r.startedAt, stats: (r.stats ?? {}) as Record<string, unknown> }));
}

/** Writes a running job's stats so far (a job killed mid-run still leaves what it used, such as credits). */
export async function updateRunStats(db: Db, id: string, stats: Record<string, unknown>): Promise<void> {
  await db.update(ingestionRuns).set({ stats }).where(eq(ingestionRuns.id, id));
}

export async function finishRun(
  db: Db,
  id: string,
  status: "SUCCEEDED" | "PARTIAL" | "FAILED",
  stats: Record<string, unknown>,
  error: string | null = null,
): Promise<void> {
  await db
    .update(ingestionRuns)
    .set({ status, stats, error, finishedAt: new Date().toISOString() })
    .where(eq(ingestionRuns.id, id));
}

/** The most recent finished run of a kind (RUNNING rows, including ones a crash left behind, are skipped). */
export async function lastFinishedRun(db: Db, kind: string) {
  const [row] = await db
    .select({ id: ingestionRuns.id, status: ingestionRuns.status, params: ingestionRuns.params, stats: ingestionRuns.stats, startedAt: ingestionRuns.startedAt })
    .from(ingestionRuns)
    .where(and(eq(ingestionRuns.kind, kind), ne(ingestionRuns.status, "RUNNING")))
    .orderBy(desc(ingestionRuns.startedAt))
    .limit(1);
  return row ?? null;
}

export async function recordIssues(db: Db, runId: string | null, issues: readonly DataQualityIssue[]): Promise<number> {
  return inBatches(issues, (b) =>
    db
      .insert(dataQualityIssues)
      .values(b.map((i) => ({ runId, entity: i.entity, key: i.key, date: i.date, code: i.code, severity: i.severity, message: i.message })))
      .onConflictDoNothing(),
  );
}

// ---------- writes (all idempotent upserts) ----------

export async function upsertDailyBars(db: Db, bars: readonly DailyBar[]): Promise<number> {
  return inBatches(dedupe(bars, (x) => `${x.symbol}|${x.series}|${x.date}`), (b) =>
    db
      .insert(dailyBars)
      .values(
        b.map((x) => ({
          symbol: x.symbol, series: x.series, date: x.date, open: x.open, high: x.high, low: x.low, close: x.close,
          prevClose: x.prevClose, last: x.last, volume: x.volume, tradedValue: x.tradedValue, vwap: x.vwap,
          deliveryQty: x.deliveryQty, ...prov(x.provenance),
        })),
      )
      .onConflictDoUpdate({
        target: [dailyBars.symbol, dailyBars.series, dailyBars.date],
        set: excluded(dailyBars, ["open", "high", "low", "close", "prevClose", "last", "volume", "tradedValue", "vwap", "deliveryQty", "source", "tool", "retrievedAt", "exchangeTs", "runId"]),
      }),
  );
}

export async function upsertIndexBars(db: Db, bars: readonly IndexBar[]): Promise<number> {
  return inBatches(dedupe(bars, (x) => `${x.indexName}|${x.date}`), (b) =>
    db
      .insert(indexBars)
      .values(
        b.map((x) => ({
          indexName: x.indexName, date: x.date, open: x.open, high: x.high, low: x.low, close: x.close, volume: x.volume,
          turnoverCr: x.turnoverCr, pe: x.pe, pb: x.pb, divYield: x.divYield, ...prov(x.provenance),
        })),
      )
      .onConflictDoUpdate({
        target: [indexBars.indexName, indexBars.date],
        set: excluded(indexBars, ["open", "high", "low", "close", "volume", "turnoverCr", "pe", "pb", "divYield", "source", "tool", "retrievedAt", "exchangeTs", "runId"]),
      }),
  );
}

export async function upsertCorporateActions(db: Db, actions: readonly CorporateAction[]): Promise<number> {
  return inBatches(dedupe(actions, (a) => `${a.symbol}|${a.exDate}|${a.purpose}`), (b) =>
    db
      .insert(corporateActions)
      .values(b.map((a) => ({ symbol: a.symbol, exDate: a.exDate, actionType: a.actionType, purpose: a.purpose, adjustmentFactor: a.adjustmentFactor, ...prov(a.provenance) })))
      .onConflictDoUpdate({
        target: [corporateActions.symbol, corporateActions.exDate, corporateActions.purpose],
        set: excluded(corporateActions, ["actionType", "adjustmentFactor", "source", "tool", "retrievedAt", "runId"]),
      }),
  );
}

export async function upsertBreadth(db: Db, rows: readonly MarketBreadth[]): Promise<number> {
  return inBatches(dedupe(rows, (r) => r.date), (b) =>
    db
      .insert(marketBreadth)
      .values(b.map((r) => ({ date: r.date, totalStocks: r.totalStocks, advances: r.advances, declines: r.declines, unchanged: r.unchanged, adRatio: r.adRatio, totalVolume: r.totalVolume, ...prov(r.provenance) })))
      .onConflictDoUpdate({
        target: marketBreadth.date,
        set: excluded(marketBreadth, ["totalStocks", "advances", "declines", "unchanged", "adRatio", "totalVolume", "source", "tool", "retrievedAt", "runId"]),
      }),
  );
}

export async function upsertLiveQuotes(db: Db, quotes: readonly LiveQuote[]): Promise<number> {
  return inBatches(dedupe(quotes, (q) => q.symbol), (b) =>
    db
      .insert(liveQuotes)
      .values(
        b.map((q) => ({
          symbol: q.symbol, series: q.series, last: q.last, open: q.open, high: q.high, low: q.low, prevClose: q.prevClose,
          change: q.change, pctChange: q.pctChange, volume: q.volume, valueCr: q.valueCr, high52w: q.high52w, low52w: q.low52w,
          ...prov(q.provenance),
        })),
      )
      .onConflictDoUpdate({
        target: liveQuotes.symbol,
        set: excluded(liveQuotes, ["series", "last", "open", "high", "low", "prevClose", "change", "pctChange", "volume", "valueCr", "high52w", "low52w", "source", "tool", "retrievedAt", "exchangeTs", "runId"]),
      }),
  );
}

export async function upsertLiveIndices(db: Db, values: readonly LiveIndexValue[]): Promise<number> {
  return inBatches(dedupe(values, (v) => v.indexName), (b) =>
    db
      .insert(liveIndexValues)
      .values(b.map((v) => ({ indexName: v.indexName, group: v.group, last: v.last, previousClose: v.previousClose, change: v.change, pctChange: v.pctChange, open: v.open, high: v.high, low: v.low, ...prov(v.provenance) })))
      .onConflictDoUpdate({
        target: liveIndexValues.indexName,
        set: excluded(liveIndexValues, ["group", "last", "previousClose", "change", "pctChange", "open", "high", "low", "source", "tool", "retrievedAt", "exchangeTs", "runId"]),
      }),
  );
}

/** Registers NSE mainboard symbols seen in the live equity feed (classification is filled from StockScans later). */
export async function upsertInstrumentsFromQuotes(db: Db, quotes: ReadonlyArray<Pick<LiveQuote, "symbol" | "series" | "provenance">>): Promise<number> {
  return inBatches(dedupe(quotes, (q) => q.symbol), (b) =>
    db
      .insert(instruments)
      .values(b.map((q) => ({ exchange: "NSE", symbol: q.symbol, series: q.series, isActive: true, lastSeen: q.provenance.retrievedAt, ...prov(q.provenance) })))
      .onConflictDoUpdate({
        target: [instruments.exchange, instruments.symbol],
        set: { ...excluded(instruments, ["series", "lastSeen"]), isActive: sql`true` },
      }),
  );
}

// ---------- watermarks ----------

export async function getWatermark(db: Db, dataset: string, key: string) {
  const [row] = await db
    .select()
    .from(ingestionWatermarks)
    .where(and(eq(ingestionWatermarks.dataset, dataset), eq(ingestionWatermarks.key, key)));
  return row ?? null;
}

/** Every watermark of a dataset, by key (one read instead of one per key). */
export async function readWatermarks(db: Db, dataset: string): Promise<Map<string, { earliestDate: IsoDate | null; latestDate: IsoDate | null }>> {
  const rows = await db
    .select({ key: ingestionWatermarks.key, earliestDate: ingestionWatermarks.earliestDate, latestDate: ingestionWatermarks.latestDate })
    .from(ingestionWatermarks)
    .where(eq(ingestionWatermarks.dataset, dataset));
  return new Map(rows.map((r) => [r.key, { earliestDate: r.earliestDate, latestDate: r.latestDate }]));
}

/** Widens the stored [earliest, latest] range; never narrows it. */
export async function extendWatermark(db: Db, dataset: string, key: string, earliest: IsoDate, latest: IsoDate): Promise<void> {
  await db
    .insert(ingestionWatermarks)
    .values({ dataset, key, earliestDate: earliest, latestDate: latest })
    .onConflictDoUpdate({
      target: [ingestionWatermarks.dataset, ingestionWatermarks.key],
      set: {
        earliestDate: sql`least(${ingestionWatermarks.earliestDate}, excluded.earliest_date)`,
        latestDate: sql`greatest(${ingestionWatermarks.latestDate}, excluded.latest_date)`,
        updatedAt: sql`now()`,
      },
    });
}

// ---------- reads ----------

const toProv = (r: { source: string; tool: string; retrievedAt: string; exchangeTs: string | null; runId: string | null }): Provenance => ({
  source: r.source as Provenance["source"],
  tool: r.tool,
  retrievedAt: new Date(r.retrievedAt).toISOString(),
  exchangeTimestamp: r.exchangeTs ? new Date(r.exchangeTs).toISOString() : null,
  ingestionRunId: r.runId,
});

const toDailyBar = (r: typeof dailyBars.$inferSelect): DailyBar => ({
  symbol: r.symbol, series: r.series, date: r.date, open: r.open, high: r.high, low: r.low, close: r.close,
  prevClose: r.prevClose, last: r.last, volume: r.volume, tradedValue: r.tradedValue, vwap: r.vwap,
  deliveryQty: r.deliveryQty, provenance: toProv(r),
});

export async function readDailyBars(db: Db, symbol: string, from: IsoDate, to: IsoDate, series = "EQ"): Promise<DailyBar[]> {
  const rows = await db
    .select()
    .from(dailyBars)
    .where(and(eq(dailyBars.symbol, symbol), eq(dailyBars.series, series), gte(dailyBars.date, from), lte(dailyBars.date, to)))
    .orderBy(asc(dailyBars.date));
  return rows.map(toDailyBar);
}

/** The latest stored bar strictly before `date`, or null: the boundary context for validating an append. */
export async function readLastDailyBarBefore(db: Db, symbol: string, series: string, date: IsoDate): Promise<DailyBar | null> {
  const [row] = await db
    .select()
    .from(dailyBars)
    .where(and(eq(dailyBars.symbol, symbol), eq(dailyBars.series, series), lt(dailyBars.date, date)))
    .orderBy(desc(dailyBars.date))
    .limit(1);
  return row ? toDailyBar(row) : null;
}

/**
 * Active NSE symbols, most traded first by the latest delayed snapshot's traded value (unknown turnover last,
 * then alphabetical). Long backfills use this order so the most liquid stocks are complete first.
 */
export async function listActiveSymbolsByLiquidity(db: Db, limit?: number): Promise<string[]> {
  const q = db
    .select({ s: instruments.symbol })
    .from(instruments)
    .leftJoin(liveQuotes, eq(liveQuotes.symbol, instruments.symbol))
    .where(and(eq(instruments.exchange, "NSE"), eq(instruments.isActive, true)))
    .orderBy(sql`${liveQuotes.valueCr} desc nulls last`, asc(instruments.symbol));
  const rows = limit != null ? await q.limit(limit) : await q;
  return rows.map((r) => r.s);
}

/** Size of the current database in bytes (used to stop loads before a hosted plan's storage cap). */
export async function databaseSizeBytes(db: Db): Promise<number> {
  const res = (await db.execute(sql`select pg_database_size(current_database())::bigint as n`)) as unknown as { rows: Array<{ n: number | string }> };
  return Number(res.rows[0]?.n ?? 0);
}

export async function readIndexBars(db: Db, indexName: string, from: IsoDate, to: IsoDate): Promise<IndexBar[]> {
  const rows = await db
    .select()
    .from(indexBars)
    .where(and(eq(indexBars.indexName, indexName), gte(indexBars.date, from), lte(indexBars.date, to)))
    .orderBy(asc(indexBars.date));
  return rows.map((r) => ({
    indexName: r.indexName, date: r.date, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume,
    turnoverCr: r.turnoverCr, pe: r.pe, pb: r.pb, divYield: r.divYield, provenance: toProv(r),
  }));
}

/** The first stored session of an index from one source (null when there is none). */
export async function earliestIndexBarDate(db: Db, indexName: string, source: Provenance["source"]): Promise<IsoDate | null> {
  const [r] = await db
    .select({ d: sql<string | null>`min(${indexBars.date})::text` })
    .from(indexBars)
    .where(and(eq(indexBars.indexName, indexName), eq(indexBars.source, source)));
  return r?.d ?? null;
}

/** Closes of several indices over a range, keyed "name|date" (lean: three columns). */
export async function readIndexCloses(db: Db, names: readonly string[], from: IsoDate, to: IsoDate): Promise<Map<string, number>> {
  if (!names.length) return new Map();
  const rows = await db
    .select({ name: indexBars.indexName, date: indexBars.date, close: indexBars.close })
    .from(indexBars)
    .where(and(inArray(indexBars.indexName, [...names]), gte(indexBars.date, from), lte(indexBars.date, to)));
  return new Map(rows.map((r) => [`${r.name}|${r.date}`, r.close]));
}

/** The first date with any stored stock bar (null when there is none). */
export async function earliestStockBarDate(db: Db): Promise<IsoDate | null> {
  const [r] = await db.select({ d: sql<string | null>`min(${dailyBars.date})::text` }).from(dailyBars);
  return r?.d ?? null;
}

/** How many stock bars are stored for each date of a range (which weekdays were sessions). */
export async function stockBarCountsByDate(db: Db, from: IsoDate, to: IsoDate): Promise<Map<IsoDate, number>> {
  const rows = await db
    .select({ date: dailyBars.date, n: sql<number>`count(*)::int` })
    .from(dailyBars)
    .where(and(gte(dailyBars.date, from), lte(dailyBars.date, to)))
    .groupBy(dailyBars.date);
  return new Map(rows.map((r) => [r.date, r.n]));
}

export async function readCorporateActions(db: Db, symbol: string): Promise<CorporateAction[]> {
  const rows = await db.select().from(corporateActions).where(eq(corporateActions.symbol, symbol)).orderBy(asc(corporateActions.exDate));
  return rows.map((r) => ({
    symbol: r.symbol, exDate: r.exDate, actionType: r.actionType as CorporateAction["actionType"], purpose: r.purpose,
    adjustmentFactor: r.adjustmentFactor, provenance: toProv(r),
  }));
}

export async function countRows(db: Db) {
  const one = async (t: string) => {
    const res = (await db.execute(sql.raw(`select count(*)::int as n from ${t}`))) as unknown as { rows: Array<{ n: number }> };
    return Number(res.rows[0]?.n ?? 0);
  };
  return {
    instruments: await one("instruments"),
    dailyBars: await one("daily_bars"),
    indexBars: await one("index_bars"),
    corporateActions: await one("corporate_actions"),
    marketBreadth: await one("market_breadth"),
    dataQualityIssues: await one("data_quality_issues"),
  };
}

/**
 * Data-quality issues grouped by entity, code and severity, most frequent first, with one example message
 * each. Used by run reports, so a reviewer sees what a load found without querying the table.
 */
export async function summarizeIssues(db: Db, limit = 50) {
  const n = sql<number>`count(*)::int`;
  const rows = await db
    .select({
      entity: dataQualityIssues.entity,
      code: dataQualityIssues.code,
      severity: dataQualityIssues.severity,
      count: n,
      example: sql<string>`min(${dataQualityIssues.key} || coalesce(' ' || ${dataQualityIssues.date}::text, '') || ': ' || ${dataQualityIssues.message})`,
    })
    .from(dataQualityIssues)
    .groupBy(dataQualityIssues.entity, dataQualityIssues.code, dataQualityIssues.severity)
    .orderBy(desc(n), asc(dataQualityIssues.code))
    .limit(limit);
  return rows.map((r) => ({ ...r, count: Number(r.count) }));
}
