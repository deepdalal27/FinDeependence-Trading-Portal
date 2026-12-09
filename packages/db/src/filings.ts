/**
 * Storage for company filings, the free source of fundamentals: the results filings NSE lists and what became of
 * each, the statement periods read from them, shareholding and promoter pledges, the backfill's progress, and each
 * company's assembled fundamentals bundle (with the month-end closes its P/E history needs).
 */
import type { IsoDate } from "@fd/core";
import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import { EQUITY_SERIES } from "./analytics.js";
import type { Db } from "./client.js";
import { excluded } from "./repo.js";
import { corporateActions, dailyBars, filingBackfill, filings, financialPeriods, fundamentalBundles, fundamentalReads, pledgeSnapshots, shareholdingQuarters } from "./schema.js";

const BATCH = 500;

async function inBatches<T>(rows: readonly T[], fn: (batch: T[]) => Promise<unknown>): Promise<number> {
  for (let i = 0; i < rows.length; i += BATCH) await fn(rows.slice(i, i + BATCH));
  return rows.length;
}

/** Keeps the last row per key: an upsert cannot touch the same row twice in one statement. */
function lastPerKey<T>(rows: readonly T[], key: (r: T) => string): T[] {
  const m = new Map<string, T>();
  for (const r of rows) m.set(key(r), r);
  return [...m.values()];
}

// ---------- filings ----------

export type FilingStatus = "PENDING" | "PARSED" | "FAILED" | "SKIPPED";

export interface FilingInput {
  symbol: string;
  format: "RESULTS" | "INTEGRATED";
  basis: "CONSOLIDATED" | "STANDALONE";
  periodStart: IsoDate | null;
  periodEnd: IsoDate;
  audited: boolean | null;
  revision: boolean;
  filedAt: string | null;
  xbrlUrl: string;
  /** PENDING (to be read) or SKIPPED (not needed). */
  status: "PENDING" | "SKIPPED";
}

export interface StoredFiling extends Omit<FilingInput, "status"> {
  id: number;
  status: FilingStatus;
  error: string | null;
  layout: string | null;
}

/**
 * Records listed filings. A filing already recorded keeps its status, except that one SKIPPED before becomes
 * PENDING when it is wanted now. Returns how many were new.
 */
export async function recordFilings(db: Db, rows: readonly FilingInput[], runId: string | null): Promise<number> {
  let added = 0;
  await inBatches(lastPerKey(rows, (r) => r.xbrlUrl), async (b) => {
    const res = await db
      .insert(filings)
      .values(b.map((r) => ({ ...r, runId })))
      .onConflictDoUpdate({
        target: filings.xbrlUrl,
        set: { status: sql`'PENDING'`, error: sql`null` },
        setWhere: sql`${filings.status} = 'SKIPPED' and excluded.status = 'PENDING'`,
      })
      .returning({ id: filings.id, runId: filings.runId });
    added += res.filter((r) => r.runId === runId).length;
  });
  return added;
}

const storedFiling = (r: typeof filings.$inferSelect): StoredFiling => ({
  id: r.id, symbol: r.symbol, format: r.format as StoredFiling["format"], basis: r.basis as StoredFiling["basis"], periodStart: r.periodStart,
  periodEnd: r.periodEnd, audited: r.audited, revision: r.revision, filedAt: r.filedAt, xbrlUrl: r.xbrlUrl, status: r.status as FilingStatus,
  error: r.error, layout: r.layout,
});

/** Every recorded filing of these companies, oldest period first. */
export async function readFilingsOf(db: Db, symbols: readonly string[]): Promise<StoredFiling[]> {
  if (!symbols.length) return [];
  const out: StoredFiling[] = [];
  await inBatches(symbols, async (b) => {
    const rows = await db.select().from(filings).where(inArray(filings.symbol, [...b])).orderBy(asc(filings.symbol), asc(filings.periodEnd), asc(filings.filedAt));
    out.push(...rows.map(storedFiling));
  });
  return out;
}

