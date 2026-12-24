/**
 * Storage for classification history and derived analytics (breadth, market regime, sector strength, scores).
 * Derived rows carry the run that computed them; they can always be recomputed from the stored market data.
 */
import { addDays, type IsoDate, type MarketCapCategory, type Provenance } from "@fd/core";
import { and, asc, desc, eq, gte, inArray, isNotNull, lte, ne, sql } from "drizzle-orm";
import type { Db } from "./client.js";
import { excluded } from "./repo.js";
import {
  corporateActions, dailyBars, fundamentalBundles, indexBars, instrumentClassifications, instruments, marketBreadth, marketRegime, newsMentions, sectorStrength, stockScores, universeBreadth,
} from "./schema.js";

const BATCH = 500;

async function inBatches<T>(rows: readonly T[], fn: (batch: T[]) => Promise<unknown>): Promise<number> {
  for (let i = 0; i < rows.length; i += BATCH) await fn(rows.slice(i, i + BATCH));
  return rows.length;
}

// ---------- classification ----------

export interface ClassificationInput {
  symbol: string;
  name: string | null;
  isin: string | null;
  series: string | null;
  listingDate: IsoDate | null;
  faceValue: number | null;
  sector: string | null;
  marketCapCategory: MarketCapCategory;
  indices: string[];
}

export interface StoredClassification extends ClassificationInput {
  validFrom: IsoDate;
  listed: boolean;
}

const sameClassification = (a: StoredClassification, b: ClassificationInput & { listed: boolean }) =>
  a.listed === b.listed && a.name === b.name && a.isin === b.isin && a.series === b.series && a.listingDate === b.listingDate &&
  a.faceValue === b.faceValue && a.sector === b.sector && a.marketCapCategory === b.marketCapCategory &&
  JSON.stringify(a.indices) === JSON.stringify(b.indices);

const toStored = (r: typeof instrumentClassifications.$inferSelect): StoredClassification => ({
  symbol: r.symbol, validFrom: r.validFrom, listed: r.listed, name: r.name, isin: r.isin, series: r.series, listingDate: r.listingDate,
  faceValue: r.faceValue, sector: r.sector, marketCapCategory: r.marketCapCategory as MarketCapCategory, indices: r.indices,
});

/** The classification of every stock as it stood on `asOf` (the latest row on or before it), delisted ones included. */
export async function readClassificationsAsOf(db: Db, asOf: IsoDate): Promise<StoredClassification[]> {
  const rows = await db
    .selectDistinctOn([instrumentClassifications.symbol])
    .from(instrumentClassifications)
    .where(lte(instrumentClassifications.validFrom, asOf))
    .orderBy(asc(instrumentClassifications.symbol), desc(instrumentClassifications.validFrom));
  return rows.map(toStored);
}

/**
 * The classification for analysing `asOf`: as it stood then, or, when `asOf` is before the first download, the
 * first download (the files describe the day they are fetched, so a weekend download describes the Friday before;
 * history starts with the first download). `asOf` in the answer is the date of the classification used.
 */
export async function readClassificationsNearest(db: Db, asOf: IsoDate): Promise<{ asOf: IsoDate | null; rows: StoredClassification[] }> {
  const rows = await readClassificationsAsOf(db, asOf);
  if (rows.length) return { asOf, rows };
  const [first] = await db.select({ d: sql<string | null>`min(${instrumentClassifications.validFrom})::text` }).from(instrumentClassifications);
  if (!first?.d) return { asOf: null, rows: [] };
  return { asOf: first.d, rows: await readClassificationsAsOf(db, first.d) };
}

export interface ClassificationApplyStats {
  added: number;
  changed: number;
  unchanged: number;
  delisted: number;
  /** Set when stocks missing from the download were NOT marked delisted because the download looked incomplete. */
  delistingSkipped: boolean;
}

/**
 * Records a downloaded classification: a new history row for each stock that is new or changed, a "not listed"
 * row for each stock that has disappeared, and the current values copied onto `instruments` for easy joins.
 * Re-running on the same day replaces that day's rows. If the download has under 90% of the stocks currently
 * listed, nothing is marked delisted (a truncated file must not delist half the market).
 */
