/**
 * Plays one signal's trade plan forward over the sessions after it, with explicit, conservative fill rules, for
 * backtests (Phase 6). Only bars after the signal's session are used, so nothing the signal could not have known
 * goes into its entry.
 *
 * Fill rules (all on daily bars, so the order of prices inside a session is unknown and the worse case is taken):
 * - Signals are computed after the close; orders start the next session.
 * - PULLBACK entry: a limit buy at the top of the entry zone, open for `fillWindow` sessions. It fills at the open
 *   when the open is at or under the limit, otherwise at the limit when the low trades below it. A session that
 *   opens under the stop cancels it (the plan no longer holds).
 * - BREAKOUT entry: a daily close above the trigger and at or under the top of the zone, within `breakoutWindow`
 *   sessions; the buy is at the next open, with slippage, unless that open is above the zone. A close above the
 *   zone, or under the stop, before that cancels it.
 * - Stop: a stop-market order. A session opening under it exits at the open; one trading through it exits at the
 *   stop; both with slippage. On a session that reaches both the stop and a target, the stop is assumed first.
 * - Targets: limit sells. The first sells `partialAtTarget1` of the position; the rest then has its stop at the
 *   entry price (from the next session) and aims for the second target.
 * - Time stop: if the first target has not been reached after `timeStopSessions` sessions, exit at that close; the
 *   rest of a position after the first target exits at the close after `maxHoldSessions`.
 * - The data ending first leaves the trade open, marked at the last close, or the order waiting (no `lastDate`).
 *   Unless the stock never trades again (`endsForGood`: delisted, merged away, or suspended until the data ends):
 *   then a position still held is sold at its last close (exit `DELISTED`, with the usual charges, no slippage),
 *   and an order still waiting ends on that session (`NO_DATA`).
 */
import { DEFAULT_COSTS, orderCosts, withSlippage, type CostSettings } from "./costs.js";

export interface SimBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface SimPlan {
  entryType: "PULLBACK" | "BREAKOUT";
  entryLow: number;
  entryHigh: number;
  stop: number;
  target1: number;
  target2: number;
}

export interface SimRules {
  fillWindow: number;
  breakoutWindow: number;
  partialAtTarget1: number;
  timeStopSessions: number;
  maxHoldSessions: number;
  /** Rupees put into each trade (for whole shares and fixed charges such as brokerage and DP). */
  notional: number;
  costs: Partial<CostSettings>;
}

export const DEFAULT_SIM_RULES: Omit<SimRules, "timeStopSessions" | "maxHoldSessions"> = {
  fillWindow: 3,
  breakoutWindow: 10,
  partialAtTarget1: 0.5,
  notional: 100_000,
  costs: DEFAULT_COSTS,
};

export type ExitReason = "STOP" | "BREAKEVEN_STOP" | "TARGET1" | "TARGET2" | "TIME" | "DELISTED" | "OPEN";
export type NoEntryReason = "NOT_FILLED" | "GAP_BELOW_STOP" | "NO_BREAKOUT" | "CLOSED_ABOVE_ZONE" | "OPENED_ABOVE_ZONE" | "CLOSED_BELOW_STOP" | "NO_DATA";

export interface SimFill {
  date: string;
  price: number;
  shares: number;
  reason: ExitReason;
}

export type SimResult =
  | {
      status: "NO_ENTRY";
      reason: NoEntryReason;
      /** The session that ended the order: the one that cancelled it, or the last of its window. Absent when the data
       *  ends first, while the order could still fill. */
      lastDate?: string;
    }
  | {
      status: "CLOSED" | "OPEN";
      entryDate: string;
      entryPrice: number;
      shares: number;
      exits: SimFill[];
      /** Sessions from the entry session to the last exit, both counted. */
      sessions: number;
      /** Return per unit of initial risk (entry − stop), before costs, averaged over the exits by shares. */
      rMultiple: number;
      grossReturnPct: number;
      /** After brokerage, statutory charges and slippage. */
      netReturnPct: number;
      costs: number;
      /** Whether the first target came before the stop: null when neither was reached. */
      target1BeforeStop: boolean | null;
      /** Largest move in favour and against, percent of the entry, while the trade was open. */
      mfePct: number;
      maePct: number;
    };

