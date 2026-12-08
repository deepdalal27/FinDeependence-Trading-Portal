/**
 * Forward (paper) performance of the signals (Phase 6). Every new buy in the signal log, a session whose call
 * became BUY or STRONG BUY with an entry plan (a stock's first call does not count), is played forward over the
 * sessions that came after it, with the backtest's fill rules and costs, and recomputed on each run until final.
 * Nothing in it was known when the call was made: this is the model's out-of-sample record, and the evidence that
 * calibrated probabilities will need.
 *
 * As in the backtest, a stock is not bought again while an order or trade from an earlier new buy in the same
 * horizon is live at the close of the signal's session (such buys are SKIPPED). Plans are in the prices of their
 * session: a split or bonus after it scales the plan's levels with the bars.
 */
import { addDays, type IsoDate } from "@fd/core";
import { adjustPriceBars } from "@fd/data";
import {
  readEquityBars, readFinalOutcomesOf, readForwardCandidates, readIndexBars, readOutcomeStats, readScalingActions, replaceOpenOutcomes, type ForwardCandidate,
  type LeanBar, type OutcomeStatsRow, type SignalOutcomeRow,
} from "@fd/db";
import { calibrationTable, simulateTrade, tradeStats, type SimRules } from "@fd/quant";
import { benchmarkReturnPct, simRulesFor } from "./backtest.js";
import { BENCHMARK_INDEX } from "./indices.js";
import { inRun, type JobDeps, type JobStats } from "./jobs.js";

const SYMBOL_CHUNK = 150;
/** The horizons tracked: investment needs fundamentals, and intraday is not supported. */
export const FORWARD_HORIZONS = ["SWING", "POSITIONAL"] as const;
type TrackedHorizon = (typeof FORWARD_HORIZONS)[number];
/** Confidence buckets for the calibration table. */
const CONFIDENCE_EDGES = [0, 40, 50, 60, 70, 80, 90, 100];

/** Product of the split and bonus factors with an ex-date after `date`: converts that session's prices to today's basis. */
export function factorAfter(actions: ReadonlyArray<{ exDate: IsoDate; adjustmentFactor: number }>, date: IsoDate): number {
  return actions.filter((a) => a.exDate > date).reduce((f, a) => f * a.adjustmentFactor, 1);
}

/** Entry type of a logged plan: stored from 8 Dec 2026; before that, a trigger above the close was a breakout. */
export function entryTypeOf(c: Pick<ForwardCandidate, "entryType" | "entryLow" | "reference">): "PULLBACK" | "BREAKOUT" {
  if (c.entryType === "PULLBACK" || c.entryType === "BREAKOUT") return c.entryType;
  return c.reference != null && c.entryLow > c.reference ? "BREAKOUT" : "PULLBACK";
}

/** Sessions an order waits before it expires: the pullback's fill window, or the breakout's window and its entry session. */
const orderSessions = (entryType: "PULLBACK" | "BREAKOUT", rules: SimRules) => (entryType === "BREAKOUT" ? rules.breakoutWindow + 1 : rules.fillWindow);

export interface ForwardSummary {
  horizon: string;
  /** New buys by status. */
  counts: Record<string, number>;
  /** Closed trades, net of costs. */
  closed: ReturnType<typeof tradeStats>;
  /** Closed trades' net return less Nifty 50's over the same sessions, percent, with a 95% interval. */
  excessVsBenchmark: { trades: number; meanPct: number | null; lowPct: number | null; highPct: number | null };
  /** How often the first target came before the stop, by confidence (a rate needs 30 resolved trades). */
  calibration: ReturnType<typeof calibrationTable>;
  firstSignal: IsoDate | null;
  asOf: IsoDate | null;
}

