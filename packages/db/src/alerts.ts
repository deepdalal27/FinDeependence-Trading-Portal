/**
 * Storage for alerts (Phase 8b): what the alert rules read (the user's holdings, plans, watchlists and settings, the
 * session's changes of call and the market regime) and what they write (the alerts and the state of each level rule).
 */
import type { IsoDate } from "@fd/core";
import { and, asc, desc, eq, gte, inArray, isNull, lte, notInArray, sql } from "drizzle-orm";
import type { Db } from "./client.js";
import { excluded } from "./repo.js";
import { alertEvents, alertState, holdingPlans, marketRegime, portfolioTrades, signalLog, signals, stockScores, userSettings, watchlistItems, watchlists } from "./schema.js";

const BATCH = 500;

export interface UserTrade {
  id: number;
  symbol: string;
  side: "BUY" | "SELL";
  date: IsoDate;
  quantity: number;
  price: number;
  charges: number;
}

export interface UserPlan {
  symbol: string;
  stop: number | null;
  target: number | null;
  basisDate: IsoDate;
}

export interface UserWatchItem {
  listId: number;
  listName: string;
  symbol: string;
  above: number | null;
  below: number | null;
  basisDate: IsoDate | null;
}

/** The latest session the analytics scored: alerts are about it. */
export async function latestScoredSession(db: Db): Promise<IsoDate | null> {
  const [r] = await db.select({ d: sql<string | null>`max(${stockScores.date})::text` }).from(stockScores);
  return r?.d ?? null;
}

/** Everything the user keeps that alerts are checked against. */
export async function readAlertSubjects(db: Db): Promise<{ trades: UserTrade[]; plans: UserPlan[]; watch: UserWatchItem[]; settings: unknown }> {
  const trades = await db
    .select({
      id: portfolioTrades.id, symbol: portfolioTrades.symbol, side: portfolioTrades.side, date: portfolioTrades.tradeDate,
      quantity: portfolioTrades.quantity, price: portfolioTrades.price, charges: portfolioTrades.charges,
    })
    .from(portfolioTrades)
    .orderBy(asc(portfolioTrades.tradeDate), asc(portfolioTrades.id));
  const plans = await db
    .select({ symbol: holdingPlans.symbol, stop: holdingPlans.stop, target: holdingPlans.target, basisDate: holdingPlans.basisDate })
    .from(holdingPlans);
  const watch = await db
    .select({
      listId: watchlistItems.watchlistId, listName: watchlists.name, symbol: watchlistItems.symbol,
      above: watchlistItems.alertAbove, below: watchlistItems.alertBelow, basisDate: watchlistItems.basisDate,
    })
    .from(watchlistItems)
    .innerJoin(watchlists, eq(watchlists.id, watchlistItems.watchlistId))
    .orderBy(asc(watchlists.name), asc(watchlistItems.symbol));
  const [s] = await db.select({ value: userSettings.value }).from(userSettings).where(eq(userSettings.key, "alerts"));
  return { trades: trades.map((t) => ({ ...t, side: t.side === "SELL" ? "SELL" : "BUY" })), plans, watch, settings: s?.value ?? null };
}

/** The signal log's entries for one session, for the given stocks, oldest first. */
export async function readSessionCalls(db: Db, session: IsoDate, symbols: readonly string[]) {
  if (!symbols.length) return [];
  return db
    .select({ id: signalLog.id, symbol: signalLog.symbol, horizon: signalLog.horizon, previous: signalLog.previous, recommendation: signalLog.recommendation, change: signalLog.change })
    .from(signalLog)
    .where(and(eq(signalLog.date, session), inArray(signalLog.symbol, [...symbols])))
    .orderBy(asc(signalLog.id));
}

/** The market regime on `session` and the label of the session before it (null when the session has none). */
export async function readRegimeChange(db: Db, session: IsoDate): Promise<{ date: IsoDate; label: string; score: number | null; previous: string | null } | null> {
  const rows = await db
    .select({ date: marketRegime.date, label: marketRegime.label, score: marketRegime.score })
    .from(marketRegime)
    .where(lte(marketRegime.date, session))
    .orderBy(desc(marketRegime.date))
    .limit(2);
  const [now, before] = rows;
  if (!now || now.date !== session) return null;
  return { date: now.date, label: now.label, score: now.score, previous: before?.label ?? null };
}

export async function readAlertState(db: Db): Promise<Map<string, { active: boolean; level: number | null }>> {
  const rows = await db.select({ key: alertState.key, active: alertState.active, level: alertState.level }).from(alertState);
  return new Map(rows.map((r) => [r.key, { active: r.active, level: r.level }]));
}

export interface NewAlert {
  key: string;
  session: IsoDate;
  kind: string;
  symbol: string | null;
  source: string;
  severity: number;
  title: string;
  message: string;
  detail: unknown;
}

