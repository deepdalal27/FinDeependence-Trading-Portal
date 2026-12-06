/**
 * A portfolio built from backtest trades (Phase 6): starting capital, fixed-fractional position sizing from the
 * risk module (never from a score), a cap on open positions, cash that must cover each purchase and its charges,
 * and a daily mark-to-market of what is held, so the equity curve has a drawdown, a Sharpe ratio and so on.
 */
import { positionSize } from "../risk/risk.js";
import { DEFAULT_COSTS, orderCosts, type CostSettings } from "./costs.js";
import { curveStats, type CurveStats } from "./metrics.js";

export interface PortfolioTrade {
  symbol: string;
  /** Among entries on one session, higher goes first (for example, model confidence). */
  priority: number;
  entryDate: string;
  entryPrice: number;
  stop: number;
  /** Sales as fractions of the position, in order; a remainder is held to the end and marked at the close. */
  exits: Array<{ date: string; price: number; fraction: number }>;
}

export interface PortfolioOptions {
  capital: number;
  riskPerTradePct: number;
  maxPositionPct: number;
  maxPositions: number;
  costs: Partial<CostSettings>;
  /** Annual risk-free rate for Sharpe and Sortino, percent. */
  riskFreePct: number;
}

export const DEFAULT_PORTFOLIO_OPTIONS: PortfolioOptions = {
  capital: 1_000_000, riskPerTradePct: 1, maxPositionPct: 10, maxPositions: 10, costs: DEFAULT_COSTS, riskFreePct: 0,
};

export interface PortfolioResult {
  curve: Array<{ date: string; value: number; cash: number; positions: number }>;
  stats: CurveStats | null;
  taken: number;
  skipped: { maxPositions: number; cash: number; size: number };
  /** Traded value (buys and sales) ÷ 2 ÷ average equity, per year, percent. */
  turnoverPct: number | null;
  /** Average share of equity invested, percent. */
  exposurePct: number | null;
  charges: number;
}

interface Holding {
  trade: PortfolioTrade;
  shares: number;
  left: number;
  nextExit: number;
}

/** Runs the trades through a portfolio over `calendar` (sessions, ascending); `closeOf` gives a stock's close. */
export function portfolioBacktest(
  trades: readonly PortfolioTrade[],
  calendar: readonly string[],
  closeOf: (symbol: string, date: string) => number | null,
  options: Partial<PortfolioOptions> = {},
): PortfolioResult {
  const o = { ...DEFAULT_PORTFOLIO_OPTIONS, ...options };
  const byEntry = new Map<string, PortfolioTrade[]>();
  for (const t of trades) (byEntry.get(t.entryDate) ?? byEntry.set(t.entryDate, []).get(t.entryDate)!).push(t);
  let cash = o.capital;
  let charges = 0;
  let traded = 0;
  const open: Holding[] = [];
  const lastClose = new Map<string, number>();
  const curve: PortfolioResult["curve"] = [];
  const skipped = { maxPositions: 0, cash: 0, size: 0 };
  let taken = 0;
  let equity = o.capital;
  let investedSum = 0;

  const sellDue = (h: Holding, date: string) => {
    while (h.nextExit < h.trade.exits.length && h.trade.exits[h.nextExit]!.date === date) {
      const x = h.trade.exits[h.nextExit++]!;
      const n = h.nextExit === h.trade.exits.length ? h.left : Math.min(h.left, Math.round(h.shares * x.fraction));
      if (n <= 0) continue;
      const c = orderCosts("SELL", x.price, n, o.costs).total;
      cash += x.price * n - c;
      charges += c;
      traded += x.price * n;
      h.left -= n;
    }
  };

  for (const date of calendar) {
    // Sales first, so their cash is there for the session's purchases.
    for (const h of open) sellDue(h, date);
    for (let i = open.length - 1; i >= 0; i--) if (open[i]!.left <= 0) open.splice(i, 1);

    const today = [...(byEntry.get(date) ?? [])].sort((a, b) => b.priority - a.priority);
    for (const t of today) {
      if (open.length >= o.maxPositions) {
        skipped.maxPositions++;
        continue;
      }
      const size = positionSize({ entry: t.entryPrice, stop: t.stop, settings: { capital: equity, riskPerTradePct: o.riskPerTradePct, maxPositionPct: o.maxPositionPct } });
      let shares = size?.shares ?? 0;
      if (shares <= 0) {
        skipped.size++;
        continue;
      }
      const costOf = (n: number) => t.entryPrice * n + orderCosts("BUY", t.entryPrice, n, o.costs).total;
      if (costOf(shares) > cash) shares = Math.floor((shares * cash) / costOf(shares));
      while (shares > 0 && costOf(shares) > cash) shares--;
      if (shares <= 0) {
        skipped.cash++;
        continue;
      }
      const c = orderCosts("BUY", t.entryPrice, shares, o.costs).total;
      cash -= t.entryPrice * shares + c;
      charges += c;
      traded += t.entryPrice * shares;
      const h: Holding = { trade: t, shares, left: shares, nextExit: 0 };
      sellDue(h, date); // a trade can end on the session it starts (a stop hit after the fill)
      if (h.left > 0) open.push(h);
      taken++;
    }

    // Mark to market at the close (the last known close when a stock did not trade).
    let invested = 0;
    for (const h of open) {
      const c = closeOf(h.trade.symbol, date);
      if (c != null) lastClose.set(h.trade.symbol, c);
      invested += h.left * (lastClose.get(h.trade.symbol) ?? h.trade.entryPrice);
    }
    equity = cash + invested;
    investedSum += equity > 0 ? invested / equity : 0;
    curve.push({ date, value: equity, cash, positions: open.length });
  }

  const years = calendar.length / 248;
  const avgEquity = curve.length ? curve.reduce((a, p) => a + p.value, 0) / curve.length : 0;
  return {
    curve,
    stats: curveStats(curve, { riskFreePct: o.riskFreePct }),
    taken,
    skipped,
    turnoverPct: avgEquity > 0 && years > 0 ? (100 * traded) / 2 / avgEquity / years : null,
    exposurePct: curve.length ? (100 * investedSum) / curve.length : null,
    charges,
  };
}