/** Statistics of the stored outcomes of one horizon. */
export function summarizeOutcomes(horizon: string, rows: readonly OutcomeStatsRow[]): ForwardSummary {
  const mine = rows.filter((r) => r.horizon === horizon);
  const counts: Record<string, number> = {};
  for (const r of mine) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const closed = mine.filter((r) => r.status === "CLOSED" && r.netReturnPct != null);
  const excess = tradeStats(
    closed.filter((r) => r.benchmarkReturnPct != null).map((r) => ({ netReturnPct: r.netReturnPct! - r.benchmarkReturnPct!, rMultiple: 0, sessions: 0 })),
  );
  return {
    horizon,
    counts,
    closed: tradeStats(closed.map((r) => ({ netReturnPct: r.netReturnPct!, rMultiple: r.rMultiple ?? 0, sessions: r.sessions ?? 0 }))),
    excessVsBenchmark: { trades: excess.trades, meanPct: excess.expectancyPct, lowPct: excess.expectancyLowPct, highPct: excess.expectancyHighPct },
    calibration: calibrationTable(
      mine.filter((r) => r.target1BeforeStop != null && r.confidence != null).map((r) => ({ score: r.confidence!, hit: r.target1BeforeStop! })),
      CONFIDENCE_EDGES,
    ),
    firstSignal: mine.reduce<IsoDate | null>((a, r) => (!a || r.signalDate < a ? r.signalDate : a), null),
    asOf: mine.reduce<IsoDate | null>((a, r) => (r.asOf && (!a || r.asOf > a) ? r.asOf : a), null),
  };
}

interface Earlier {
  signalDate: IsoDate;
  status: SignalOutcomeRow["status"];
  liveUntil: IsoDate | null;
}

/** Whether an earlier new buy's order or trade was still live at the close of `date`. */
function liveAt(o: Earlier, date: IsoDate): boolean {
  if (o.signalDate >= date || o.status === "SKIPPED") return false;
  // Pending or open now: live at every session since the signal, so at `date` too.
  if (o.liveUntil == null) return o.status === "PENDING" || o.status === "OPEN";
  return o.liveUntil > date;
}

/** An outcome without a trade: the candidate's identity and the latest session seen. */
function baseRow(c: ForwardCandidate, asOf: IsoDate | null): Omit<SignalOutcomeRow, "status" | "reason" | "final" | "liveUntil"> {
  return {
    signalLogId: c.id, symbol: c.symbol, horizon: c.horizon, signalDate: c.date, recommendation: c.recommendation, confidence: c.confidence, entryType: entryTypeOf(c),
    entryDate: null, entryPrice: null, exitDate: null, exitReason: null, sessions: null, grossReturnPct: null, netReturnPct: null, rMultiple: null,
    target1BeforeStop: null, mfePct: null, maePct: null, benchmarkReturnPct: null, asOf,
  };
}

/**
 * One candidate's outcome from the stock's sessions after it (`after`, in today's prices), the market's sessions
 * after it, and the split and bonus factor that brings the plan to today's prices.
 */
export function outcomeOf(
  c: ForwardCandidate,
  after: readonly LeanBar[],
  marketAfter: readonly IsoDate[],
  factor: number,
  bench: { calendar: readonly IsoDate[]; close: ReadonlyMap<IsoDate, number> },
): SignalOutcomeRow {
  const rules = simRulesFor(c.horizon as TrackedHorizon);
  const base = baseRow(c, after.at(-1)?.date ?? null);
  const entryType = base.entryType as "PULLBACK" | "BREAKOUT";
  const plan = { entryType, entryLow: c.entryLow * factor, entryHigh: c.entryHigh * factor, stop: c.stop * factor, target1: c.target1 * factor, target2: c.target2 * factor };
  const r = simulateTrade(plan, after, rules);
  if (r.status === "NO_ENTRY") {
    if (r.lastDate) return { ...base, status: "NO_ENTRY", reason: r.reason, final: true, liveUntil: r.lastDate };
    // The data ended first. A stock that has not traded for twice the order's sessions is taken as not filled.
    const stale = 2 * orderSessions(entryType, rules);
    if (after.length < stale && marketAfter.length >= stale) return { ...base, status: "NO_ENTRY", reason: "NO_DATA", final: true, liveUntil: marketAfter[stale - 1]! };
    return { ...base, status: "PENDING", reason: null, final: false, liveUntil: null };
  }
  const last = r.exits.at(-1)!;
  const closed = r.status === "CLOSED";
  return {
    ...base, status: r.status, reason: null, final: closed, liveUntil: closed ? last.date : null,
    entryDate: r.entryDate, entryPrice: r.entryPrice, exitDate: closed ? last.date : null, exitReason: closed ? last.reason : null, sessions: r.sessions,
    grossReturnPct: r.grossReturnPct, netReturnPct: r.netReturnPct, rMultiple: r.rMultiple, target1BeforeStop: r.target1BeforeStop,
    mfePct: r.mfePct, maePct: r.maePct, benchmarkReturnPct: benchmarkReturnPct(bench.calendar, bench.close, r.entryDate, last.date),
  };
}

