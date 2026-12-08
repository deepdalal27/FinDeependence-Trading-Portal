/**
 * Storage for signals (Phase 5): the current signal per stock and horizon, and the permanent log of changes.
 */
import type { IsoDate } from "@fd/core";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "./client.js";
import { excluded } from "./repo.js";
import { backtestRuns, signalLog, signalOutcomes, signals } from "./schema.js";

const BATCH = 500;

export interface SignalRow {
  symbol: string;
  horizon: string;
  date: IsoDate;
  barDate: IsoDate | null;
  recommendation: string;
  composite: number | null;
  confidence: number | null;
  entryType: string | null;
  entry: number | null;
  entryLow: number | null;
  entryHigh: number | null;
  stop: number | null;
  target1: number | null;
  target2: number | null;
  rewardRisk1: number | null;
  rewardRisk2: number | null;
  regime: string | null;
  /** The full signal (Signal from @fd/quant). */
  detail: unknown;
}

export interface StoredSignal extends SignalRow {
  /** The session the current recommendation was first given. */
  since: IsoDate;
}

export interface SignalLogEntry {
  symbol: string;
  horizon: string;
  date: IsoDate;
  recommendation: string;
  previous: string | null;
  composite: number | null;
  previousComposite: number | null;
  confidence: number | null;
  reference: number | null;
  entryLow: number | null;
  entryHigh: number | null;
  stop: number | null;
  target1: number | null;
  target2: number | null;
  /** PULLBACK or BREAKOUT for a call with an entry plan. */
  entryType?: string | null;
  /** The change in words. */
  change: string;
}

const key = (symbol: string, horizon: string) => `${symbol}\u0000${horizon}`;

/** Current signals with their full detail, for the given symbols or all. */
export async function readCurrentSignals(db: Db, symbols?: readonly string[]): Promise<StoredSignal[]> {
  const q = db.select().from(signals);
  const rows = symbols ? (symbols.length ? await q.where(inArray(signals.symbol, [...symbols])) : []) : await q;
  return rows.map(({ computedAt: _c, runId: _r, ...r }) => r).sort((a, b) => a.symbol.localeCompare(b.symbol) || a.horizon.localeCompare(b.horizon));
}

/** What the daily job needs of the current signals to log changes: no detail beyond the component scores. */
export interface SignalState {
  symbol: string;
  horizon: string;
  recommendation: string;
  composite: number | null;
  regime: string | null;
  since: IsoDate;
  /** Component scores behind the composite (from the stored detail). */
  components: Record<string, number | null>;
}

/**
 * Current signals in brief, for the given symbols (all when omitted). Reads a few hundred bytes a signal instead of
 * the whole detail, which matters on a database plan that limits network transfer.
 */
export async function readSignalStates(db: Db, symbols?: readonly string[]): Promise<SignalState[]> {
  if (symbols && !symbols.length) return [];
  const rows = await db
    .select({
      symbol: signals.symbol, horizon: signals.horizon, recommendation: signals.recommendation, composite: signals.composite, regime: signals.regime,
      since: signals.since, components: sql<Record<string, number | null> | null>`${signals.detail} -> 'components'`,
    })
    .from(signals)
    .where(symbols ? inArray(signals.symbol, [...symbols]) : undefined);
  return rows.map((r) => ({ ...r, components: r.components ?? {} })).sort((a, b) => a.symbol.localeCompare(b.symbol) || a.horizon.localeCompare(b.horizon));
}

/**
 * Stores one session's signals: each replaces the current one for its stock and horizon, keeping `since` while the
 * recommendation is unchanged, and the given changes are appended to the log, in one transaction.
 */
export async function applySignals(db: Db, rows: readonly SignalRow[], log: readonly SignalLogEntry[], runId: string | null): Promise<{ stored: number; logged: number }> {
  const symbols = [...new Set(rows.map((r) => r.symbol))];
  const current = new Map<string, { recommendation: string; since: IsoDate }>();
  for (let i = 0; i < symbols.length; i += 5_000) {
    const part = await db
      .select({ symbol: signals.symbol, horizon: signals.horizon, recommendation: signals.recommendation, since: signals.since })
      .from(signals)
      .where(inArray(signals.symbol, symbols.slice(i, i + 5_000)));
    for (const s of part) current.set(key(s.symbol, s.horizon), s);
  }
  const values = rows.map((r) => {
    const prev = current.get(key(r.symbol, r.horizon));
    return { ...r, since: prev && prev.recommendation === r.recommendation ? prev.since : r.date, runId };
  });
  await db.transaction(async (tx) => {
    for (let i = 0; i < values.length; i += BATCH) {
      await tx
        .insert(signals)
        .values(values.slice(i, i + BATCH))
        .onConflictDoUpdate({
          target: [signals.symbol, signals.horizon],
          set: {
            ...excluded(signals, [
              "date", "barDate", "recommendation", "composite", "confidence", "entryType", "entry", "entryLow", "entryHigh", "stop", "target1", "target2",
              "rewardRisk1", "rewardRisk2", "regime", "since", "detail", "runId",
            ]),
            computedAt: sql`now()`,
          },
        });
    }
    for (let i = 0; i < log.length; i += BATCH) await tx.insert(signalLog).values(log.slice(i, i + BATCH).map((l) => ({ ...l, runId })));
  });
  return { stored: values.length, logged: log.length };
}

