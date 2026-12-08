import { describe, expect, it } from "vitest";
import { DEFAULT_COSTS, orderCosts, withSlippage } from "./costs.js";
import { curveStats, tradeStats, wilson } from "./metrics.js";
import { DEFAULT_SIM_RULES, simulateTrade, type SimBar, type SimPlan, type SimRules } from "./simulate.js";
import { brierScore, calibrationTable, walkForwardFolds } from "./validation.js";
import { portfolioBacktest, type PortfolioTrade } from "./portfolio.js";

describe("trading costs (NSE delivery)", () => {
  it("adds brokerage, STT, exchange and SEBI charges, stamp duty on buys, GST and the DP charge on sells", () => {
    const buy = orderCosts("BUY", 1000, 100);
    expect(buy.brokerage).toBe(20); // ₹20, under 0.1% of ₹1,00,000
    expect(buy.stt).toBeCloseTo(100, 10);
    expect(buy.exchange).toBeCloseTo(3.07, 10);
    expect(buy.sebi).toBeCloseTo(0.1, 10);
    expect(buy.stamp).toBeCloseTo(15, 10);
    expect(buy.gst).toBeCloseTo(0.18 * (20 + 3.07 + 0.1), 10);
    expect(buy.dp).toBe(0);
    expect(buy.total).toBeCloseTo(142.3406, 6);
    const sell = orderCosts("SELL", 1000, 100);
    expect(sell.stamp).toBe(0);
    expect(sell.dp).toBe(15.34);
    expect(sell.total).toBeCloseTo(142.6806, 6);
    // Small orders: brokerage is capped at 0.1% of the value.
    expect(orderCosts("BUY", 50, 100).brokerage).toBeCloseTo(5, 10);
    // A discount broker with free delivery.
    expect(orderCosts("BUY", 1000, 100, { brokeragePerOrder: 0 }).brokerage).toBe(0);
  });

  it("market fills move against the trader by the slippage", () => {
    expect(withSlippage("BUY", 100)).toBeCloseTo(100.1, 10);
    expect(withSlippage("SELL", 100)).toBeCloseTo(99.9, 10);
    expect(withSlippage("SELL", 100, { slippagePct: 0 })).toBe(100);
  });
});

/** Sessions from 2026-01-01, one per day (weekends do not matter here). */
const bars = (rows: Array<[number, number, number, number]>): SimBar[] =>
  rows.map(([open, high, low, close], i) => ({ date: `2026-01-${String(i + 2).padStart(2, "0")}`, open, high, low, close }));

const plan: SimPlan = { entryType: "PULLBACK", entryLow: 99, entryHigh: 100.5, stop: 96, target1: 106, target2: 112 };
const noCosts = { ...DEFAULT_COSTS, slippagePct: 0, brokeragePerOrder: 0, sttPct: 0, exchangePct: 0, sebiPct: 0, stampBuyPct: 0, dpPerSell: 0 };
const rules = (over: Partial<SimRules> = {}): SimRules => ({ ...DEFAULT_SIM_RULES, timeStopSessions: 15, maxHoldSessions: 30, notional: 10_000, costs: noCosts, ...over });