/** Filings waiting to be read: of these companies, or every one filed since a time; latest periods first. */
export async function readPendingFilings(db: Db, opts: { symbols?: readonly string[]; filedSince?: string; limit?: number } = {}): Promise<StoredFiling[]> {
  if (opts.symbols && !opts.symbols.length) return [];
  const q = db
    .select()
    .from(filings)
    .where(and(
      eq(filings.status, "PENDING"),
      ...(opts.symbols ? [inArray(filings.symbol, [...opts.symbols])] : []),
      ...(opts.filedSince ? [gte(filings.filedAt, opts.filedSince)] : []),
    ))
    .orderBy(asc(filings.symbol), asc(filings.periodEnd));
  const rows = opts.limit != null ? await q.limit(opts.limit) : await q;
  return rows.map(storedFiling);
}

export async function markFiling(db: Db, id: number, status: Exclude<FilingStatus, "PENDING">, opts: { error?: string | null; layout?: string | null } = {}, runId: string | null = null): Promise<void> {
  await db
    .update(filings)
    .set({ status, error: opts.error ?? null, layout: opts.layout ?? null, fetchedAt: sql`now()`, runId })
    .where(eq(filings.id, id));
}

// ---------- statement periods ----------

export interface FinancialPeriodInput {
  symbol: string;
  basis: string;
  kind: string;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  layout: string;
  fiscalYearEnd: IsoDate | null;
  /** When the market first saw the period (an earlier original filing keeps its date when a revision replaces it). */
  filedAt: string | null;
  xbrlUrl: string;
  values: Record<string, number>;
  extra: Record<string, unknown>;
}

export async function upsertFinancialPeriods(db: Db, rows: readonly FinancialPeriodInput[], runId: string | null): Promise<number> {
  return inBatches(lastPerKey(rows, (r) => `${r.symbol}|${r.basis}|${r.kind}|${r.periodEnd}`), (b) =>
    db
      .insert(financialPeriods)
      .values(b.map((r) => ({ ...r, runId })))
      .onConflictDoUpdate({
        target: [financialPeriods.symbol, financialPeriods.basis, financialPeriods.kind, financialPeriods.periodEnd],
        set: {
          ...excluded(financialPeriods, ["periodStart", "layout", "fiscalYearEnd", "xbrlUrl", "values", "extra", "runId"]),
          filedAt: sql`least(${financialPeriods.filedAt}, excluded.filed_at)`,
          updatedAt: sql`now()`,
        },
      }),
  );
}

export interface StoredPeriod extends Omit<FinancialPeriodInput, "symbol"> {
  updatedAt: string;
}

/** Statement periods of these companies, by symbol, in period order. */
export async function readFinancialPeriods(db: Db, symbols: readonly string[]): Promise<Map<string, StoredPeriod[]>> {
  const out = new Map<string, StoredPeriod[]>();
  if (!symbols.length) return out;
  await inBatches(symbols, async (b) => {
    const rows = await db.select().from(financialPeriods).where(inArray(financialPeriods.symbol, [...b])).orderBy(asc(financialPeriods.symbol), asc(financialPeriods.periodEnd));
    for (const r of rows) {
      let list = out.get(r.symbol);
      if (!list) out.set(r.symbol, (list = []));
      list.push({
        basis: r.basis, kind: r.kind, periodStart: r.periodStart, periodEnd: r.periodEnd, layout: r.layout, fiscalYearEnd: r.fiscalYearEnd,
        filedAt: r.filedAt, xbrlUrl: r.xbrlUrl, values: r.values as Record<string, number>, extra: r.extra as Record<string, unknown>, updatedAt: r.updatedAt,
      });
    }
  });
  return out;
}

// ---------- shareholding and pledges ----------

export interface ShareholdingInput {
  symbol: string;
  periodEnd: IsoDate;
  filedAt: string | null;
  promoterPct: number | null;
  publicPct: number | null;
  fiiPct?: number | null;
  diiPct?: number | null;
  governmentPct?: number | null;
  shareholders?: number | null;
  totalShares?: number | null;
  xbrlUrl: string | null;
}

const SHAREHOLDING_FIELDS = ["promoterPct", "publicPct", "fiiPct", "diiPct", "governmentPct", "shareholders", "totalShares"] as const;