export async function applyClassification(db: Db, asOf: IsoDate, stocks: readonly ClassificationInput[], provenance: Provenance): Promise<ClassificationApplyStats> {
  const current = new Map((await readClassificationsAsOf(db, asOf)).map((r) => [r.symbol, r]));
  const prov = { source: provenance.source, tool: provenance.tool, retrievedAt: provenance.retrievedAt, exchangeTs: provenance.exchangeTimestamp, runId: provenance.ingestionRunId };
  const stats: ClassificationApplyStats = { added: 0, changed: 0, unchanged: 0, delisted: 0, delistingSkipped: false };
  const write: Array<typeof instrumentClassifications.$inferInsert> = [];
  const seen = new Set<string>();
  for (const s of stocks) {
    seen.add(s.symbol);
    const prev = current.get(s.symbol);
    const next = { ...s, listed: true };
    if (prev && sameClassification(prev, next)) {
      stats.unchanged++;
      continue;
    }
    if (prev) stats.changed++;
    else stats.added++;
    write.push({ ...next, validFrom: asOf, ...prov });
  }
  const listedBefore = [...current.values()].filter((r) => r.listed);
  const gone = listedBefore.filter((r) => !seen.has(r.symbol));
  if (gone.length && stocks.length < 0.9 * listedBefore.length) stats.delistingSkipped = true;
  else {
    for (const r of gone) {
      write.push({ ...r, validFrom: asOf, listed: false, series: null, marketCapCategory: "UNKNOWN", indices: [], ...prov });
      stats.delisted++;
    }
  }
  await inBatches(write, (b) =>
    db
      .insert(instrumentClassifications)
      .values(b)
      .onConflictDoUpdate({
        target: [instrumentClassifications.symbol, instrumentClassifications.validFrom],
        set: excluded(instrumentClassifications, ["listed", "name", "isin", "series", "listingDate", "faceValue", "sector", "marketCapCategory", "indices", "source", "tool", "retrievedAt", "exchangeTs", "runId"]),
      }),
  );
  // Current values onto instruments (rows registered by the live feed), so screens can join one table.
  const latest = [...stocks.map((s) => ({ ...s })), ...(stats.delistingSkipped ? [] : gone.map((r) => ({ ...r, marketCapCategory: "UNKNOWN" as const })))];
  await inBatches(latest, (b) =>
    db.execute(sql`
      update ${instruments} as i
      set name = v.name, isin = v.isin, sector = v.sector, market_cap_category = v.cap
      from (values ${sql.join(b.map((s) => sql`(${s.symbol}, ${s.name}, ${s.isin}, ${s.sector}, ${s.marketCapCategory})`), sql`, `)}) as v(symbol, name, isin, sector, cap)
      where i.exchange = 'NSE' and i.symbol = v.symbol`),
  );
  return stats;
}

// ---------- bars for analytics ----------

export interface LeanBar {
  date: IsoDate;
  series: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  tradedValue: number | null;
}

/** Equity trading series, in order of preference when a stock has two on one date. BE and BZ trade for trade. */
export const EQUITY_SERIES = ["EQ", "BE", "BZ"] as const;

/**
 * A fingerprint of everything the analytics job reads: the benchmark's latest session, and the row count and latest
 * write time of the equity bars in the job's window, the index bars, corporate actions, classifications and NSE's
 * advance/decline counts. Every upsert refreshes `retrieved_at`, so any write changes it. Only small aggregates
 * leave the database, so checking it costs almost no network transfer.
 */