describe("trade simulation", () => {
  it("a pullback fills at the open inside the zone, sells half at the first target and the rest at the second", () => {
    const r = simulateTrade(plan, bars([[100, 101, 99.5, 100.8], [101, 107, 100.5, 106.5], [106, 113, 105, 112.5]]), rules());
    expect(r.status).toBe("CLOSED");
    if (r.status === "NO_ENTRY") return;
    expect(r).toMatchObject({ entryDate: "2026-01-02", entryPrice: 100, shares: 100, sessions: 3, target1BeforeStop: true });
    expect(r.exits).toEqual([
      { date: "2026-01-03", price: 106, shares: 50, reason: "TARGET1" },
      { date: "2026-01-04", price: 112, shares: 50, reason: "TARGET2" },
    ]);
    expect(r.rMultiple).toBeCloseTo((0.5 * 6 + 0.5 * 12) / 4, 10);
    expect(r.grossReturnPct).toBeCloseTo(9, 10);
    expect(r.netReturnPct).toBeCloseTo(9, 10); // no costs in these rules
  });

  it("a limit fill inside the session does not count that session's earlier high as a target", () => {
    // Opens above the zone at 103, trades down to 100: filled at 100.5. Its high of 107 may have come first.
    const r = simulateTrade(plan, bars([[103, 107, 100, 101], [101, 102, 99, 101], [101, 101.5, 95, 96]]), rules());
    if (r.status === "NO_ENTRY") throw new Error("expected a fill");
    expect(r.entryPrice).toBe(100.5);
    expect(r.exits).toEqual([{ date: "2026-01-04", price: 96, shares: 99, reason: "STOP" }]);
    expect(r.target1BeforeStop).toBe(false);
  });

  it("no fill: a gap under the stop cancels, an order the price never reaches expires", () => {
    expect(simulateTrade(plan, bars([[95, 97, 94, 96]]), rules())).toEqual({ status: "NO_ENTRY", reason: "GAP_BELOW_STOP", lastDate: "2026-01-02" });
    const above = bars([[102, 104, 101, 103], [103, 105, 102, 104], [104, 106, 103, 105], [101, 101, 99, 100]]);
    // The order expires after its third session; with fewer sessions it could still fill, so it has no last date.
    expect(simulateTrade(plan, above, rules())).toEqual({ status: "NO_ENTRY", reason: "NOT_FILLED", lastDate: "2026-01-04" });
    expect(simulateTrade(plan, above.slice(0, 2), rules())).toEqual({ status: "NO_ENTRY", reason: "NOT_FILLED" });
    expect(simulateTrade(plan, [], rules())).toEqual({ status: "NO_ENTRY", reason: "NO_DATA" });
  });

  it("stops: traded through exits at the stop, a gap down exits at the open, both with slippage", () => {
    const slip = { ...noCosts, slippagePct: 0.1 };
    const through = simulateTrade(plan, bars([[100, 101, 99, 100], [99, 99.5, 95, 95.5]]), rules({ costs: slip }));
    if (through.status === "NO_ENTRY") throw new Error("expected a fill");
    expect(through.exits[0]).toMatchObject({ reason: "STOP", price: 96 * 0.999 });
    expect(through.rMultiple).toBeCloseTo((96 * 0.999 - 100) / 4, 10);
    const gap = simulateTrade(plan, bars([[100, 101, 99, 100], [92, 93, 91, 92]]), rules({ costs: slip }));
    if (gap.status === "NO_ENTRY") throw new Error("expected a fill");
    expect(gap.exits[0]).toMatchObject({ reason: "STOP", price: 92 * 0.999 });
    expect(gap.maePct).toBeCloseTo(-9, 10);
  });

  it("a session reaching both the stop and the first target counts as stopped (the worse case)", () => {
    const r = simulateTrade(plan, bars([[100, 101, 99, 100], [100, 107, 95, 101]]), rules());
    if (r.status === "NO_ENTRY") throw new Error("expected a fill");
    expect(r.exits.map((x) => x.reason)).toEqual(["STOP"]);
    expect(r.target1BeforeStop).toBe(false);
  });

  it("a gap up through the first target fills at the open; the rest is then stopped at the entry", () => {
    const r = simulateTrade(plan, bars([[100, 101, 99, 100], [108, 109, 107, 108], [104, 105, 99.5, 100]]), rules());
    if (r.status === "NO_ENTRY") throw new Error("expected a fill");
    expect(r.exits).toEqual([
      { date: "2026-01-03", price: 108, shares: 50, reason: "TARGET1" },
      { date: "2026-01-04", price: 100, shares: 50, reason: "BREAKEVEN_STOP" },
    ]);
    expect(r.target1BeforeStop).toBe(true);
  });

  it("time stop: no first target within the horizon's sessions exits at the close; data ending leaves it open", () => {
    const flat = bars(Array.from({ length: 20 }, () => [100, 101, 99, 100.5] as [number, number, number, number]));
    const timed = simulateTrade(plan, flat, rules({ timeStopSessions: 5 }));
    if (timed.status === "NO_ENTRY") throw new Error("expected a fill");
    expect(timed.exits).toEqual([{ date: "2026-01-06", price: 100.5, shares: 100, reason: "TIME" }]);
    expect(timed.target1BeforeStop).toBeNull();
    const open = simulateTrade(plan, flat.slice(0, 3), rules());
    expect(open).toMatchObject({ status: "OPEN", exits: [{ reason: "OPEN", price: 100.5, shares: 100 }] });
  });

  it("a breakout buys at the next open after a close above the trigger, unless it runs past the zone", () => {
    const bo: SimPlan = { entryType: "BREAKOUT", entryLow: 101.5, entryHigh: 102, stop: 97.5, target1: 107.5, target2: 113.5 };
    const slip = { ...noCosts, slippagePct: 0.1 };
    const r = simulateTrade(bo, bars([[100, 101, 99, 100.5], [100.5, 102, 100, 101.8], [101.9, 108, 101, 107]]), rules({ costs: slip }));
    if (r.status === "NO_ENTRY") throw new Error("expected a fill");
    expect(r.entryDate).toBe("2026-01-04");
    expect(r.entryPrice).toBeCloseTo(101.9 * 1.001, 10);
    expect(r.exits[0]).toMatchObject({ reason: "TARGET1", price: 107.5 });
    expect(simulateTrade(bo, bars([[100, 104, 99, 103.5]]), rules())).toEqual({ status: "NO_ENTRY", reason: "CLOSED_ABOVE_ZONE", lastDate: "2026-01-02" });
    expect(simulateTrade(bo, bars([[100, 102, 99, 101.8], [102.5, 103, 102, 102.8]]), rules())).toEqual({ status: "NO_ENTRY", reason: "OPENED_ABOVE_ZONE", lastDate: "2026-01-03" });
    expect(simulateTrade(bo, bars([[100, 101, 99, 100]]), rules())).toEqual({ status: "NO_ENTRY", reason: "NO_BREAKOUT" });
    const quiet = bars(Array.from({ length: 12 }, () => [100, 101, 99, 100] as [number, number, number, number]));
    expect(simulateTrade(bo, quiet, rules())).toEqual({ status: "NO_ENTRY", reason: "NO_BREAKOUT", lastDate: "2026-01-11" });
    expect(simulateTrade(bo, bars([[99, 99, 96, 97]]), rules())).toEqual({ status: "NO_ENTRY", reason: "CLOSED_BELOW_STOP", lastDate: "2026-01-02" });
    // A close above the trigger on the last session known: the buy waits for the next open.
    expect(simulateTrade(bo, bars([[100, 102, 99, 101.8]]), rules())).toEqual({ status: "NO_ENTRY", reason: "NO_DATA" });
  });

  it("a stock that stops trading for good: the position is sold at its last close, a waiting order ends there", () => {
    const flat = bars(Array.from({ length: 3 }, () => [100, 101, 99, 100.5] as [number, number, number, number]));
    const sold = simulateTrade(plan, flat, rules({ costs: DEFAULT_COSTS }), { endsForGood: true });
    if (sold.status === "NO_ENTRY") throw new Error("expected a fill");
    expect(sold).toMatchObject({ status: "CLOSED", sessions: 3, target1BeforeStop: null });
    expect(sold.exits).toEqual([{ date: "2026-01-04", price: 100.5, shares: 100, reason: "DELISTED" }]); // no slippage
    expect(sold.costs).toBeCloseTo(orderCosts("BUY", 100, 100).total + orderCosts("SELL", 100.5, 100).total, 8);
    // after the first target, the rest goes at the last close
    const half = simulateTrade(plan, bars([[100, 101, 99.5, 100.8], [101, 107, 100.5, 104]]), rules(), { endsForGood: true });
    if (half.status === "NO_ENTRY") throw new Error("expected a fill");
    expect(half.exits.map((x) => [x.reason, x.price, x.shares])).toEqual([["TARGET1", 106, 50], ["DELISTED", 104, 50]]);
    expect(half.target1BeforeStop).toBe(true);
    // orders: a pullback never reached, a breakout without its next session, a quiet breakout window cut short
    expect(simulateTrade(plan, bars([[103, 104, 102, 103]]), rules(), { endsForGood: true })).toEqual({ status: "NO_ENTRY", reason: "NO_DATA", lastDate: "2026-01-02" });
    const bo: SimPlan = { entryType: "BREAKOUT", entryLow: 101.5, entryHigh: 102, stop: 97.5, target1: 107.5, target2: 113.5 };
    expect(simulateTrade(bo, bars([[100, 102, 99, 101.8]]), rules(), { endsForGood: true })).toEqual({ status: "NO_ENTRY", reason: "NO_DATA", lastDate: "2026-01-02" });
    expect(simulateTrade(bo, bars([[100, 101, 99, 100], [100, 101, 99, 100]]), rules(), { endsForGood: true })).toEqual({ status: "NO_ENTRY", reason: "NO_DATA", lastDate: "2026-01-03" });
    // a complete window ends as before
    const quiet = bars(Array.from({ length: 12 }, () => [100, 101, 99, 100] as [number, number, number, number]));
    expect(simulateTrade(bo, quiet, rules(), { endsForGood: true })).toEqual({ status: "NO_ENTRY", reason: "NO_BREAKOUT", lastDate: "2026-01-11" });
  });

  it("costs: the net return is the gross return less every charge, and the DP charge is once a day", () => {
    const r = simulateTrade(plan, bars([[100, 101, 99.5, 100.8], [101, 113, 100.5, 112]]), rules({ costs: DEFAULT_COSTS, notional: 100_000 }));
    if (r.status === "NO_ENTRY") throw new Error("expected a fill");
    expect(r.exits.map((x) => x.reason)).toEqual(["TARGET1", "TARGET2"]);
    const expected = orderCosts("BUY", 100, 1000).total + orderCosts("SELL", 106, 500).total + orderCosts("SELL", 112, 500).total - DEFAULT_COSTS.dpPerSell;
    expect(r.costs).toBeCloseTo(expected, 8);
    expect(r.netReturnPct).toBeCloseTo(r.grossReturnPct - (100 * expected) / 100_000, 8);
  });
});