/** The log of changes for one stock (newest first), or for one session across all stocks. */
export async function readSignalLog(db: Db, by: { symbol: string; horizon?: string } | { date: IsoDate }) {
  const where = "date" in by
    ? eq(signalLog.date, by.date)
    : by.horizon
      ? and(eq(signalLog.symbol, by.symbol), eq(signalLog.horizon, by.horizon))
      : eq(signalLog.symbol, by.symbol);
  return db.select().from(signalLog).where(where).orderBy(desc(signalLog.date), desc(signalLog.id), asc(signalLog.horizon));
}

export interface BacktestRunRow {
  horizon: string;
  fromDate: IsoDate;
  toDate: IsoDate;
  code: string | null;
  params: unknown;
  summary: unknown;
}

/** Stores a backtest's settings and summary; returns its id. */
export async function insertBacktestRun(db: Db, row: BacktestRunRow, runId: string | null): Promise<number> {
  const [r] = await db.insert(backtestRuns).values({ ...row, runId }).returning({ id: backtestRuns.id });
  return r!.id;
}

/** Recent backtests, newest first. */
export async function readBacktestRuns(db: Db, limit = 20) {
  return db.select().from(backtestRuns).orderBy(desc(backtestRuns.createdAt), desc(backtestRuns.id)).limit(limit);
}

// ---------- forward (paper) performance ----------

/** A new buy from the signal log, with the entry plan of its day's final call. */
export interface ForwardCandidate {
  /** The day's final log entry for the stock and horizon (the key of its outcome). */
  id: number;
  symbol: string;
  horizon: string;
  date: IsoDate;
  recommendation: string;
  confidence: number | null;
  reference: number | null;
  entryLow: number;
  entryHigh: number;
  stop: number;
  target1: number;
  target2: number;
  entryType: string | null;
}

/**
 * New buys whose outcome is not known yet or not final, oldest first. A new buy is a session whose final call for
 * the stock and horizon is BUY or STRONG BUY with an entry plan, where the call before that session was another
 * (a stock's first call does not count). The job can run more than once a session as data arrives, so a session can
 * hold several entries: the first one's `previous` is the call before the session, the last one is the session's.
 */
export async function readForwardCandidates(db: Db, horizons: readonly string[]): Promise<ForwardCandidate[]> {
  if (!horizons.length) return [];
  const res = (await db.execute(sql`
    with day as (
      select l.*,
        row_number() over (partition by l.symbol, l.horizon, l.date order by l.id desc) as from_last,
        first_value(l.previous) over (partition by l.symbol, l.horizon, l.date order by l.id) as before_day
      from ${signalLog} l
      where l.horizon in (${sql.join(horizons.map((h) => sql`${h}`), sql`, `)})
    )
    select d.id, d.symbol, d.horizon, d.date::text as date, d.recommendation, d.confidence, d.reference, d.entry_low as "entryLow",
      d.entry_high as "entryHigh", d.stop, d.target1, d.target2, d.entry_type as "entryType"
    from day d
    left join ${signalOutcomes} o on o.signal_log_id = d.id
    where d.from_last = 1 and d.recommendation in ('BUY', 'STRONG_BUY')
      and d.before_day is not null and d.before_day not in ('BUY', 'STRONG_BUY')
      and d.entry_low is not null and d.entry_high is not null and d.stop is not null and d.target1 is not null and d.target2 is not null
      and (o.signal_log_id is null or not o.final)
    order by d.date, d.id`)) as unknown as { rows: ForwardCandidate[] };
  return res.rows.map((r) => ({ ...r, id: Number(r.id) }));
}

export interface SignalOutcomeRow {
  signalLogId: number;
  symbol: string;
  horizon: string;
  signalDate: IsoDate;
  recommendation: string;
  confidence: number | null;
  entryType: string;
  status: "PENDING" | "NO_ENTRY" | "SKIPPED" | "OPEN" | "CLOSED";
  reason: string | null;
  final: boolean;
  entryDate: IsoDate | null;
  entryPrice: number | null;
  exitDate: IsoDate | null;
  exitReason: string | null;
  sessions: number | null;
  grossReturnPct: number | null;
  netReturnPct: number | null;
  rMultiple: number | null;
  target1BeforeStop: boolean | null;
  mfePct: number | null;
  maePct: number | null;
  benchmarkReturnPct: number | null;
  liveUntil: IsoDate | null;
  asOf: IsoDate | null;
}