/** Upserts shareholding quarters; a value not given keeps the stored one, and an unchanged row is not rewritten. */
export async function upsertShareholding(db: Db, rows: readonly ShareholdingInput[], runId: string | null): Promise<number> {
  const col = (k: (typeof SHAREHOLDING_FIELDS)[number]) => shareholdingQuarters[k];
  return inBatches(lastPerKey(rows, (r) => `${r.symbol}|${r.periodEnd}`), (b) =>
    db
      .insert(shareholdingQuarters)
      .values(b.map((r) => ({
        symbol: r.symbol, periodEnd: r.periodEnd, filedAt: r.filedAt, xbrlUrl: r.xbrlUrl, runId,
        ...Object.fromEntries(SHAREHOLDING_FIELDS.map((k) => [k, r[k] ?? null])),
      })))
      .onConflictDoUpdate({
        target: [shareholdingQuarters.symbol, shareholdingQuarters.periodEnd],
        set: {
          ...Object.fromEntries(SHAREHOLDING_FIELDS.map((k) => [k, sql.raw(`coalesce(excluded."${col(k).name}", "shareholding_quarters"."${col(k).name}")`)])),
          filedAt: sql`coalesce(least(${shareholdingQuarters.filedAt}, excluded.filed_at), excluded.filed_at)`,
          xbrlUrl: sql`coalesce(excluded.xbrl_url, ${shareholdingQuarters.xbrlUrl})`,
          updatedAt: sql`now()`,
          runId: sql`excluded.run_id`,
        },
        setWhere: sql.raw(SHAREHOLDING_FIELDS.map((k) => `(excluded."${col(k).name}" is not null and excluded."${col(k).name}" is distinct from "shareholding_quarters"."${col(k).name}")`).join(" or ")),
      }),
  );
}

export interface PledgeInput {
  symbol: string;
  asOf: IsoDate;
  promoterPledgedPct: number | null;
  promoterPct: number | null;
  allPledgedPct: number | null;
  totalShares: number | null;
  filedAt: string | null;
}

/** Upserts pledge disclosures by shareholding date; `retrieved_at` changes only when the figures do. */
export async function upsertPledges(db: Db, rows: readonly PledgeInput[], retrievedAt: string, runId: string | null): Promise<number> {
  return inBatches(lastPerKey(rows, (r) => `${r.symbol}|${r.asOf}`), (b) =>
    db
      .insert(pledgeSnapshots)
      .values(b.map((r) => ({ ...r, retrievedAt, runId })))
      .onConflictDoUpdate({
        target: [pledgeSnapshots.symbol, pledgeSnapshots.asOf],
        set: excluded(pledgeSnapshots, ["promoterPledgedPct", "promoterPct", "allPledgedPct", "totalShares", "filedAt", "retrievedAt", "runId"]),
        setWhere: sql`(excluded.promoter_pledged_pct, excluded.promoter_pct, excluded.all_pledged_pct, excluded.total_shares) is distinct from
          (${pledgeSnapshots.promoterPledgedPct}, ${pledgeSnapshots.promoterPct}, ${pledgeSnapshots.allPledgedPct}, ${pledgeSnapshots.totalShares})`,
      }),
  );
}

export interface StoredShareholding {
  periodEnd: IsoDate;
  filedAt: string | null;
  promoterPct: number | null;
  publicPct: number | null;
  fiiPct: number | null;
  diiPct: number | null;
  governmentPct: number | null;
  shareholders: number | null;
  totalShares: number | null;
}

export interface StoredPledge {
  asOf: IsoDate;
  promoterPledgedPct: number | null;
  promoterPct: number | null;
  allPledgedPct: number | null;
  totalShares: number | null;
  retrievedAt: string;
}

export async function readShareholding(db: Db, symbols: readonly string[]): Promise<Map<string, StoredShareholding[]>> {
  const out = new Map<string, StoredShareholding[]>();
  await inBatches(symbols, async (b) => {
    const rows = await db.select().from(shareholdingQuarters).where(inArray(shareholdingQuarters.symbol, [...b])).orderBy(asc(shareholdingQuarters.symbol), asc(shareholdingQuarters.periodEnd));
    for (const { symbol, xbrlUrl: _x, updatedAt: _u, runId: _r, ...r } of rows) {
      if (!out.has(symbol)) out.set(symbol, []);
      out.get(symbol)!.push(r);
    }
  });
  return out;
}