export async function analyticsInputs(db: Db, benchmark: string, lookbackDays: number): Promise<Record<string, string>> {
  const [b] = await db.select({ d: sql<string | null>`max(${indexBars.date})::text` }).from(indexBars).where(eq(indexBars.indexName, benchmark));
  const latest = b?.d ?? null;
  const agg = async (rows: Promise<Array<{ n: number; at: string | null }>>) => {
    const [r] = await rows;
    return `${r?.n ?? 0}|${r?.at ?? ""}`;
  };
  const fields = { n: sql<number>`count(*)::int` };
  return {
    latest: latest ?? "",
    equityBars: latest
      ? await agg(db.select({ ...fields, at: sql<string | null>`max(${dailyBars.retrievedAt})::text` }).from(dailyBars).where(gte(dailyBars.date, addDays(latest, -lookbackDays))))
      : "",
    indexBars: await agg(db.select({ ...fields, at: sql<string | null>`max(${indexBars.retrievedAt})::text` }).from(indexBars)),
    corporateActions: await agg(db.select({ ...fields, at: sql<string | null>`max(${corporateActions.retrievedAt})::text` }).from(corporateActions)),
    classifications: await agg(db.select({ ...fields, at: sql<string | null>`max(${instrumentClassifications.retrievedAt})::text` }).from(instrumentClassifications)),
    exchangeBreadth: await agg(db.select({ ...fields, at: sql<string | null>`max(${marketBreadth.retrievedAt})::text` }).from(marketBreadth)),
    // Only adverse headlines change a score's outcome; counting the others would undo the skip on every news load.
    news: await agg(db.select({ ...fields, at: sql<string | null>`max(${newsMentions.newsId})::text` }).from(newsMentions).where(isNotNull(newsMentions.adverse))),
    fundamentals: await agg(db.select({ ...fields, at: sql<string | null>`max(${fundamentalBundles.assembledAt})::text` }).from(fundamentalBundles)),
  };
}

/** Symbols with any equity-series bar in the range. */
export async function listSymbolsWithBars(db: Db, from: IsoDate, to: IsoDate): Promise<string[]> {
  const rows = await db
    .selectDistinct({ s: dailyBars.symbol })
    .from(dailyBars)
    .where(and(inArray(dailyBars.series, [...EQUITY_SERIES]), gte(dailyBars.date, from), lte(dailyBars.date, to)))
    .orderBy(asc(dailyBars.symbol));
  return rows.map((r) => r.s);
}

/**
 * Bars of many symbols at once, one per date: a stock moved between EQ and the trade-for-trade series keeps one
 * continuous history (EQ preferred if a date has both). Prices are as stored: UNADJUSTED.
 */
export async function readEquityBars(db: Db, symbols: readonly string[], from: IsoDate, to: IsoDate): Promise<Map<string, LeanBar[]>> {
  const out = new Map<string, LeanBar[]>();
  if (!symbols.length) return out;
  const rows = await db
    .select({
      symbol: dailyBars.symbol, series: dailyBars.series, date: dailyBars.date, open: dailyBars.open, high: dailyBars.high, low: dailyBars.low,
      close: dailyBars.close, volume: dailyBars.volume, tradedValue: dailyBars.tradedValue,
    })
    .from(dailyBars)
    .where(and(inArray(dailyBars.symbol, [...symbols]), inArray(dailyBars.series, [...EQUITY_SERIES]), gte(dailyBars.date, from), lte(dailyBars.date, to)))
    .orderBy(asc(dailyBars.symbol), asc(dailyBars.date));
  const rank = (s: string) => EQUITY_SERIES.indexOf(s as (typeof EQUITY_SERIES)[number]);
  for (const r of rows) {
    let list = out.get(r.symbol);
    if (!list) out.set(r.symbol, (list = []));
    const last = list.at(-1);
    const bar: LeanBar = { date: r.date, series: r.series, open: r.open, high: r.high, low: r.low, close: r.close, volume: Number(r.volume), tradedValue: r.tradedValue };
    if (last && last.date === r.date) {
      if (rank(r.series) < rank(last.series)) list[list.length - 1] = bar;
    } else list.push(bar);
  }
  return out;
}

/** Split and bonus actions (for adjusting on read), by symbol: of every symbol, or of `symbols` only. */
export async function readScalingActions(db: Db, symbols?: readonly string[]): Promise<Map<string, Array<{ exDate: IsoDate; adjustmentFactor: number; actionType: string }>>> {
  if (symbols && !symbols.length) return new Map();
  const rows = await db
    .select({ symbol: corporateActions.symbol, exDate: corporateActions.exDate, adjustmentFactor: corporateActions.adjustmentFactor, actionType: corporateActions.actionType })
    .from(corporateActions)
    .where(and(
      inArray(corporateActions.actionType, ["SPLIT", "BONUS"]),
      ne(corporateActions.adjustmentFactor, 1),
      ...(symbols ? [inArray(corporateActions.symbol, [...symbols])] : []),
    ))
    .orderBy(asc(corporateActions.symbol), asc(corporateActions.exDate));
  const out = new Map<string, Array<{ exDate: IsoDate; adjustmentFactor: number; actionType: string }>>();
  for (const r of rows) {
    if ((r.actionType !== "SPLIT" && r.actionType !== "BONUS") || r.adjustmentFactor === 1) continue;
    if (!out.has(r.symbol)) out.set(r.symbol, []);
    out.get(r.symbol)!.push({ exDate: r.exDate, adjustmentFactor: r.adjustmentFactor, actionType: r.actionType });
  }
  return out;
}

