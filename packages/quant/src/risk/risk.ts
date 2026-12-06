/**
 * Risk management (Phase 5): position sizing for one trade and the risk of a whole portfolio.
 *
 * Sizing never looks at a score or a recommendation: how much to buy depends only on the capital, the risk the user
 * accepts per trade, the distance to the stop and the stock's liquidity. A higher score never means a bigger
 * position. All money is in rupees; quantities are whole shares (NSE cash equities trade in lots of one).
 */
import { isNum } from "../series.js";

export interface RiskSettings {
  /** Trading capital, ₹. */
  capital: number;
  /** Capital put at risk by one trade (entry to stop), percent. */
  riskPerTradePct: number;
  /** Largest position in one stock, percent of capital. */
  maxPositionPct: number;
  /** Largest exposure to one sector, percent of capital. */
  maxSectorPct: number;
  /** Largest position as a share of the stock's median daily traded value, percent (so it can be exited in a day). */
  maxParticipationPct: number;
  /** Total capital at risk across open positions (each to its stop), percent. */
  maxOpenRiskPct: number;
  /** Stop opening new trades after losing this much in a day, percent of capital. */
  dailyLossLimitPct: number;
  /** Stop opening new trades after the portfolio falls this far from its peak, percent. */
  maxDrawdownPct: number;
  /** Pairs of holdings with daily-return correlation at or above this are reported. */
  highCorrelation: number;
}

/** Defaults are conventional starting points, not advice: every user sets their own. */
export const DEFAULT_RISK_SETTINGS: RiskSettings = {
  capital: 1_000_000,
  riskPerTradePct: 1,
  maxPositionPct: 10,
  maxSectorPct: 25,
  maxParticipationPct: 1,
  maxOpenRiskPct: 6,
  dailyLossLimitPct: 2,
  maxDrawdownPct: 10,
  highCorrelation: 0.8,
};

export type SizingMethod = "FIXED_FRACTIONAL" | "ATR";

export interface SizingInput {
  entry: number;
  stop: number;
  /** FIXED_FRACTIONAL: risk per share is entry − stop. ATR: risk per share is `atrMultiple` × ATR (volatility sizing). */
  method?: SizingMethod;
  atr?: number | null;
  atrMultiple?: number;
  /** Median daily traded value, ₹ (for the liquidity cap); unknown leaves the cap out and says so. */
  medianTradedValue?: number | null;
  settings?: Partial<RiskSettings>;
}

export interface PositionSize {
  method: SizingMethod;
  shares: number;
  positionValue: number;
  positionPct: number;
  /** Risk per share used for sizing, and the loss to the actual stop. */
  sizingRiskPerShare: number;
  capitalAtRisk: number;
  capitalAtRiskPct: number;
  /** Which limit set the size. */
  limitedBy: "RISK" | "POSITION_CAP" | "LIQUIDITY";
  notes: string[];
}

const pct = (x: number) => `${x.toFixed(2)}%`;

/** Shares to buy for one trade: the smallest of the risk budget, the position cap and the liquidity cap. */
export function positionSize(input: SizingInput): PositionSize | null {
  const s = { ...DEFAULT_RISK_SETTINGS, ...input.settings };
  const method = input.method ?? "FIXED_FRACTIONAL";
  const { entry, stop } = input;
  if (!(entry > 0) || !(stop > 0) || !(stop < entry) || !(s.capital > 0)) return null;
  const notes: string[] = [];
  let sizingRisk = entry - stop;
  if (method === "ATR") {
    if (!isNum(input.atr) || input.atr <= 0) return null;
    sizingRisk = (input.atrMultiple ?? 2) * input.atr;
    if (entry - stop > sizingRisk) notes.push(`the stop is ${((entry - stop) / input.atr).toFixed(2)} ATR away, further than the ${(input.atrMultiple ?? 2).toFixed(2)} ATR used for sizing: the loss to the stop exceeds the risk budget`);
  }
  const budget = (s.capital * s.riskPerTradePct) / 100;
  const byRisk = Math.floor(budget / sizingRisk);
  const byCap = Math.floor((s.capital * s.maxPositionPct) / 100 / entry);
  const byLiquidity = isNum(input.medianTradedValue) && input.medianTradedValue > 0 ? Math.floor((input.medianTradedValue * s.maxParticipationPct) / 100 / entry) : Infinity;
  if (!Number.isFinite(byLiquidity)) notes.push("median traded value unknown: no liquidity cap applied");
  const shares = Math.max(0, Math.min(byRisk, byCap, byLiquidity));
  const limitedBy = shares === byRisk ? "RISK" : shares === byCap ? "POSITION_CAP" : "LIQUIDITY";
  if (limitedBy === "POSITION_CAP") notes.push(`capped at ${pct(s.maxPositionPct)} of capital in one stock`);
  if (limitedBy === "LIQUIDITY") notes.push(`capped at ${pct(s.maxParticipationPct)} of the median daily traded value`);
  if (shares === 0) notes.push("the risk budget does not cover one share at this stop distance");
  const capitalAtRisk = shares * (entry - stop);
  return {
    method, shares, positionValue: shares * entry, positionPct: (100 * shares * entry) / s.capital, sizingRiskPerShare: sizingRisk,
    capitalAtRisk, capitalAtRiskPct: (100 * capitalAtRisk) / s.capital, limitedBy, notes,
  };
}