/** Inserts alerts; one already stored under its key is left as it is. Returns how many were new. */
async function insertAlertEvents(db: Db, events: readonly NewAlert[], runId: string | null): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < events.length; i += BATCH) {
    const rows = events.slice(i, i + BATCH).map((e) => ({ ...e, detail: e.detail ?? {}, runId }));
    const added = await db.insert(alertEvents).values(rows).onConflictDoNothing({ target: alertEvents.key }).returning({ id: alertEvents.id });
    inserted += added.length;
  }
  return inserted;
}

/** Alerts about the portal itself (a data source's token running out): stored once per key, like the others. */
export async function addSystemAlerts(db: Db, events: readonly NewAlert[], runId: string | null = null): Promise<number> {
  return insertAlertEvents(db, events, runId);
}

/**
 * Stores a run's alerts (an alert already stored under its key is left as it is), the state of the rules it
 * checked, and drops the state of rules that no longer exist (a holding sold, a level cleared).
 */
export async function saveAlerts(
  db: Db,
  run: { session: IsoDate; runId?: string | null; events: readonly NewAlert[]; state: ReadonlyArray<{ key: string; active: boolean; level: number | null }>; ruleKeys: readonly string[] },
): Promise<{ inserted: number }> {
  const inserted = await insertAlertEvents(db, run.events, run.runId ?? null);
  for (let i = 0; i < run.state.length; i += BATCH) {
    const rows = run.state.slice(i, i + BATCH).map((s) => ({ ...s, session: run.session }));
    await db
      .insert(alertState)
      .values(rows)
      .onConflictDoUpdate({ target: alertState.key, set: { ...excluded(alertState, ["active", "level", "session"]), updatedAt: sql`now()` } });
  }
  if (run.ruleKeys.length) await db.delete(alertState).where(notInArray(alertState.key, [...run.ruleKeys]));
  else await db.delete(alertState);
  return { inserted };
}

/**
 * Stores the alerts of a check during the session. Only adds alerts: the state of the end-of-day rules is theirs
 * alone (saveAlerts), so a check during the session never changes what the close is compared with.
 */
export async function saveLiveAlerts(db: Db, run: { runId?: string | null; events: readonly NewAlert[] }): Promise<{ inserted: number }> {
  return { inserted: await insertAlertEvents(db, run.events, run.runId ?? null) };
}

export interface EntryZoneRow {
  symbol: string;
  horizon: string;
  recommendation: string;
  date: IsoDate;
  /** The session whose share terms the levels are in (adjusted for splits and bonuses up to it). */
  barDate: IsoDate | null;
  entryLow: number;
  entryHigh: number;
  stop: number | null;
  target1: number | null;
}

/** The swing and positional buy calls of `session` with an entry zone, for the given stocks. */
export async function readEntryZones(db: Db, session: IsoDate, symbols: readonly string[]): Promise<EntryZoneRow[]> {
  if (!symbols.length) return [];
  const rows = await db
    .select({
      symbol: signals.symbol, horizon: signals.horizon, recommendation: signals.recommendation, date: signals.date, barDate: signals.barDate,
      entryLow: signals.entryLow, entryHigh: signals.entryHigh, stop: signals.stop, target1: signals.target1,
    })
    .from(signals)
    .where(and(
      inArray(signals.symbol, [...symbols]),
      inArray(signals.horizon, ["SWING", "POSITIONAL"]),
      inArray(signals.recommendation, ["BUY", "STRONG_BUY"]),
      eq(signals.date, session),
    ))
    .orderBy(asc(signals.symbol), asc(signals.horizon));
  return rows.filter((r): r is EntryZoneRow => r.entryLow != null && r.entryHigh != null);
}

export interface StoredAlert extends NewAlert {
  id: number;
  createdAt: string;
}

/** Alerts not yet sent by Telegram, stored at or after `since` (an ISO timestamp), most important first. */
export async function readUnsentAlerts(db: Db, since: string): Promise<StoredAlert[]> {
  return db
    .select({
      id: alertEvents.id, key: alertEvents.key, session: alertEvents.session, kind: alertEvents.kind, symbol: alertEvents.symbol, source: alertEvents.source,
      severity: alertEvents.severity, title: alertEvents.title, message: alertEvents.message, detail: alertEvents.detail, createdAt: alertEvents.createdAt,
    })
    .from(alertEvents)
    .where(and(isNull(alertEvents.notifiedAt), gte(alertEvents.createdAt, since)))
    .orderBy(desc(alertEvents.severity), asc(alertEvents.session), asc(alertEvents.id));
}

export async function markAlertsSent(db: Db, ids: readonly number[]): Promise<void> {
  for (let i = 0; i < ids.length; i += BATCH) {
    await db.update(alertEvents).set({ notifiedAt: sql`now()` }).where(inArray(alertEvents.id, ids.slice(i, i + BATCH)));
  }
}