export async function readPledges(db: Db, symbols: readonly string[]): Promise<Map<string, StoredPledge[]>> {
  const out = new Map<string, StoredPledge[]>();
  await inBatches(symbols, async (b) => {
    const rows = await db.select().from(pledgeSnapshots).where(inArray(pledgeSnapshots.symbol, [...b])).orderBy(asc(pledgeSnapshots.symbol), asc(pledgeSnapshots.asOf));
    for (const { symbol, filedAt: _f, runId: _r, ...r } of rows) {
      if (!out.has(symbol)) out.set(symbol, []);
      out.get(symbol)!.push(r);
    }
  });
  return out;
}

// ---------- backfill progress ----------

export interface BackfillState {
  listedAt: string | null;
  filings: number | null;
  doneAt: string | null;
  error: string | null;
}

export async function readBackfill(db: Db): Promise<Map<string, BackfillState>> {
  const rows = await db.select().from(filingBackfill);
  return new Map(rows.map(({ symbol, ...r }) => [symbol, r]));
}

export async function markBackfill(db: Db, symbol: string, state: Partial<BackfillState>): Promise<void> {
  const row = { symbol, listedAt: null, filings: null, doneAt: null, error: null, ...state };
  const keys = Object.keys(state) as Array<keyof BackfillState>;
  await db
    .insert(filingBackfill)
    .values(row)
    .onConflictDoUpdate({ target: filingBackfill.symbol, set: keys.length ? excluded(filingBackfill, keys) : { symbol: sql`excluded.symbol` } });
}

// ---------- bundles ----------

/**
 * What each company's bundle is built from, as one comparable string per symbol: its statement periods, shareholding,
 * pledges and share-scaling corporate actions. A bundle whose fingerprint differs is assembled again.
 */
export async function bundleSources(db: Db): Promise<Map<string, string>> {
  const parts = new Map<string, string[]>();
  const add = (symbol: string, i: number, v: string) => {
    if (!parts.has(symbol)) parts.set(symbol, ["", "", "", ""]);
    parts.get(symbol)![i] = v;
  };
  const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as unknown as { rows: Array<{ symbol: string; v: string }> }).rows;
  for (const r of await q(sql`select symbol, count(*) || '@' || max(updated_at)::text as v from financial_periods group by symbol`)) add(r.symbol, 0, r.v);
  for (const r of await q(sql`select symbol, count(*) || '@' || max(updated_at)::text as v from shareholding_quarters group by symbol`)) add(r.symbol, 1, r.v);
  for (const r of await q(sql`select symbol, string_agg(as_of::text || '=' || coalesce(promoter_pledged_pct::text, ''), ',' order by as_of) as v from pledge_snapshots group by symbol`)) add(r.symbol, 2, r.v);
  const actions = await q(sql`select ${corporateActions.symbol} as symbol, string_agg(${corporateActions.exDate}::text || ':' || ${corporateActions.adjustmentFactor}::text, ',' order by ${corporateActions.exDate}) as v
    from ${corporateActions} where ${corporateActions.actionType} in ('SPLIT', 'BONUS') and ${corporateActions.adjustmentFactor} <> 1 group by ${corporateActions.symbol}`);
  const withPeriods = new Set(parts.keys());
  for (const r of actions) if (withPeriods.has(r.symbol)) add(r.symbol, 3, r.v);
  return new Map([...parts].filter(([, p]) => p[0] !== "").map(([s, p]) => [s, p.join("|")]));
}

export interface BundleState {
  fingerprint: string;
  assembledAt: string;
}

export async function readBundleStates(db: Db): Promise<Map<string, BundleState>> {
  const rows = await db.select({ symbol: fundamentalBundles.symbol, fingerprint: fundamentalBundles.fingerprint, assembledAt: fundamentalBundles.assembledAt }).from(fundamentalBundles);
  return new Map(rows.map(({ symbol, ...r }) => [symbol, r]));
}