// ---------------------------------------------------------------- portfolio

export interface Holding {
  symbol: string;
  sector: string | null;
  shares: number;
  /** Latest price, ₹. */
  price: number;
  /** Average purchase price, ₹ (for unrealised profit and loss). */
  cost?: number | null;
  /** Protective stop, ₹; a holding without one has open-ended risk and is reported. */
  stop?: number | null;
}

export type RiskBreachCode = "POSITION_SIZE" | "SECTOR_CONCENTRATION" | "OPEN_RISK" | "NO_STOP" | "HIGH_CORRELATION" | "DAILY_LOSS" | "DRAWDOWN";

export interface RiskBreach {
  code: RiskBreachCode;
  key: string;
  message: string;
}

export interface PortfolioRisk {
  /** Market value of the holdings, cash, and their sum (the capital the percentages refer to). */
  invested: number;
  cash: number;
  total: number;
  exposurePct: number;
  positions: Array<{ symbol: string; sector: string | null; value: number; weightPct: number; unrealisedPnl: number | null; capitalAtRisk: number | null; capitalAtRiskPct: number | null }>;
  sectors: Array<{ sector: string; value: number; weightPct: number }>;
  /** Loss if every holding with a stop fell to it, percent of the total; holdings without stops are left out. */
  openRiskPct: number;
  /** Average pairwise correlation of daily returns (null with fewer than two holdings with enough history). */
  averageCorrelation: number | null;
  correlatedPairs: Array<{ a: string; b: string; correlation: number }>;
  breaches: RiskBreach[];
}

/** Pearson correlation of two equally long series. */
export function correlation(x: readonly number[], y: readonly number[]): number | null {
  const n = Math.min(x.length, y.length);
  if (n < 3) return null;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) {
    mx += x[i]!;
    my += y[i]!;
  }
  mx /= n;
  my /= n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i]! - mx, dy = y[i]! - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

/** Daily returns of two close series on the dates both have, over the last `sessions` shared dates. */
function alignedReturns(a: ReadonlyArray<{ date: string; close: number }>, b: ReadonlyArray<{ date: string; close: number }>, sessions: number): [number[], number[]] {
  const bBy = new Map(b.map((x) => [x.date, x.close]));
  const shared = a.filter((x) => bBy.has(x.date)).slice(-(sessions + 1));
  const ra: number[] = [], rb: number[] = [];
  for (let i = 1; i < shared.length; i++) {
    ra.push(shared[i]!.close / shared[i - 1]!.close - 1);
    rb.push(bBy.get(shared[i]!.date)! / bBy.get(shared[i - 1]!.date)! - 1);
  }
  return [ra, rb];
}

export interface PortfolioInput {
  holdings: readonly Holding[];
  cash?: number;
  /** Closes by symbol (adjusted), for correlations; 120 shared sessions are used, at least 60 needed. */
  closes?: ReadonlyMap<string, ReadonlyArray<{ date: string; close: number }>>;
  settings?: Partial<RiskSettings>;
}