/** Final outcomes of some stocks (for the rule that a stock is not bought again while an order or trade in it is live). */
export async function readFinalOutcomesOf(db: Db, symbols: readonly string[]): Promise<Array<Pick<SignalOutcomeRow, "signalLogId" | "symbol" | "horizon" | "signalDate" | "status" | "liveUntil">>> {
  const out: Array<Pick<SignalOutcomeRow, "signalLogId" | "symbol" | "horizon" | "signalDate" | "status" | "liveUntil">> = [];
  for (let i = 0; i < symbols.length; i += 5_000) {
    out.push(...(await db
      .select({
        signalLogId: signalOutcomes.signalLogId, symbol: signalOutcomes.symbol, horizon: signalOutcomes.horizon, signalDate: signalOutcomes.signalDate,
        status: sql<SignalOutcomeRow["status"]>`${signalOutcomes.status}`, liveUntil: signalOutcomes.liveUntil,
      })
      .from(signalOutcomes)
      .where(and(eq(signalOutcomes.final, true), inArray(signalOutcomes.symbol, symbols.slice(i, i + 5_000))))));
  }
  return out;
}

/**
 * Replaces every outcome that is not final with the given ones, in one transaction. Outcomes that are not final are
 * recomputed on every run, so one whose new buy is gone (the session's call changed on a later run) disappears.
 */
export async function replaceOpenOutcomes(db: Db, rows: readonly SignalOutcomeRow[], runId: string | null): Promise<{ written: number; removed: number }> {
  return db.transaction(async (tx) => {
    const gone = await tx.delete(signalOutcomes).where(eq(signalOutcomes.final, false)).returning({ id: signalOutcomes.signalLogId });
    for (let i = 0; i < rows.length; i += BATCH) {
      await tx
        .insert(signalOutcomes)
        .values(rows.slice(i, i + BATCH).map((r) => ({ ...r, runId })))
        .onConflictDoUpdate({
          target: signalOutcomes.signalLogId,
          set: {
            ...excluded(signalOutcomes, [
              "status", "reason", "final", "entryDate", "entryPrice", "exitDate", "exitReason", "sessions", "grossReturnPct", "netReturnPct", "rMultiple",
              "target1BeforeStop", "mfePct", "maePct", "benchmarkReturnPct", "liveUntil", "asOf", "entryType", "runId",
            ]),
            updatedAt: sql`now()`,
          },
        });
    }
    const kept = new Set(rows.map((r) => r.signalLogId));
    return { written: rows.length, removed: gone.filter((g) => !kept.has(g.id)).length };
  });
}

/** The columns of the outcomes that summaries use (a lean read). */
export type OutcomeStatsRow = Pick<
  SignalOutcomeRow,
  "horizon" | "signalDate" | "status" | "confidence" | "netReturnPct" | "rMultiple" | "sessions" | "benchmarkReturnPct" | "target1BeforeStop" | "asOf"
>;

export async function readOutcomeStats(db: Db): Promise<OutcomeStatsRow[]> {
  return db
    .select({
      horizon: signalOutcomes.horizon, signalDate: signalOutcomes.signalDate, status: sql<SignalOutcomeRow["status"]>`${signalOutcomes.status}`,
      confidence: signalOutcomes.confidence, netReturnPct: signalOutcomes.netReturnPct, rMultiple: signalOutcomes.rMultiple, sessions: signalOutcomes.sessions,
      benchmarkReturnPct: signalOutcomes.benchmarkReturnPct, target1BeforeStop: signalOutcomes.target1BeforeStop, asOf: signalOutcomes.asOf,
    })
    .from(signalOutcomes)
    .orderBy(asc(signalOutcomes.signalDate), asc(signalOutcomes.signalLogId));
}

/** Every stored outcome, optionally of one horizon, oldest first. */
export async function readSignalOutcomes(db: Db, horizon?: string): Promise<SignalOutcomeRow[]> {
  return db
    .select({
      signalLogId: signalOutcomes.signalLogId, symbol: signalOutcomes.symbol, horizon: signalOutcomes.horizon, signalDate: signalOutcomes.signalDate,
      recommendation: signalOutcomes.recommendation, confidence: signalOutcomes.confidence, entryType: signalOutcomes.entryType,
      status: sql<SignalOutcomeRow["status"]>`${signalOutcomes.status}`, reason: signalOutcomes.reason, final: signalOutcomes.final,
      entryDate: signalOutcomes.entryDate, entryPrice: signalOutcomes.entryPrice, exitDate: signalOutcomes.exitDate, exitReason: signalOutcomes.exitReason,
      sessions: signalOutcomes.sessions, grossReturnPct: signalOutcomes.grossReturnPct, netReturnPct: signalOutcomes.netReturnPct, rMultiple: signalOutcomes.rMultiple,
      target1BeforeStop: signalOutcomes.target1BeforeStop, mfePct: signalOutcomes.mfePct, maePct: signalOutcomes.maePct,
      benchmarkReturnPct: signalOutcomes.benchmarkReturnPct, liveUntil: signalOutcomes.liveUntil, asOf: signalOutcomes.asOf,
    })
    .from(signalOutcomes)
    .where(horizon ? eq(signalOutcomes.horizon, horizon) : undefined)
    .orderBy(asc(signalOutcomes.signalDate), asc(signalOutcomes.signalLogId));
}