/** NSE's exchange-wide advances and declines (from the breadth tool), for the dates stored. */
export async function readExchangeAdvanceDecline(db: Db, from: IsoDate, to: IsoDate) {
  return db
    .select({ date: marketBreadth.date, advances: marketBreadth.advances, declines: marketBreadth.declines })
    .from(marketBreadth)
    .where(and(gte(marketBreadth.date, from), lte(marketBreadth.date, to)))
    .orderBy(asc(marketBreadth.date))
    .then((rows) => rows.map((r) => ({ date: r.date, advances: Number(r.advances), declines: Number(r.declines) })));
}

// ---------- derived analytics ----------

export interface UniverseBreadthRow {
  date: IsoDate;
  traded: number;
  advances: number;
  declines: number;
  unchanged: number;
  with50: number;
  above50: number;
  with200: number;
  above200: number;
  with252: number;
  newHighs: number;
  newLows: number;
}

export async function upsertUniverseBreadth(db: Db, rows: readonly UniverseBreadthRow[], runId: string | null): Promise<number> {
  return inBatches(rows, (b) =>
    db
      .insert(universeBreadth)
      .values(b.map((r) => ({ ...r, runId })))
      .onConflictDoUpdate({
        target: universeBreadth.date,
        set: { ...excluded(universeBreadth, ["traded", "advances", "declines", "unchanged", "with50", "above50", "with200", "above200", "with252", "newHighs", "newLows", "runId"]), computedAt: sql`now()` },
      }),
  );
}

export async function readUniverseBreadth(db: Db, from: IsoDate, to: IsoDate): Promise<UniverseBreadthRow[]> {
  const rows = await db.select().from(universeBreadth).where(and(gte(universeBreadth.date, from), lte(universeBreadth.date, to))).orderBy(asc(universeBreadth.date));
  return rows.map(({ computedAt: _c, runId: _r, ...r }) => r);
}

export interface MarketRegimeRow {
  date: IsoDate;
  benchmark: string;
  label: string;
  score: number | null;
  trendScore: number | null;
  breadthScore: number | null;
  volatilityState: string | null;
  leadership: string | null;
  sessionsInRegime: number;
  since: IsoDate | null;
  report: unknown;
}

/** The headline fields of a stored regime row, without its report. */
export type RegimeSummary = Pick<MarketRegimeRow, "label" | "score" | "trendScore" | "breadthScore" | "volatilityState" | "leadership" | "sessionsInRegime" | "since">;

/** Every stored regime row's headline fields, by date (a lean read: the reports stay in the database). */
export async function readRegimeSummaries(db: Db): Promise<Map<IsoDate, RegimeSummary>> {
  const rows = await db
    .select({
      date: marketRegime.date, label: marketRegime.label, score: marketRegime.score, trendScore: marketRegime.trendScore, breadthScore: marketRegime.breadthScore,
      volatilityState: marketRegime.volatilityState, leadership: marketRegime.leadership, sessionsInRegime: marketRegime.sessionsInRegime, since: marketRegime.since,
    })
    .from(marketRegime);
  return new Map(rows.map(({ date, ...r }) => [date, r]));
}

export async function upsertMarketRegime(db: Db, rows: readonly MarketRegimeRow[], runId: string | null): Promise<number> {
  return inBatches(rows, (b) =>
    db
      .insert(marketRegime)
      .values(b.map((r) => ({ ...r, runId })))
      .onConflictDoUpdate({
        target: marketRegime.date,
        set: {
          ...excluded(marketRegime, ["benchmark", "label", "score", "trendScore", "breadthScore", "volatilityState", "leadership", "sessionsInRegime", "since", "report", "runId"]),
          computedAt: sql`now()`,
        },
      }),
  );
}