export interface SimOptions {
  /** The stock never trades after the last bar given (delisted, merged away, or suspended until the data ends). */
  endsForGood?: boolean;
}

const noEntry = (reason: NoEntryReason, lastDate: string | undefined): SimResult => (lastDate ? { status: "NO_ENTRY", reason, lastDate } : { status: "NO_ENTRY", reason });

/** Simulates one long trade; `after` holds the sessions after the signal, oldest first. */
export function simulateTrade(plan: SimPlan, after: readonly SimBar[], rules: SimRules, opts: SimOptions = {}): SimResult {
  const costs = rules.costs;
  if (!after.length) return { status: "NO_ENTRY", reason: "NO_DATA" };
  // An order whose window outlasts the data: it is still waiting, unless the stock has stopped trading for good.
  const ended = (reason: NoEntryReason, windowEnd: string | undefined): SimResult =>
    windowEnd ? noEntry(reason, windowEnd) : opts.endsForGood ? noEntry("NO_DATA", after.at(-1)!.date) : noEntry(reason, undefined);

  // ---- entry ----
  let entryIndex = -1;
  let entryPrice = 0;
  let fillAtOpen = true;
  if (plan.entryType === "PULLBACK") {
    for (let k = 0; k < Math.min(rules.fillWindow, after.length); k++) {
      const b = after[k]!;
      if (b.open <= plan.stop) return { status: "NO_ENTRY", reason: "GAP_BELOW_STOP", lastDate: b.date };
      if (b.open <= plan.entryHigh) {
        entryPrice = b.open;
      } else if (b.low < plan.entryHigh) {
        entryPrice = plan.entryHigh;
        fillAtOpen = false;
      } else continue;
      entryIndex = k;
      break;
    }
    if (entryIndex < 0) return ended("NOT_FILLED", after[rules.fillWindow - 1]?.date);
  } else {
    let trigger = -1;
    for (let k = 0; k < Math.min(rules.breakoutWindow, after.length); k++) {
      const b = after[k]!;
      if (b.close < plan.stop) return { status: "NO_ENTRY", reason: "CLOSED_BELOW_STOP", lastDate: b.date };
      if (b.close > plan.entryHigh) return { status: "NO_ENTRY", reason: "CLOSED_ABOVE_ZONE", lastDate: b.date };
      if (b.close > plan.entryLow) {
        trigger = k;
        break;
      }
    }
    if (trigger < 0) return ended("NO_BREAKOUT", after[rules.breakoutWindow - 1]?.date);
    const next = after[trigger + 1];
    if (!next) return noEntry("NO_DATA", opts.endsForGood ? after[trigger]!.date : undefined);
    if (next.open > plan.entryHigh) return { status: "NO_ENTRY", reason: "OPENED_ABOVE_ZONE", lastDate: next.date };
    if (next.open <= plan.stop) return { status: "NO_ENTRY", reason: "GAP_BELOW_STOP", lastDate: next.date };
    entryIndex = trigger + 1;
    entryPrice = withSlippage("BUY", next.open, costs);
  }

  const shares = Math.max(1, Math.floor(rules.notional / entryPrice));
  const partial = Math.floor(shares * rules.partialAtTarget1);
  const risk = entryPrice - plan.stop;
  const exits: SimFill[] = [];
  let held = shares;
  let stop = plan.stop;
  let target1Hit = false;
  let stopHitFirst = false;
  let pendingBreakeven = false;
  let mfe = 0, mae = 0;
  let last = entryIndex;

  const sell = (k: number, price: number, n: number, reason: ExitReason) => {
    if (n <= 0) return;
    exits.push({ date: after[k]!.date, price, shares: n, reason });
    held -= n;
  };
  const stopOut = (k: number, price: number) => {
    if (!target1Hit) stopHitFirst = true;
    sell(k, withSlippage("SELL", price, costs), held, stop >= entryPrice ? "BREAKEVEN_STOP" : "STOP");
  };
  const hitTarget1 = (k: number, price: number) => {
    target1Hit = true;
    sell(k, price, partial, "TARGET1");
    pendingBreakeven = true; // the stop moves to the entry from the next session
  };

  for (let k = entryIndex; k < after.length && held > 0; k++) {
    const b = after[k]!;
    last = k;
    const first = k === entryIndex;
    const sessions = k - entryIndex + 1;
    if (pendingBreakeven) {
      stop = Math.max(stop, entryPrice);
      pendingBreakeven = false;
    }
    // On an entry session filled inside the session, only its close surely came after the fill.
    const targetsLive = !first || fillAtOpen;
    mfe = Math.max(mfe, ((targetsLive ? b.high : b.close) / entryPrice - 1) * 100);
    mae = Math.min(mae, (b.low / entryPrice - 1) * 100);

    // A gap up through a target fills at the open, before anything else in the session.
    if (!first && !target1Hit && b.open >= plan.target1) hitTarget1(k, b.open);
    if (!first && target1Hit && b.open >= plan.target2) {
      sell(k, b.open, held, "TARGET2");
      break;
    }
    // Then the stop, the worse case when a session reaches both a stop and a target.
    if (!first && b.open <= stop) {
      stopOut(k, b.open);
      break;
    }
    if (b.low <= stop) {
      stopOut(k, stop);
      break;
    }
    if (targetsLive && !target1Hit && b.high > plan.target1) hitTarget1(k, plan.target1);
    if (targetsLive && target1Hit && b.high > plan.target2) {
      sell(k, plan.target2, held, "TARGET2");
      break;
    }
    if (sessions >= (target1Hit ? rules.maxHoldSessions : rules.timeStopSessions)) {
      sell(k, withSlippage("SELL", b.close, costs), held, "TIME");
      break;
    }
  }

  if (held > 0 && opts.endsForGood) sell(last, after[last]!.close, held, "DELISTED");
  const open = held > 0;
  if (open) exits.push({ date: after[last]!.date, price: after[last]!.close, shares: held, reason: "OPEN" });
  const proceeds = exits.reduce((a, x) => a + x.price * x.shares, 0);
  const basis = entryPrice * shares;
  const charges = orderCosts("BUY", entryPrice, shares, costs).total
    + exits.filter((x) => x.reason !== "OPEN").reduce((a, x) => a + orderCosts("SELL", x.price, x.shares, costs).total, 0);
  // Charges are counted once per sale; the DP charge is per stock per day, so two sales on one day pay it once.
  const dpDays = new Set(exits.filter((x) => x.reason !== "OPEN").map((x) => x.date)).size;
  const extraDp = (exits.filter((x) => x.reason !== "OPEN").length - dpDays) * (costs.dpPerSell ?? DEFAULT_COSTS.dpPerSell);
  const totalCosts = charges - extraDp;
  const rMultiple = exits.reduce((a, x) => a + ((x.price - entryPrice) / risk) * x.shares, 0) / shares;
  return {
    status: open ? "OPEN" : "CLOSED",
    entryDate: after[entryIndex]!.date,
    entryPrice,
    shares,
    exits,
    sessions: last - entryIndex + 1,
    rMultiple,
    grossReturnPct: (proceeds / basis - 1) * 100,
    netReturnPct: ((proceeds - totalCosts) / basis - 1) * 100,
    costs: totalCosts,
    target1BeforeStop: target1Hit ? true : stopHitFirst ? false : null,
    mfePct: mfe,
    maePct: mae,
  };
}
