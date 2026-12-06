/**
 * Validation helpers for backtests (Phase 6): calibration of a score against outcomes, and walk-forward splits of
 * a session calendar into training and out-of-sample test windows.
 */
import { wilson } from "./metrics.js";

export interface CalibrationRow {
  /** Bucket of the score: from (inclusive) to (exclusive; the last bucket includes its upper edge). */
  from: number;
  to: number;
  n: number;
  hits: number;
  /** Observed rate with a 95% Wilson interval; null under `minSample` observations (too few to show). */
  rate: number | null;
  low: number | null;
  high: number | null;
}

/**
 * How often an outcome happened (for example, the first target before the stop) for each bucket of a score (for
 * example, model confidence). Rates are reported only for buckets with at least `minSample` observations.
 */
export function calibrationTable(obs: ReadonlyArray<{ score: number; hit: boolean }>, edges: readonly number[], minSample = 30): CalibrationRow[] {
  const rows: CalibrationRow[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const from = edges[i]!, to = edges[i + 1]!;
    const last = i + 2 === edges.length;
    const inBucket = obs.filter((o) => o.score >= from && (o.score < to || (last && o.score <= to)));
    const hits = inBucket.filter((o) => o.hit).length;
    const w = inBucket.length >= minSample ? wilson(hits, inBucket.length) : null;
    rows.push({ from, to, n: inBucket.length, hits, rate: w?.p ?? null, low: w?.low ?? null, high: w?.high ?? null });
  }
  return rows;
}

/** Mean squared error of probability forecasts against outcomes (0 is perfect; 0.25 is a coin's). */
export function brierScore(obs: ReadonlyArray<{ p: number; hit: boolean }>): number | null {
  if (!obs.length) return null;
  return obs.reduce((a, o) => a + (o.p - (o.hit ? 1 : 0)) ** 2, 0) / obs.length;
}

export interface Fold {
  /** Training window (null for the first fold of a rule set that is not fitted). */
  train: { from: string; to: string } | null;
  test: { from: string; to: string };
}

export interface FoldOptions {
  /** Sessions in each test window. */
  test: number;
  /** Sessions in a rolling training window; omitted: every session before the test window (anchored). */
  train?: number;
  /** Sessions dropped between training and test, so trades open across the boundary cannot leak (default 0). */
  embargo?: number;
  /** Training sessions the first fold needs (default: one test window). */
  minTrain?: number;
}

/**
 * Consecutive out-of-sample test windows over a calendar, each after its training window. Every test session
 * belongs to exactly one fold; no test session is ever in its own fold's training window.
 */
export function walkForwardFolds(sessions: readonly string[], opts: FoldOptions): Fold[] {
  const embargo = opts.embargo ?? 0;
  const minTrain = opts.minTrain ?? opts.test;
  const folds: Fold[] = [];
  for (let start = minTrain + embargo; start < sessions.length; start += opts.test) {
    const end = Math.min(sessions.length, start + opts.test) - 1;
    const trainEnd = start - embargo - 1;
    const trainStart = opts.train ? Math.max(0, trainEnd - opts.train + 1) : 0;
    folds.push({
      train: trainEnd >= trainStart ? { from: sessions[trainStart]!, to: sessions[trainEnd]! } : null,
      test: { from: sessions[start]!, to: sessions[end]! },
    });
  }
  return folds;
}