describe("performance statistics", () => {
  it("Wilson interval", () => {
    const w = wilson(5, 10)!;
    expect(w.p).toBe(0.5);
    expect(w.low).toBeCloseTo(0.2366, 4);
    expect(w.high).toBeCloseTo(0.7634, 4);
    expect(wilson(0, 0)).toBeNull();
  });

  it("trade statistics: win rate, averages, expectancy with its interval, profit factor", () => {
    const s = tradeStats([
      { netReturnPct: 6, rMultiple: 1.5, sessions: 5 },
      { netReturnPct: -4, rMultiple: -1, sessions: 3 },
      { netReturnPct: 9, rMultiple: 2.2, sessions: 10 },
      { netReturnPct: -2, rMultiple: -0.5, sessions: 15 },
    ]);
    expect(s).toMatchObject({ trades: 4, wins: 2, winRate: 0.5, averageWinPct: 7.5, averageLossPct: -3, expectancyPct: 2.25, averageSessions: 8.25 });
    expect(s.profitFactor).toBeCloseTo(15 / 6, 10);
    expect(s.expectancyR).toBeCloseTo(0.55, 10);
    expect(s.expectancyLowPct!).toBeLessThan(2.25);
    expect(s.expectancyHighPct!).toBeGreaterThan(2.25);
    expect(tradeStats([]).winRate).toBeNull();
  });

  it("curve statistics: CAGR, drawdown, Sharpe, Sortino, Calmar", () => {
    // Doubles over 248 sessions at a constant rate: CAGR 100%, no drawdown, no volatility.
    const g = Math.pow(2, 1 / 248);
    const up = Array.from({ length: 249 }, (_, i) => ({ date: `d${String(i).padStart(3, "0")}`, value: 100 * Math.pow(g, i) }));
    const s = curveStats(up)!;
    expect(s.cagrPct).toBeCloseTo(100, 8);
    expect(s.maxDrawdownPct).toBeCloseTo(0, 10);
    expect(s.sharpe).toBeNull(); // no variation
    // A peak of 120 falling to 90: a 25% drawdown from the peak's date to the trough's.
    const dd = curveStats([
      { date: "a", value: 100 }, { date: "b", value: 120 }, { date: "c", value: 90 }, { date: "d", value: 110 },
    ])!;
    expect(dd.maxDrawdownPct).toBeCloseTo(25, 10);
    expect([dd.maxDrawdownStart, dd.maxDrawdownEnd]).toEqual(["b", "c"]);
    expect(dd.sortino).not.toBeNull();
    expect(dd.calmar).toBeCloseTo(dd.cagrPct! / 25, 10);
    expect(curveStats([{ date: "a", value: 100 }])).toBeNull();
  });
});