export async function runForward(deps: JobDeps): Promise<JobStats & { summaries: ForwardSummary[] }> {
  const summaries: ForwardSummary[] = [];
  const stats = await inRun(deps, "forward", {}, async (runId, stats) => {
    const { db } = deps;
    const cands = await readForwardCandidates(db, FORWARD_HORIZONS);
    stats.candidates = cands.length;
    const rows: SignalOutcomeRow[] = [];
    if (cands.length) {
      const firstOf = new Map<string, IsoDate>();
      for (const c of cands) if (!firstOf.has(c.symbol)) firstOf.set(c.symbol, c.date); // oldest first
      const symbols = [...firstOf.keys()].sort((a, b) => firstOf.get(a)!.localeCompare(firstOf.get(b)!) || a.localeCompare(b));
      const bench = await readIndexBars(db, BENCHMARK_INDEX, addDays(cands[0]!.date, -10), "2999-12-31");
      const calendar = bench.map((b) => b.date);
      const benchClose = new Map(bench.map((b) => [b.date, b.close]));
      const scaling = await readScalingActions(db);
      // Bars after each stock's oldest candidate, in today's prices; a chunk starts at its oldest stock's date.
      const barsOf = new Map<string, LeanBar[]>();
      for (let i = 0; i < symbols.length; i += SYMBOL_CHUNK) {
        const chunk = symbols.slice(i, i + SYMBOL_CHUNK);
        const bars = await readEquityBars(db, chunk, addDays(firstOf.get(chunk[0]!)!, 1), "2999-12-31");
        for (const [symbol, list] of bars) barsOf.set(symbol, adjustPriceBars(list, scaling.get(symbol) ?? []));
      }

      // Final outcomes per stock and horizon, then each candidate as it is computed, oldest first.
      const earlier = new Map<string, Earlier[]>();
      const remember = (key: string, o: Earlier) => {
        const list = earlier.get(key);
        if (list) list.push(o);
        else earlier.set(key, [o]);
      };
      for (const o of await readFinalOutcomesOf(db, symbols)) remember(`${o.symbol}|${o.horizon}`, o);

      for (const c of cands) {
        const key = `${c.symbol}|${c.horizon}`;
        let row: SignalOutcomeRow;
        if ((earlier.get(key) ?? []).some((o) => liveAt(o, c.date))) {
          // Not bought again. Final: an order or trade live then stays a fact whatever happens next.
          row = {
            ...baseRow(c, barsOf.get(c.symbol)?.at(-1)?.date ?? null),
            status: "SKIPPED", reason: "an order or trade from an earlier new buy was still live", final: true, liveUntil: null,
          };
        } else {
          const after = (barsOf.get(c.symbol) ?? []).filter((b) => b.date > c.date);
          const marketAfter = calendar.filter((d) => d > c.date);
          row = outcomeOf(c, after, marketAfter, factorAfter(scaling.get(c.symbol) ?? [], c.date), { calendar, close: benchClose });
        }
        rows.push(row);
        remember(key, row);
        const k = row.status.toLowerCase();
        stats[k] = (stats[k] ?? 0) + 1;
      }
    }
    const { written, removed } = await replaceOpenOutcomes(db, rows, runId);
    stats.written = written;
    stats.removed = removed;
    const all = await readOutcomeStats(db);
    for (const h of FORWARD_HORIZONS) summaries.push(summarizeOutcomes(h, all));
  });
  return { ...stats, summaries };
}
