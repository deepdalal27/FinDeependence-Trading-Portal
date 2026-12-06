/**
 * Storage for signals (Phase 5): the current signal per stock and horizon, and the permanent log of changes.
 */
import type { IsoDate } from "@fd/core";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "./client.js";
import { excluded } from "./repo.js";
import { backtestRuns, signalLog, signals } from "./schema.js";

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