export function portfolioRisk(input: PortfolioInput): PortfolioRisk {
  const s = { ...DEFAULT_RISK_SETTINGS, ...input.settings };
  const cash = input.cash ?? 0;
  const value = (h: Holding) => h.shares * h.price;
  const invested = input.holdings.reduce((a, h) => a + value(h), 0);
  const total = invested + cash;
  const share = (x: number) => (total > 0 ? (100 * x) / total : 0);
  const breaches: RiskBreach[] = [];

  const positions = input.holdings.map((h) => {
    const v = value(h);
    const atRisk = isNum(h.stop) ? Math.max(0, h.price - h.stop) * h.shares : null;
    if (share(v) > s.maxPositionPct) breaches.push({ code: "POSITION_SIZE", key: h.symbol, message: `${h.symbol} is ${pct(share(v))} of the portfolio, over the ${pct(s.maxPositionPct)} limit` });
    if (!isNum(h.stop)) breaches.push({ code: "NO_STOP", key: h.symbol, message: `${h.symbol} has no stop: its risk is open-ended` });
    return {
      symbol: h.symbol, sector: h.sector, value: v, weightPct: share(v), unrealisedPnl: isNum(h.cost) ? (h.price - h.cost) * h.shares : null,
      capitalAtRisk: atRisk, capitalAtRiskPct: atRisk == null ? null : share(atRisk),
    };
  });

  const bySector = new Map<string, number>();
  for (const p of positions) bySector.set(p.sector ?? "Not classified", (bySector.get(p.sector ?? "Not classified") ?? 0) + p.value);
  const sectors = [...bySector].map(([sector, v]) => ({ sector, value: v, weightPct: share(v) })).sort((a, b) => b.value - a.value);
  for (const x of sectors) {
    if (x.sector !== "Not classified" && x.weightPct > s.maxSectorPct) breaches.push({ code: "SECTOR_CONCENTRATION", key: x.sector, message: `${x.sector} is ${pct(x.weightPct)} of the portfolio, over the ${pct(s.maxSectorPct)} limit` });
  }

  const openRiskPct = share(positions.reduce((a, p) => a + (p.capitalAtRisk ?? 0), 0));
  if (openRiskPct > s.maxOpenRiskPct) breaches.push({ code: "OPEN_RISK", key: "portfolio", message: `${pct(openRiskPct)} of the portfolio is at risk to the stops, over the ${pct(s.maxOpenRiskPct)} limit` });

  const correlatedPairs: PortfolioRisk["correlatedPairs"] = [];
  const all: number[] = [];
  const syms = input.holdings.map((h) => h.symbol).filter((x) => input.closes?.has(x));
  for (let i = 0; i < syms.length; i++) {
    for (let j = i + 1; j < syms.length; j++) {
      const [ra, rb] = alignedReturns(input.closes!.get(syms[i]!)!, input.closes!.get(syms[j]!)!, 120);
      if (ra.length < 60) continue;
      const rho = correlation(ra, rb);
      if (rho == null) continue;
      all.push(rho);
      if (rho >= s.highCorrelation) {
        correlatedPairs.push({ a: syms[i]!, b: syms[j]!, correlation: rho });
        breaches.push({ code: "HIGH_CORRELATION", key: `${syms[i]}/${syms[j]}`, message: `${syms[i]} and ${syms[j]} move together (correlation ${rho.toFixed(2)} over ${ra.length} sessions): little diversification between them` });
      }
    }
  }
  return {
    invested, cash, total, exposurePct: share(invested), positions, sectors, openRiskPct,
    averageCorrelation: all.length ? all.reduce((a, b) => a + b, 0) / all.length : null,
    correlatedPairs: correlatedPairs.sort((a, b) => b.correlation - a.correlation), breaches,
  };
}

/** Daily loss and drawdown limits from the portfolio's value history (one value per session, ascending). */
export function lossLimits(values: ReadonlyArray<{ date: string; value: number }>, settings: Partial<RiskSettings> = {}): {
  dayChangePct: number | null;
  drawdownPct: number | null;
  breaches: RiskBreach[];
} {
  const s = { ...DEFAULT_RISK_SETTINGS, ...settings };
  const breaches: RiskBreach[] = [];
  if (!values.length) return { dayChangePct: null, drawdownPct: null, breaches };
  const last = values.at(-1)!;
  const prev = values.at(-2);
  const dayChangePct = prev && prev.value > 0 ? (100 * (last.value - prev.value)) / prev.value : null;
  const peak = Math.max(...values.map((v) => v.value));
  const drawdownPct = peak > 0 ? (100 * (peak - last.value)) / peak : null;
  if (dayChangePct != null && -dayChangePct >= s.dailyLossLimitPct) {
    breaches.push({ code: "DAILY_LOSS", key: last.date, message: `the portfolio lost ${pct(-dayChangePct)} on ${last.date}, at or over the ${pct(s.dailyLossLimitPct)} daily limit: no new trades today` });
  }
  if (drawdownPct != null && drawdownPct >= s.maxDrawdownPct) {
    breaches.push({ code: "DRAWDOWN", key: last.date, message: `the portfolio is ${pct(drawdownPct)} below its peak, at or over the ${pct(s.maxDrawdownPct)} limit: no new trades until it recovers or the limit is reviewed` });
  }
  return { dayChangePct, drawdownPct, breaches };
}