export async function readMarketRegime(db: Db, from: IsoDate, to: IsoDate) {
  return db.select().from(marketRegime).where(and(gte(marketRegime.date, from), lte(marketRegime.date, to))).orderBy(asc(marketRegime.date));
}

/** SECTOR_INDEX and THEMATIC_INDEX: NSE's indices. SECTOR_EQUAL_WEIGHT: computed composites of each NSE sector. */
export type SectorScheme = "SECTOR_INDEX" | "THEMATIC_INDEX" | "SECTOR_EQUAL_WEIGHT";

export interface SectorStrengthRow {
  date: IsoDate;
  scheme: SectorScheme;
  name: string;
  rank: number | null;
  score: number | null;
  quadrant: string | null;
  rsTrend: number | null;
  rsMomentum: number | null;
  relative3m: number | null;
  members: number | null;
  above50Pct: number | null;
  above200Pct: number | null;
  detail: unknown;
}

export async function upsertSectorStrength(db: Db, rows: readonly SectorStrengthRow[], runId: string | null): Promise<number> {
  return inBatches(rows, (b) =>
    db
      .insert(sectorStrength)
      .values(b.map((r) => ({ ...r, runId })))
      .onConflictDoUpdate({
        target: [sectorStrength.date, sectorStrength.scheme, sectorStrength.name],
        set: {
          ...excluded(sectorStrength, ["rank", "score", "quadrant", "rsTrend", "rsMomentum", "relative3m", "members", "above50Pct", "above200Pct", "detail", "runId"]),
          computedAt: sql`now()`,
        },
      }),
  );
}

export async function readSectorStrength(db: Db, date: IsoDate, scheme?: SectorStrengthRow["scheme"]) {
  const rows = await db.select().from(sectorStrength).where(sql`${sectorStrength.date} = ${date}${scheme ? sql` and ${sectorStrength.scheme} = ${scheme}` : sql``}`);
  return rows.sort((a, b) => a.scheme.localeCompare(b.scheme) || (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.name.localeCompare(b.name));
}

// ---------- composite scores ----------

export interface StockScoreRow {
  symbol: string;
  /** The session the scores are for (the market's latest session when computed). */
  date: IsoDate;
  /** The stock's own latest bar; older than `date` when it did not trade (the score is then INSUFFICIENT_DATA). */
  barDate: IsoDate | null;
  close: number | null;
  sector: string | null;
  marketCapCategory: string | null;
  swing: number | null;
  swingStatus: string;
  positional: number | null;
  positionalStatus: string;
  investment: number | null;
  investmentStatus: string;
  technical: number | null;
  momentum: number | null;
  fundamental: number | null;
  risk: number | null;
  riskLevel: string | null;
  failedFilters: string[];
  /** The full score with every component, rule and filter (StockScore from @fd/quant). */
  detail: unknown;
}

/**
 * Keeps each stock's latest score (one row per symbol). A stock that is no longer scored keeps its last row, with
 * its date; read by date to get one session's scores.
 */
export async function upsertStockScores(db: Db, rows: readonly StockScoreRow[], runId: string | null): Promise<number> {
  return inBatches(rows, (b) =>
    db
      .insert(stockScores)
      .values(b.map((r) => ({ ...r, runId })))
      .onConflictDoUpdate({
        target: stockScores.symbol,
        set: {
          ...excluded(stockScores, [
            "date", "barDate", "close", "sector", "marketCapCategory", "swing", "swingStatus", "positional", "positionalStatus",
            "investment", "investmentStatus", "technical", "momentum", "fundamental", "risk", "riskLevel", "failedFilters", "detail", "runId",
          ]),
          computedAt: sql`now()`,
        },
      }),
  );
}

/** Every score for one session, by symbol. */
export async function readStockScores(db: Db, date: IsoDate): Promise<StockScoreRow[]> {
  const rows = await db.select().from(stockScores).where(sql`${stockScores.date} = ${date}`).orderBy(asc(stockScores.symbol));
  return rows.map(({ computedAt: _c, runId: _r, ...r }) => r);
}