describe("validation", () => {
  it("calibration: observed rates per bucket, withheld under the minimum sample", () => {
    const obs = [
      ...Array.from({ length: 40 }, (_, i) => ({ score: 30 + (i % 10), hit: i % 4 === 0 })), // 25% in 30–40
      ...Array.from({ length: 50 }, (_, i) => ({ score: 70 + (i % 10), hit: i % 5 !== 0 })), // 80% in 70–80
      ...Array.from({ length: 5 }, () => ({ score: 95, hit: true })),
    ];
    const t = calibrationTable(obs, [0, 40, 70, 90, 100]);
    expect(t.map((r) => [r.from, r.to, r.n, r.hits])).toEqual([[0, 40, 40, 10], [40, 70, 0, 0], [70, 90, 50, 40], [90, 100, 5, 5]]);
    expect(t[0]!.rate).toBe(0.25);
    expect(t[2]!.rate).toBe(0.8);
    expect(t[2]!.low!).toBeLessThan(0.8);
    expect(t[3]!.rate).toBeNull(); // 5 observations: too few to show a rate
    expect(calibrationTable([{ score: 100, hit: true }], [0, 100], 1)[0]!.n).toBe(1); // the top edge is included
  });

  it("Brier score", () => {
    expect(brierScore([{ p: 1, hit: true }, { p: 0, hit: false }])).toBe(0);
    expect(brierScore([{ p: 0.5, hit: true }, { p: 0.5, hit: false }])).toBe(0.25);
    expect(brierScore([])).toBeNull();
  });

  it("walk-forward folds: test windows in order, after their training window and an embargo", () => {
    const s = Array.from({ length: 10 }, (_, i) => `s${i}`);
    expect(walkForwardFolds(s, { test: 3, embargo: 1, minTrain: 2 })).toEqual([
      { train: { from: "s0", to: "s1" }, test: { from: "s3", to: "s5" } },
      { train: { from: "s0", to: "s4" }, test: { from: "s6", to: "s8" } },
      { train: { from: "s0", to: "s7" }, test: { from: "s9", to: "s9" } },
    ]);
    // Rolling training windows of 2 sessions.
    expect(walkForwardFolds(s, { test: 4, train: 2, minTrain: 2 }).map((f) => f.train)).toEqual([{ from: "s0", to: "s1" }, { from: "s4", to: "s5" }]);
  });
});

