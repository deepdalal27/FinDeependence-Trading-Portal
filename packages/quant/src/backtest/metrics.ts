/**
 * Performance statistics for backtests (Phase 6): per-trade statistics with their uncertainty, and the usual
 * measures of an equity curve. Pure functions on numbers; nothing here knows about signals.
 */

export interface TradeStats {
  trades: number;
  wins: number;
  /** Share of trades with a positive net return, with a 95% Wilson interval. */
  winRate: number | null;
  winRateLow: number | null;
  winRateHigh: number | null;
  /** Average net return of winners and of losers, percent. */
  averageWinPct: number | null;
  averageLossPct: number | null;
  /** Mean net return per trade, percent, with a 95% interval (normal approximation; null under 2 trades). */
  expectancyPct: number | null;
  expectancyLowPct: number | null;
  expectancyHighPct: number | null;
  /** Mean R multiple (before costs). */
  expectancyR: number | null;
  /** Gross profit ÷ gross loss of net returns (null with no losing trade). */
  profitFactor: number | null;
  averageSessions: number | null;
}

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function sampleSd(xs: readonly number[]): number | null {
  if (xs.length < 2) return null;
  const m = mean(xs)!;
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

/** 95% Wilson score interval for a proportion. */
export function wilson(successes: number, n: number, z = 1.959964): { p: number; low: number; high: number } | null {
  if (n <= 0) return null;
  const p = successes / n;
  const z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z / (1 + z2 / n)) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

export function tradeStats(trades: ReadonlyArray<{ netReturnPct: number; rMultiple: number; sessions: number }>): TradeStats {
  const r = trades.map((t) => t.netReturnPct);
  const wins = r.filter((x) => x > 0);
  const losses = r.filter((x) => x <= 0);
  const w = wilson(wins.length, r.length);
  const m = mean(r);
  const sd = sampleSd(r);
  const half = sd != null ? (1.959964 * sd) / Math.sqrt(r.length) : null;
  const grossLoss = -losses.reduce((a, b) => a + b, 0);
  return {
    trades: r.length,
    wins: wins.length,
    winRate: w?.p ?? null,
    winRateLow: w?.low ?? null,
    winRateHigh: w?.high ?? null,
    averageWinPct: mean(wins),
    averageLossPct: mean(losses),
    expectancyPct: m,
    expectancyLowPct: m != null && half != null ? m - half : null,
    expectancyHighPct: m != null && half != null ? m + half : null,
    expectancyR: mean(trades.map((t) => t.rMultiple)),
    profitFactor: grossLoss > 0 ? wins.reduce((a, b) => a + b, 0) / grossLoss : null,
    averageSessions: mean(trades.map((t) => t.sessions)),
  };
}

export interface CurveStats {
  start: string;
  end: string;
  sessions: number;
  totalReturnPct: number;
  /** Compound annual growth, percent, on `periodsPerYear` sessions a year. */
  cagrPct: number | null;
  volatilityPct: number | null;
  /** Annualised excess return over the risk-free rate ÷ annualised volatility (of all, or only negative, returns). */
  sharpe: number | null;
  sortino: number | null;
  maxDrawdownPct: number;
  maxDrawdownStart: string | null;
  maxDrawdownEnd: string | null;
  /** CAGR ÷ maximum drawdown. */
  calmar: number | null;
}

export interface CurveOptions {
  /** Annual risk-free rate, percent (per-session rate = annual ÷ periodsPerYear). */
  riskFreePct?: number;
  periodsPerYear?: number;
}

/** Statistics of a value series (one point per session, oldest first). */
export function curveStats(curve: ReadonlyArray<{ date: string; value: number }>, opts: CurveOptions = {}): CurveStats | null {
  if (curve.length < 2 || curve.some((p) => !(p.value > 0))) return null;
  const ppy = opts.periodsPerYear ?? 248;
  const rf = (opts.riskFreePct ?? 0) / 100 / ppy;
  const rets: number[] = [];
  for (let i = 1; i < curve.length; i++) rets.push(curve[i]!.value / curve[i - 1]!.value - 1);
  const first = curve[0]!, lastP = curve.at(-1)!;
  const total = lastP.value / first.value - 1;
  const years = rets.length / ppy;
  const cagr = years > 0 ? (Math.pow(1 + total, 1 / years) - 1) * 100 : null;
  const sd = sampleSd(rets);
  const excess = rets.map((x) => x - rf);
  const meanExcess = mean(excess)!;
  const downside = Math.sqrt(excess.reduce((a, x) => a + Math.min(0, x) ** 2, 0) / excess.length);
  let peak = first.value, peakDate = first.date;
  let maxDd = 0, ddStart: string | null = null, ddEnd: string | null = null;
  for (const p of curve) {
    if (p.value > peak) {
      peak = p.value;
      peakDate = p.date;
    }
    const dd = (1 - p.value / peak) * 100;
    if (dd > maxDd) {
      maxDd = dd;
      ddStart = peakDate;
      ddEnd = p.date;
    }
  }
  return {
    start: first.date,
    end: lastP.date,
    sessions: curve.length,
    totalReturnPct: total * 100,
    cagrPct: cagr,
    volatilityPct: sd != null ? sd * Math.sqrt(ppy) * 100 : null,
    // (Variation under 1e-12 a session is rounding noise, not risk: no ratio.)
    sharpe: sd != null && sd > 1e-12 ? (meanExcess / sd) * Math.sqrt(ppy) : null,
    sortino: downside > 1e-12 ? (meanExcess / downside) * Math.sqrt(ppy) : null,
    maxDrawdownPct: maxDd,
    maxDrawdownStart: ddStart,
    maxDrawdownEnd: ddEnd,
    calmar: cagr != null && maxDd > 0 ? cagr / maxDd : null,
  };
}