export interface BundleInput {
  symbol: string;
  assembledAt: string;
  fingerprint: string;
  basis: string | null;
  layout: string | null;
  latestPeriod: IsoDate | null;
  payload: string;
  /** NSE_FILINGS when omitted. */
  source?: string;
}

export async function upsertBundles(db: Db, rows: readonly BundleInput[], runId: string | null): Promise<number> {
  return inBatches(lastPerKey(rows, (r) => r.symbol), (b) =>
    db
      .insert(fundamentalBundles)
      .values(b.map((r) => ({ ...r, source: r.source ?? "NSE_FILINGS", bytes: r.payload.length, runId })))
      .onConflictDoUpdate({
        target: fundamentalBundles.symbol,
        set: excluded(fundamentalBundles, ["assembledAt", "fingerprint", "basis", "layout", "latestPeriod", "payload", "bytes", "runId", "source"]),
      }),
  );
}

export interface BundleMeta {
  source: string;
  assembledAt: string;
  latestPeriod: IsoDate | null;
  fingerprint: string;
}

/** Where each stored bundle came from, when it was assembled and its latest period (no payloads). */
export async function readBundleMeta(db: Db): Promise<Map<string, BundleMeta>> {
  const rows = await db
    .select({ symbol: fundamentalBundles.symbol, source: fundamentalBundles.source, assembledAt: fundamentalBundles.assembledAt, latestPeriod: fundamentalBundles.latestPeriod, fingerprint: fundamentalBundles.fingerprint })
    .from(fundamentalBundles);
  return new Map(rows.map(({ symbol, ...r }) => [symbol, r]));
}

// ---------- reads from a fundamentals source ----------

export interface FundamentalRead {
  symbol: string;
  attemptedAt: string;
  outcome: string;
  readerVersion: number;
}

export async function readFundamentalReads(db: Db, source: string): Promise<Map<string, FundamentalRead>> {
  const rows = await db
    .select({ symbol: fundamentalReads.symbol, attemptedAt: fundamentalReads.attemptedAt, outcome: fundamentalReads.outcome, readerVersion: fundamentalReads.readerVersion })
    .from(fundamentalReads)
    .where(eq(fundamentalReads.source, source));
  return new Map(rows.map((r) => [r.symbol, r]));
}

export async function recordFundamentalReads(db: Db, source: string, rows: readonly FundamentalRead[], runId: string | null): Promise<number> {
  return inBatches(lastPerKey(rows, (r) => r.symbol), (b) =>
    db
      .insert(fundamentalReads)
      .values(b.map((r) => ({ ...r, source, runId })))
      .onConflictDoUpdate({ target: [fundamentalReads.source, fundamentalReads.symbol], set: excluded(fundamentalReads, ["attemptedAt", "outcome", "readerVersion", "runId"]) }),
  );
}

/** Per source: companies with a stored bundle, and when the last one was assembled. */
export async function bundleCountsBySource(db: Db): Promise<Array<{ source: string; companies: number; lastAssembledAt: string | null }>> {
  const res = (await db.execute(sql`select ${fundamentalBundles.source} as source, count(*)::int as companies, max(${fundamentalBundles.assembledAt})::text as last
    from ${fundamentalBundles} group by ${fundamentalBundles.source} order by 1`)) as unknown as { rows: Array<{ source: string; companies: number; last: string | null }> };
  return res.rows.map((r) => ({ source: r.source, companies: Number(r.companies), lastAssembledAt: r.last }));
}

/** Stored bundle payloads (compressed), of these companies or of all. */
export async function readBundlePayloads(db: Db, symbols?: readonly string[]): Promise<Map<string, string>> {
  if (symbols && !symbols.length) return new Map();
  const rows = await db
    .select({ symbol: fundamentalBundles.symbol, payload: fundamentalBundles.payload })
    .from(fundamentalBundles)
    .where(symbols ? inArray(fundamentalBundles.symbol, [...symbols]) : undefined);
  return new Map(rows.map((r) => [r.symbol, r.payload]));
}