describe("portfolio", () => {
  const cal = ["d1", "d2", "d3", "d4", "d5"];
  const closes: Record<string, Record<string, number>> = {
    AAA: { d1: 100, d2: 104, d3: 108, d4: 110, d5: 111 },
    BBB: { d1: 50, d2: 49, d3: 47, d4: 46, d5: 46 },
    CCC: { d2: 200, d3: 201, d4: 202, d5: 203 },
  };
  const closeOf = (s: string, d: string) => closes[s]?.[d] ?? null;
  const free = { ...DEFAULT_COSTS, brokeragePerOrder: 0, sttPct: 0, exchangePct: 0, sebiPct: 0, stampBuyPct: 0, dpPerSell: 0, slippagePct: 0 };

  it("sizes each trade by its risk to the stop, sells as the trades did, and marks holdings at the close", () => {
    const trades: PortfolioTrade[] = [
      { symbol: "AAA", priority: 1, entryDate: "d1", entryPrice: 100, stop: 96, exits: [{ date: "d3", price: 108, fraction: 0.5 }, { date: "d4", price: 110, fraction: 0.5 }] },
      { symbol: "BBB", priority: 1, entryDate: "d1", entryPrice: 50, stop: 47.5, exits: [{ date: "d3", price: 47.5, fraction: 1 }] },
    ];
    const r = portfolioBacktest(trades, cal, closeOf, { capital: 100_000, riskPerTradePct: 1, maxPositionPct: 50, costs: free });
    // AAA: ₹1,000 risk ÷ ₹4 = 250 shares (₹25,000, under the 50% cap). BBB: ₹1,000 ÷ ₹2.5 = 400 shares (₹20,000).
    expect(r.taken).toBe(2);
    expect(r.curve[0]).toEqual({ date: "d1", value: 100_000, cash: 55_000, positions: 2 });
    // d3: AAA sells 125 at 108; BBB sells 400 at 47.5; AAA's other 125 marked at 108.
    expect(r.curve[2]!.cash).toBeCloseTo(55_000 + 125 * 108 + 400 * 47.5, 6);
    expect(r.curve[2]!.value).toBeCloseTo(55_000 + 125 * 108 + 400 * 47.5 + 125 * 108, 6);
    // d4: the rest of AAA at 110; nothing held afterwards.
    expect(r.curve[4]).toMatchObject({ positions: 0, value: 55_000 + 125 * 108 + 400 * 47.5 + 125 * 110 });
    expect(r.stats!.totalReturnPct).toBeCloseTo(((r.curve[4]!.value / 100_000) - 1) * 100, 10);
    expect(r.exposurePct!).toBeGreaterThan(0);
  });

  it("respects the cap on open positions (best first) and the cash; a trade can end the session it starts", () => {
    const trades: PortfolioTrade[] = [
      { symbol: "AAA", priority: 1, entryDate: "d2", entryPrice: 104, stop: 100, exits: [] },
      { symbol: "CCC", priority: 9, entryDate: "d2", entryPrice: 200, stop: 190, exits: [{ date: "d2", price: 190, fraction: 1 }] },
      { symbol: "BBB", priority: 5, entryDate: "d2", entryPrice: 49, stop: 45, exits: [] },
    ];
    const r = portfolioBacktest(trades, cal, closeOf, { capital: 100_000, maxPositions: 1, maxPositionPct: 100, costs: free });
    // CCC (highest priority) is bought and stopped the same session, which frees its slot for BBB; AAA finds none.
    expect(r.taken).toBe(2);
    expect(r.skipped.maxPositions).toBe(1);
    expect(r.curve[1]!.positions).toBe(1);
    // Costs are charged when they apply.
    const withCosts = portfolioBacktest(trades.slice(0, 1), cal, closeOf, { capital: 100_000, maxPositionPct: 100 });
    expect(withCosts.charges).toBeGreaterThan(0);
    expect(withCosts.curve[1]!.cash).toBeLessThan(100_000 - 104 * withCosts.curve[1]!.positions);
  });
});