/** The last close of every month from `from` (as traded, not adjusted), by symbol, oldest first. */
export async function readMonthEndCloses(db: Db, symbols: readonly string[], from: IsoDate): Promise<Map<string, Array<{ date: IsoDate; close: number }>>> {
  const out = new Map<string, Array<{ date: IsoDate; close: number }>>();
  await inBatches(symbols, async (b) => {
    const res = (await db.execute(sql`
      select distinct on (${dailyBars.symbol}, date_trunc('month', ${dailyBars.date})) ${dailyBars.symbol} as symbol, ${dailyBars.date}::text as date, ${dailyBars.close} as close
      from ${dailyBars}
      where ${inArray(dailyBars.symbol, [...b])} and ${inArray(dailyBars.series, [...EQUITY_SERIES])} and ${dailyBars.date} >= ${from}
      order by ${dailyBars.symbol}, date_trunc('month', ${dailyBars.date}), ${dailyBars.date} desc`)) as unknown as { rows: Array<{ symbol: string; date: string; close: number | string }> };
    for (const r of res.rows) {
      if (!out.has(r.symbol)) out.set(r.symbol, []);
      out.get(r.symbol)!.push({ date: r.date, close: Number(r.close) });
    }
  });
  for (const list of out.values()) list.sort((a, b) => a.date.localeCompare(b.date));
  return out;
}

/**
 * Companies whose fundamentals matter first: held (net quantity above zero), on a watchlist, or with a BUY or
 * STRONG BUY call at the latest scored session. Holdings first, then watchlists, then calls by composite score.
 */
export async function readFocusSymbols(db: Db): Promise<string[]> {
  const res = (await db.execute(sql`
    with held as (
      select symbol, 1 as grp, 0::float8 as score from portfolio_trades
      group by symbol having sum(case when side = 'BUY' then quantity else -quantity end) > 0
    ), watched as (
      select distinct symbol, 2 as grp, 0::float8 as score from watchlist_items
    ), calls as (
      select symbol, 3 as grp, max(coalesce(composite, 0))::float8 as score from signals
      where recommendation in ('BUY', 'STRONG_BUY') and date = (select max(date) from signals)
      group by symbol
    )
    select symbol, min(grp) as grp, max(score) as score from (select * from held union all select * from watched union all select * from calls) x
    group by symbol order by min(grp), max(score) desc, symbol`)) as unknown as { rows: Array<{ symbol: string }> };
  return res.rows.map((r) => r.symbol);
}

export interface CompanyIdentity {
  symbol: string;
  name: string | null;
  /** From the instrument record, else the latest stored classification. */
  isin: string | null;
}

/** Name and ISIN of every NSE instrument, as stored. */
export async function readCompanyIdentities(db: Db): Promise<Map<string, CompanyIdentity>> {
  const res = (await db.execute(sql`
    select i.symbol, i.name, coalesce(i.isin, c.isin) as isin
    from instruments i
    left join lateral (select isin from instrument_classifications ic where ic.symbol = i.symbol and ic.isin is not null order by ic.valid_from desc limit 1) c on true
    where i.exchange = 'NSE'`)) as unknown as { rows: Array<{ symbol: string; name: string | null; isin: string | null }> };
  return new Map(res.rows.map((r) => [r.symbol, r]));
}

/** The latest close (as traded) of each of these symbols. */
export async function readLastCloses(db: Db, symbols: readonly string[]): Promise<Map<string, { date: IsoDate; close: number }>> {
  const out = new Map<string, { date: IsoDate; close: number }>();
  await inBatches(symbols, async (b) => {
    const res = (await db.execute(sql`
      select distinct on (${dailyBars.symbol}) ${dailyBars.symbol} as symbol, ${dailyBars.date}::text as date, ${dailyBars.close} as close
      from ${dailyBars} where ${inArray(dailyBars.symbol, [...b])} and ${inArray(dailyBars.series, [...EQUITY_SERIES])}
      order by ${dailyBars.symbol}, ${dailyBars.date} desc`)) as unknown as { rows: Array<{ symbol: string; date: string; close: number | string }> };
    for (const r of res.rows) out.set(r.symbol, { date: r.date, close: Number(r.close) });
  });
  return out;
}
